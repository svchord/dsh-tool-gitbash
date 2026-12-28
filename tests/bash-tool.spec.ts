import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import {
  SandboxEscalationError,
  SandboxUnavailableError,
  ESCALATION_TARGETS,
  approveEscalation,
  escalationHintMarker,
  sandboxDenialMarker,
  validateEscalationArgs,
} from '@deepseek-ai/dsh-sandbox'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import { ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import {
  BACKGROUND_UNAVAILABLE,
  OUTPUT_SCHEMA,
  buildParameters,
  canonicalBashResult,
  createBashTool,
  presentBashCall,
  presentBashResult,
  renderJobRead,
  renderPromoted,
  renderResult,
  validateBashArgs,
} from '../src/bash-tool.ts'

const BASH_FILE = 'C:\\Program Files\\Git\\bin\\bash.exe'
const WORKSPACE = os.tmpdir()
const AGENT = { id: 'agent-1', session: { id: 'session-1', header: { cwd: WORKSPACE } } }
const EXEC = { agent: AGENT, callId: 'call-1', rootCallId: 'root-1' }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function textReader(text, { lossy = false, spillPath } = {}) {
  const value = String(text)
  return {
    readFrom(offset = 0) {
      const from = Math.max(0, Math.min(offset, value.length))
      return {
        text: value.slice(from),
        nextOffset: value.length,
        lossy,
        ...(spillPath !== undefined ? { spillPath } : {}),
      }
    },
  }
}

function immediateHandle({ stdout = '', stderr = '', exitCode = 0, signal = null, stdoutLossy = false, stderrLossy = false } = {}) {
  return {
    collected: {
      stdout: textReader(stdout, { lossy: stdoutLossy }),
      stderr: textReader(stderr, { lossy: stderrLossy }),
    },
    done: Promise.resolve({ exitCode, signal }),
    terminate() {},
  }
}

function delayedHandle(initial = {}) {
  let stdout = initial.stdout ?? ''
  let stderr = initial.stderr ?? ''
  let settled = false
  let resolveDone
  const done = new Promise(resolve => {
    resolveDone = resolve
  })
  const reader = get => ({
    readFrom(offset = 0) {
      const text = get()
      const from = Math.max(0, Math.min(offset, text.length))
      return { text: text.slice(from), nextOffset: text.length, lossy: false }
    },
  })
  const handle = {
    collected: {
      stdout: reader(() => stdout),
      stderr: reader(() => stderr),
    },
    done,
    terminate() {
      finish({ exitCode: null, signal: 'SIGTERM' })
    },
  }
  function finish(outcome) {
    if (settled) return
    settled = true
    resolveDone(outcome)
  }
  return {
    handle,
    pushStdout(text) { stdout += text },
    pushStderr(text) { stderr += text },
    complete(exitCode = 0, signal = null) { finish({ exitCode, signal }) },
  }
}

function attachAbort(spec, controller) {
  const kill = () => controller.handle.terminate()
  if (spec.signal?.aborted) kill()
  spec.signal?.addEventListener('abort', kill, { once: true })
}

class FakeJobs {
  constructor() {
    this.records = new Map()
    this.all = []
    this.detached = []
    this.seq = 0
    this.startError = undefined
  }

  start(spec) {
    if (this.startError !== undefined) {
      const error = this.startError
      this.startError = undefined
      throw error
    }
    const id = `bash-${String(++this.seq).padStart(4, '0')}`
    const record = {
      id,
      spec,
      attached: spec.attached === true,
      status: 'running',
      detail: undefined,
      exitCode: undefined,
      outcome: undefined,
      chunks: [],
      offsets: new Map(),
      handle: undefined,
      timer: undefined,
      job: { id, kind: spec.kind, label: spec.label, owner: spec.owner, status: 'running', output: { spillPaths: [] } },
    }
    record.done = (async () => {
      let handle
      try {
        handle = spec.run()
      } catch (error) {
        record.status = 'failed'
        record.detail = error instanceof Error ? error.message : String(error)
        record.job.status = 'failed'
        record.job.detail = record.detail
        return { status: 'failed', detail: record.detail }
      }
      record.handle = handle
      record.timer = setInterval(() => this.pump(record), 2)
      record.timer.unref?.()
      try {
        const outcome = await handle.done
        this.pump(record)
        clearInterval(record.timer)
        record.outcome = outcome
        record.status = outcome.status
        record.detail = outcome.detail
        if (outcome.exitCode !== undefined) record.exitCode = outcome.exitCode
        record.job.status = outcome.status
        if (outcome.detail !== undefined) record.job.detail = outcome.detail
        return outcome
      } catch (error) {
        clearInterval(record.timer)
        record.status = 'failed'
        record.detail = error instanceof Error ? error.message : String(error)
        record.job.status = 'failed'
        record.job.detail = record.detail
        return { status: 'failed', detail: record.detail }
      }
    })()
    this.records.set(id, record)
    this.all.push(record)
    return id
  }

  pump(record) {
    for (const source of record.spec.output ?? []) {
      const offset = record.offsets.get(source.channel) ?? 0
      const read = source.read(offset)
      if (read?.text) {
        record.chunks.push({ channel: source.channel, text: read.text })
        record.offsets.set(source.channel, read.nextOffset)
      }
    }
  }

  view(record) {
    return {
      ...record.job,
      ...(record.attached ? { attached: true } : {}),
      owner: record.spec.owner,
      output: { ...record.job.output, spillPaths: [...(record.job.output.spillPaths ?? [])] },
    }
  }

  wait(id, timeoutMs, owner, signal) {
    const record = this.records.get(id)
    if (record === undefined) return Promise.reject(new Error('job not found'))
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        fn()
      }
      const timer = setTimeout(() => finish(() => resolve(this.view(record))), timeoutMs)
      const onAbort = () => finish(() => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      record.done.then(() => finish(() => resolve(this.view(record))))
    })
  }

  read(id) {
    const record = this.records.get(id)
    if (record === undefined) throw new Error('job not found')
    this.pump(record)
    return {
      chunks: [...record.chunks],
      lossy: false,
      job: this.view(record),
      ...(record.outcome !== undefined ? { result: record.outcome } : {}),
    }
  }

  kill(id, owner, reason) {
    const record = this.records.get(id)
    if (record === undefined) return 'already-finished'
    if (record.status !== 'running' && record.status !== 'stopping') return 'already-finished'
    record.status = 'stopping'
    record.job.status = 'stopping'
    record.killedReason = reason
    record.handle?.cancel?.(reason)
    return 'requested'
  }

  remove(id) {
    this.records.delete(id)
  }

  detach(id) {
    const record = this.records.get(id)
    if (record === undefined) throw new Error('job not found')
    if (!record.attached) return
    record.attached = false
    this.detached.push(id)
  }

  list(owner) {
    return [...this.records.values()].map(record => this.view(record))
  }

  get(id, owner) {
    const record = this.records.get(id)
    return record === undefined ? undefined : this.view(record)
  }

  clear() {
    for (const record of this.records.values()) clearInterval(record.timer)
    this.records.clear()
  }
}

function createHarness({
  mode = 'danger-full-access',
  jobs,
  sandbox,
  approval,
  subprocess,
  config = {},
  policyResolve,
  workingDirectoryEnsure,
  capabilities,
} = {}) {
  const warnings = []
  const services = {
    sandboxPolicy: {
      resolve: input => policyResolve === undefined
        ? { mode: state.policy.mode, workspaceRoot: state.policy.workspaceRoot, additionalWritableRoots: [...state.policy.additionalWritableRoots] }
        : policyResolve(input, state),
    },
    workingDirectory: { ensure: workingDirectoryEnsure ?? (async () => WORKSPACE) },
    shellEnv: { collect: () => ({ DSH_TEST: '1' }) },
    subprocess,
    ...(sandbox !== undefined ? { sandbox } : {}),
    ...(approval !== undefined ? { approval } : {}),
    ...(jobs !== undefined ? { jobs } : {}),
  }
  const state = { policy: { mode, workspaceRoot: WORKSPACE, additionalWritableRoots: [] } }
  const ctx = {
    get(name) { return services[name] },
    logger: { warn(message) { warnings.push(message) } },
  }
  const tool = createBashTool(ctx, {
    bash: { file: BASH_FILE, available: true },
    config: { defaultTimeoutMs: 120000, maxTimeoutMs: 600000, ...config },
  })
  const caps = capabilities ?? { jobs, escalation: typeof sandbox?.confine === 'function' }
  return { ctx, services, state, warnings, tool, definition: tool.definitionFor(caps), caps }
}

function makeConfiningSandbox(handler) {
  const calls = []
  return {
    calls,
    async confine(argv, policy, signal) {
      calls.push({ argv: [...argv], policy: { ...policy }, signal })
      if (handler !== undefined) return handler(argv, policy, signal)
      return { argv: [...argv], enforcement: 'full', denialSignatures: ['permission denied'], runnerFailureRules: [] }
    },
  }
}

function makeApproval(outcome) {
  const requests = []
  return {
    requests,
    async request(request) {
      requests.push(request)
      return typeof outcome === 'function' ? outcome(request) : outcome
    },
  }
}

// ---- schema & validation ---------------------------------------------------

describe('bash tool', () => {
  it('definition advertises only officially composed parameter groups', () => {
    const harness = createHarness({ subprocess: { spawn: () => immediateHandle() } })
    const def = harness.definition
    assert.equal(def.name, 'bash')
    assert.deepEqual(Object.keys(def.parameters.properties).sort(), ['command', 'description', 'timeoutMs', 'workdir'])
    assert.deepEqual(def.parameters.required, ['description', 'command'])
    assert.equal(def.parameters.additionalProperties, undefined)
    assert.match(def.parameters.properties.timeoutMs.description, /kills the command on expiry/)
    assert.equal(def.parameters.properties.run_in_background, undefined)
    assert.equal(def.parameters.properties.sandbox_permissions, undefined)
    assert.equal(OUTPUT_SCHEMA.oneOf.length, 3)
    assert.deepEqual(def.output.schema.oneOf.map(branch => branch.required), [
      ['kind', 'jobId', 'cwd'],
      ['kind', 'cwd', 'jobId', 'timeoutMs', 'output'],
      ['kind', 'cwd', 'exitCode', 'signal', 'timedOut', 'aborted', 'timeoutMs', 'stdout', 'stderr'],
    ])
    assert.deepEqual(def.output.schema.oneOf[2].properties.stdout.required, ['text', 'truncated'])
    assert.deepEqual(def.output.schema.oneOf[2].properties.sandbox.required, ['mode', 'denied'])
    assert.deepEqual(def.guidance, {
      order: 'TOOL_BASH',
      text: 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.',
      retirement: 'The bash tool is no longer available. Its guidance no longer applies.',
    })
    assert.deepEqual(def.output.presentationMeta({}, { cwd: 'D:\\Code' }), { cwd: 'D:\\Code' })

    const withCaps = createHarness({
      subprocess: { spawn: () => immediateHandle() },
      jobs: new FakeJobs(),
      sandbox: makeConfiningSandbox(),
    }).definition
    const props = withCaps.parameters.properties
    assert.equal(props.run_in_background.type, 'boolean')
    assert.equal(props.sandbox_permissions.type, 'string')
    assert.deepEqual(props.sandbox_permissions.enum, [...ESCALATION_TARGETS])
    assert.equal(props.justification.type, 'string')
    assert.match(props.timeoutMs.description, /moves to the background as a job instead of being killed/)
    assert.match(props.sandbox_permissions.description, /one-shot retry of the exact command/)
  })

  it('buildParameters omits background and escalation keys when absent', () => {
    const schema = buildParameters()
    assert.equal(schema.description.required, undefined)
    assert.equal(schema.command.required, true)
    assert.equal(schema.run_in_background, undefined)
    assert.equal(schema.sandbox_permissions, undefined)
    assert.equal(schema.justification, undefined)
  })

  it('keeps description required only in the model-facing schema, like the official tool', async () => {
    const harness = createHarness({ subprocess: { spawn: () => immediateHandle({ stdout: 'ok\n' }) } })
    assert.deepEqual(harness.definition.parameters.required, ['description', 'command'])
    const value = await harness.definition.execute({ command: 'echo ok' }, EXEC)
    assert.equal(value.kind, 'foreground')
    assert.deepEqual(value.stdout, { text: 'ok\n', truncated: false })
    await assert.rejects(
      harness.definition.execute({ command: 'echo ok', description: '' }, EXEC),
      error => error instanceof ToolArgsError && error.message === 'invalid arguments: invalid description: expected a non-empty string',
    )
    await assert.rejects(
      harness.definition.execute({ description: 'No command' }, EXEC),
      error => error instanceof ToolArgsError,
    )
  })

  it('validateBashArgs mirrors official value and argument-group checks', () => {
    const base = { description: 'List files', command: 'ls' }
    assert.throws(() => validateBashArgs({ ...base, command: '  ' }, 'read-only', { escalation: false, background: true }), error => {
      assert.ok(error instanceof ToolArgsError)
      assert.equal(error.code, 'INVALID_ARGS')
      assert.equal(error.message, 'invalid arguments: invalid command: expected a non-empty string')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, description: '' }, 'read-only', { escalation: false, background: true }), error => {
      assert.equal(error.message, 'invalid arguments: invalid description: expected a non-empty string')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, timeoutMs: 0 }, 'read-only', { escalation: false, background: true }), error => {
      assert.equal(error.message, 'invalid arguments: invalid timeoutMs: expected a positive number, got 0')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, timeoutMs: Number.POSITIVE_INFINITY }, 'read-only', { escalation: false, background: true }), error => {
      assert.match(error.message, /invalid timeoutMs: expected a positive number, got null/)
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, sandbox_permissions: 'workspace-write' }, 'read-only', { escalation: false, background: true }), error => {
      assert.equal(error.message, 'invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, justification: 'need it' }, 'read-only', { escalation: false, background: true }), error => {
      assert.match(error.message, /not available in this composition/)
      return true
    })
    assert.doesNotThrow(() => validateBashArgs({ ...base, justification: '   ' }, 'read-only', { escalation: false, background: true }))
    assert.throws(() => validateBashArgs({ ...base, run_in_background: true }, 'read-only', { escalation: false, background: false }), error => {
      assert.equal(error.message, 'invalid arguments: run_in_background is disabled for this deployment (enableRunInBackground: false)')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, sandbox_permissions: 'workspace-write' }, 'read-only', { escalation: true, background: true }), error => {
      assert.ok(error instanceof SandboxEscalationError)
      assert.equal(error.code, 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
      assert.equal(error.message, 'invalid escalation: sandbox_permissions requires a justification')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, justification: 'why' }, 'read-only', { escalation: true, background: true }), error => {
      assert.equal(error.message, 'invalid escalation: justification is only valid together with sandbox_permissions')
      return true
    })
    assert.throws(() => validateBashArgs({ ...base, sandbox_permissions: 'workspace-write', justification: '  ' }, 'read-only', { escalation: true, background: true }), error => {
      assert.equal(error.message, 'invalid justification: expected a non-empty sentence')
      return true
    })
    assert.doesNotThrow(() => validateBashArgs({ ...base, sandbox_permissions: 'workspace-write' }, 'workspace-write', { escalation: true, background: true }))
    assert.doesNotThrow(() => validateBashArgs({ ...base, justification: '' }, 'read-only', { escalation: true, background: true }))
    assert.doesNotThrow(() => validateBashArgs({ ...base, run_in_background: true }, 'read-only', { escalation: true, background: true }))
  })

  // ---- escalation approval ---------------------------------------------------

  it('approveEscalation ladders, checks pairing and maps approval outcomes fail-closed', async () => {
    assert.equal(await approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'workspace-write', subject: 'command' }, {}), 'workspace-write')
    assert.equal(await approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'danger-full-access', subject: 'command' }, {}), 'danger-full-access')
    assert.equal(await approveEscalation({ requestedMode: 'read-only', justification: 'x', effectiveMode: 'danger-full-access', subject: 'command' }, {}), 'danger-full-access')
    await assert.rejects(
      approveEscalation({ requestedMode: 'bogus', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, {}),
      error => error instanceof SandboxEscalationError && error.code === 'SANDBOX_ESCALATION_INVALID_ARGUMENT'
        && error.message === 'unsupported sandbox escalation from "read-only" to "bogus"',
    )
    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, { agent: AGENT }),
      error => error.code === 'SANDBOX_ESCALATION_UNAVAILABLE' && error.message === 'sandbox escalation to "workspace-write" requires approval, but no approval service is composed',
    )
    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, { approver: makeApproval('allowed-once') }),
      error => error.code === 'SANDBOX_ESCALATION_UNAVAILABLE' && error.message === 'sandbox escalation to "workspace-write" requires approval, but the call has no agent to route it through',
    )

    const allowed = makeApproval('allowed-once')
    const signal = new AbortController().signal
    assert.equal(await approveEscalation({ requestedMode: 'workspace-write', justification: 'need write', effectiveMode: 'read-only', subject: 'command' }, {
      approver: allowed, agent: AGENT, callId: 'call-1', toolName: 'bash', signal,
    }), 'workspace-write')
    assert.equal(allowed.requests.length, 1)
    assert.equal(allowed.requests[0].agent, AGENT)
    assert.equal(allowed.requests[0].toolName, 'bash')
    assert.equal(allowed.requests[0].callId, 'call-1')
    assert.equal(allowed.requests[0].reason, 'escalate sandbox to workspace-write: need write')
    assert.equal(allowed.requests[0].displayReason.en, 'Allow this operation with workspace-write permissions: need write')
    assert.equal(allowed.requests[0].displayReason.zh, '允许本次操作使用 workspace-write 权限：need write')
    assert.equal(allowed.requests[0].signal, signal)

    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, {
        approver: makeApproval('rejected'), agent: AGENT, callId: 'c', toolName: 'bash',
      }),
      error => error.code === 'SANDBOX_ESCALATION_REJECTED'
        && error.message === 'the user rejected escalating this command to "workspace-write"; it stays denied, so stop and explain instead of working around it',
    )
    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, {
        approver: makeApproval('unavailable'), agent: AGENT, callId: 'c', toolName: 'bash',
      }),
      error => error.code === 'SANDBOX_ESCALATION_UNAVAILABLE'
        && error.message === 'sandbox escalation to "workspace-write" requires approval, but no approval channel is available',
    )
    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, {
        approver: makeApproval('cancelled'), agent: AGENT, callId: 'c', toolName: 'bash',
      }),
      error => error.code === 'SANDBOX_ESCALATION_CANCELLED'
        && error.message === 'approval for escalating to "workspace-write" was cancelled',
    )
    const aborted = new AbortController()
    const reason = Object.assign(new Error('stop'), { name: 'AbortError' })
    aborted.abort(reason)
    await assert.rejects(
      approveEscalation({ requestedMode: 'workspace-write', justification: 'x', effectiveMode: 'read-only', subject: 'command' }, {
        approver: makeApproval('cancelled'), agent: AGENT, callId: 'c', toolName: 'bash', signal: aborted.signal,
      }),
      error => error === reason,
    )
    assert.doesNotThrow(() => validateEscalationArgs(undefined, undefined))
  })

  // ---- foreground execution --------------------------------------------------

  it('foreground execution returns the canonical result, env overrides and official rendering', async () => {
    const spawnCalls = []
    const subprocess = {
      spawn(spec) {
        spawnCalls.push(spec)
        return immediateHandle({ stdout: 'hello\n', stderr: 'warn\n', exitCode: 3 })
      },
    }
    const harness = createHarness({ subprocess })
    const value = await harness.definition.execute({ description: 'Run greeting', command: 'echo hello' }, EXEC)
    assert.equal(value.kind, 'foreground')
    assert.equal(value.cwd, WORKSPACE)
    assert.equal(value.exitCode, 3)
    assert.equal(value.signal, null)
    assert.equal(value.timedOut, false)
    assert.equal(value.aborted, false)
    assert.equal(value.timeoutMs, 120000)
    assert.deepEqual(value.stdout, { text: 'hello\n', truncated: false })
    assert.deepEqual(value.stderr, { text: 'warn\n', truncated: false })
    assert.deepEqual(value.sandbox, { mode: 'danger-full-access', denied: false })

    assert.equal(spawnCalls.length, 1)
    assert.deepEqual(spawnCalls[0].argv, [BASH_FILE, '-c', 'echo hello'])
    assert.equal(spawnCalls[0].cwd, WORKSPACE)
    assert.equal(spawnCalls[0].stdio.stdin, 'ignore')
    assert.deepEqual(spawnCalls[0].stdio.stdout, { maxBytes: 64000, spill: { maxBytes: 64 * 1024 * 1024 } })
    assert.deepEqual(spawnCalls[0].stdio.stderr, { maxBytes: 64000, spill: { maxBytes: 64 * 1024 * 1024 } })
    assert.equal(spawnCalls[0].graceMs, 3000)
    assert.equal(spawnCalls[0].env.DSH_TEST, '1')
    assert.equal(spawnCalls[0].env.NO_COLOR, '1')
    assert.equal(spawnCalls[0].env.TERM, 'dumb')
    assert.equal(spawnCalls[0].env.PATH, undefined)

    const rendered = harness.definition.output.render({}, value)
    assert.deepEqual(rendered, [{ type: 'text', text: 'hello\n[stderr]\nwarn\n[exit code: 3]' }])
    assert.deepEqual(harness.definition.output.presentationMeta({}, value), { cwd: WORKSPACE })
  })

  it('foreground timeout kills the command and reports timedOut without caller abort', async () => {
    let controller
    const subprocess = {
      spawn(spec) {
        controller = delayedHandle()
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ subprocess, config: { defaultTimeoutMs: 40, maxTimeoutMs: 40 } })
    const value = await harness.definition.execute({ description: 'Wait', command: 'sleep 9', timeoutMs: 500 }, EXEC)
    assert.equal(value.kind, 'foreground')
    assert.equal(value.timeoutMs, 40)
    assert.equal(value.timedOut, true)
    assert.equal(value.aborted, false)
    assert.equal(value.exitCode, null)
    assert.equal(value.signal, 'SIGTERM')
    const text = harness.definition.output.render({}, value)[0].text
    assert.match(text, /\[timed out after 40ms]/)
    assert.match(text, /\[killed by signal: SIGTERM]/)
  })

  it('caller abort turns an interrupted foreground run into TOOL_ABORTED', async () => {
    const subprocess = {
      spawn(spec) {
        const controller = delayedHandle()
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ subprocess })
    const abort = new AbortController()
    const pending = harness.definition.execute({ description: 'Wait', command: 'sleep 9' }, { ...EXEC, signal: abort.signal })
    await sleep(10)
    abort.abort()
    await assert.rejects(pending, error => error.name === 'AbortError' && error.code === 'ABORTED' && error.message === 'tool call aborted')
  })

  // ---- jobs: background, promotion, limits ----------------------------------

  it('run_in_background registers an official bash job and returns its id at once', async () => {
    const jobs = new FakeJobs()
    let controller
    const subprocess = {
      spawn(spec) {
        controller = delayedHandle()
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ jobs, subprocess })
    try {
      const value = await harness.definition.execute({
        description: 'Run server',
        command: 'echo bg',
        run_in_background: true,
      }, EXEC)
      assert.equal(value.kind, 'background')
      assert.equal(value.cwd, WORKSPACE)
      assert.match(value.jobId, /^bash-/)
      const record = jobs.all[0]
      assert.equal(record.spec.kind, 'bash')
      assert.equal(record.spec.attached, undefined)
      assert.equal(record.spec.label, 'echo bg')
      assert.equal(record.spec.owner, 'agent-1')
      assert.deepEqual(record.spec.toolCall, { callId: 'call-1', rootCallId: 'root-1' })
      assert.deepEqual(record.spec.output.map(source => source.channel), ['stdout', 'stderr'])
      assert.deepEqual(harness.definition.output.render({ run_in_background: true }, value), [{ type: 'text', text: `started background job ${value.jobId}` }])

      controller.pushStdout('bg output\n')
      await sleep(10)
      const read = jobs.read(value.jobId, 'agent-1')
      assert.equal(read.chunks.filter(chunk => chunk.channel === 'stdout').map(chunk => chunk.text).join(''), 'bg output\n')
      jobs.kill(value.jobId, 'agent-1', 'test cleanup')
      const view = await jobs.wait(value.jobId, 500, 'agent-1')
      assert.equal(view.status, 'killed')
    } finally {
      jobs.clear()
    }
  })

  it('foreground calls promote to a job on timeout and carry partial output', async () => {
    const jobs = new FakeJobs()
    let controller
    const subprocess = {
      spawn(spec) {
        controller = delayedHandle({ stdout: 'partial\n' })
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ jobs, subprocess })
    try {
      const pending = harness.definition.execute({
        description: 'Long build',
        command: 'build --watch',
        timeoutMs: 40,
      }, EXEC)
      await sleep(10)
      // While the foreground call is waiting the job is attached: hidden
      // from the UI roster and job_list until the timeout promotes it.
      assert.equal(jobs.all[0].spec.attached, true)
      assert.equal(jobs.all[0].attached, true)
      assert.deepEqual(jobs.detached, [])
      assert.equal(jobs.get(jobs.all[0].id, 'agent-1')?.attached, true)
      const value = await pending
      assert.equal(value.kind, 'promoted')
      assert.equal(value.cwd, WORKSPACE)
      assert.equal(value.timeoutMs, 40)
      assert.match(value.jobId, /^bash-/)
      assert.equal(value.output, 'partial\n')
      assert.deepEqual(jobs.detached, [value.jobId])
      assert.equal(jobs.get(value.jobId, 'agent-1')?.attached, undefined)
      const rendered = harness.definition.output.render({}, value)[0].text
      assert.equal(rendered, `partial\n[still running after 40ms; moved to background job ${value.jobId}]`)
      jobs.kill(value.jobId, 'agent-1', 'test cleanup')
      await jobs.wait(value.jobId, 500, 'agent-1')
    } finally {
      jobs.clear()
    }
  })

  it('normal foreground completion with jobs removes the transient record and returns foreground', async () => {
    const jobs = new FakeJobs()
    const subprocess = { spawn: () => immediateHandle({ stdout: 'done\n' }) }
    const harness = createHarness({ jobs, subprocess })
    const value = await harness.definition.execute({ description: 'Quick', command: 'echo done' }, EXEC)
    assert.equal(value.kind, 'foreground')
    assert.equal(value.stdout.text, 'done\n')
    assert.equal(jobs.all[0].spec.attached, true)
    assert.deepEqual(jobs.detached, [])
    assert.equal(jobs.records.size, 0)
    jobs.clear()
  })

  it('a 0.3 registry without detach never marks foreground jobs attached or calls detach', async () => {
    const jobs = new FakeJobs()
    ;(jobs as any).detach = undefined
    let controller
    const subprocess = {
      spawn(spec) {
        controller = delayedHandle({ stdout: 'partial\n' })
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ jobs, subprocess })
    try {
      const value = await harness.definition.execute({
        description: 'Long build',
        command: 'build --watch',
        timeoutMs: 40,
      }, EXEC)
      assert.equal(value.kind, 'promoted')
      assert.equal(jobs.all[0].spec.attached, undefined)
      assert.equal(jobs.all[0].attached, false)
      assert.deepEqual(jobs.detached, [])
      jobs.kill(value.jobId, 'agent-1', 'test cleanup')
      await jobs.wait(value.jobId, 500, 'agent-1')
    } finally {
      jobs.clear()
    }
  })

  it('promoteOnTimeout false keeps foreground timeout kill even when jobs exist', async () => {
    const jobs = new FakeJobs()
    const subprocess = {
      spawn(spec) {
        const controller = delayedHandle()
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ jobs, subprocess, config: { promoteOnTimeout: false } })
    try {
      const value = await harness.definition.execute({ description: 'Wait', command: 'sleep 9', timeoutMs: 30 }, EXEC)
      assert.equal(value.kind, 'foreground')
      assert.equal(value.timedOut, true)
      assert.equal(jobs.all.length, 0)
      assert.match(harness.definition.parameters.properties.timeoutMs.description, /kills the command on expiry/)
    } finally {
      jobs.clear()
    }
  })

  it('enableRunInBackground false removes background params and rejects run_in_background', async () => {
    const jobs = new FakeJobs()
    const harness = createHarness({ jobs, subprocess: { spawn: () => immediateHandle() }, config: { enableRunInBackground: false } })
    assert.equal(harness.definition.parameters.properties.run_in_background, undefined)
    assert.match(harness.definition.parameters.properties.timeoutMs.description, /kills the command on expiry/)
    await assert.rejects(
      harness.definition.execute({ description: 'BG', command: 'sleep 1', run_in_background: true }, EXEC),
      error => error instanceof ToolArgsError && error.message.includes('run_in_background is disabled for this deployment (enableRunInBackground: false)'),
    )
    assert.equal(jobs.all.length, 0)
    jobs.clear()
  })

  it('run_in_background without a job registry fails with the official unavailable message', async () => {
    const harness = createHarness({ subprocess: { spawn: () => immediateHandle() } })
    await assert.rejects(
      harness.definition.execute({ description: 'BG', command: 'sleep 1', run_in_background: true }, EXEC),
      error => error instanceof ToolContextUnavailableError && error.message === BACKGROUND_UNAVAILABLE,
    )
  })

  it('a refused job registration falls back to a foreground timeout kill', async () => {
    const jobs = new FakeJobs()
    jobs.startError = new Error('job limit reached')
    const subprocess = {
      spawn(spec) {
        const controller = delayedHandle()
        attachAbort(spec, controller)
        return controller.handle
      },
    }
    const harness = createHarness({ jobs, subprocess })
    try {
      const value = await harness.definition.execute({ description: 'Wait', command: 'sleep 9', timeoutMs: 30 }, EXEC)
      assert.equal(value.kind, 'foreground')
      assert.equal(value.timedOut, true)
      assert.ok(harness.warnings.some(message => message.includes('job registration refused')))
    } finally {
      jobs.clear()
    }
  })

  // ---- sandbox confinement & escalation -------------------------------------

  it('confined execution wraps argv, reports sandbox facts and renders denial hints', async () => {
    const sandbox = makeConfiningSandbox()
    const spawnCalls = []
    const subprocess = {
      spawn(spec) {
        spawnCalls.push(spec)
        return immediateHandle({ stdout: 'ok\n', exitCode: 0 })
      },
    }
    const harness = createHarness({ mode: 'read-only', sandbox, subprocess })
    const value = await harness.definition.execute({ description: 'Read', command: 'cat file' }, EXEC)
    assert.equal(sandbox.calls.length, 1)
    assert.deepEqual(sandbox.calls[0].argv, [BASH_FILE, '-c', 'cat file'])
    assert.equal(sandbox.calls[0].policy.mode, 'read-only')
    assert.deepEqual(spawnCalls[0].argv, [BASH_FILE, '-c', 'cat file'])
    assert.deepEqual(value.sandbox, { mode: 'read-only', denied: false, enforcement: 'full' })
    assert.equal(harness.definition.parameters.properties.sandbox_permissions.type, 'string')

    // Denial signature on a failed command adds the denial marker plus hint.
    const denying = createHarness({
      mode: 'read-only',
      sandbox,
      subprocess: { spawn: () => immediateHandle({ stderr: 'bash: Permission denied\n', exitCode: 1 }) },
    })
    const denied = await denying.definition.execute({ description: 'Read', command: 'cat /secret' }, EXEC)
    assert.deepEqual(denied.sandbox, { mode: 'read-only', denied: true, enforcement: 'full' })
    const text = denying.definition.output.render({}, denied)[0].text
    assert.equal(text, `[stderr]\nbash: Permission denied\n${sandboxDenialMarker('read-only')}\n${escalationHintMarker('command')}\n[exit code: 1]`)
  })

  it('sandbox escalation approves once, re-runs with the wider mode and skips approval for no-op modes', async () => {
    const sandbox = makeConfiningSandbox()
    const approval = makeApproval('allowed-once')
    const spawnCalls = []
    const harness = createHarness({
      mode: 'read-only',
      sandbox,
      approval,
      subprocess: { spawn(spec) { spawnCalls.push(spec); return immediateHandle({ stdout: 'written\n' }) } },
    })
    const signal = new AbortController().signal
    const value = await harness.definition.execute({
      description: 'Write file',
      command: 'echo hi > out.txt',
      sandbox_permissions: 'workspace-write',
      justification: '需要写入工作区',
    }, { ...EXEC, signal })
    assert.equal(approval.requests.length, 1)
    assert.equal(approval.requests[0].toolName, 'bash')
    assert.equal(approval.requests[0].agent, AGENT)
    assert.equal(approval.requests[0].callId, 'call-1')
    assert.equal(approval.requests[0].signal, signal)
    assert.equal(approval.requests[0].reason, 'escalate sandbox to workspace-write: 需要写入工作区')
    assert.equal(approval.requests[0].displayReason.zh, '允许本次操作使用 workspace-write 权限：需要写入工作区')
    assert.equal(sandbox.calls.length, 1)
    assert.equal(sandbox.calls[0].policy.mode, 'workspace-write')
    assert.equal(spawnCalls.length, 1)
    assert.deepEqual(value.sandbox, { mode: 'workspace-write', denied: false, enforcement: 'full' })

    // Same mode with a justification does not call the approver.
    const same = createHarness({ mode: 'workspace-write', sandbox: makeConfiningSandbox(), approval: makeApproval('rejected'), subprocess: { spawn: () => immediateHandle() } })
    await same.definition.execute({ description: 'Same', command: 'ls', sandbox_permissions: 'workspace-write', justification: 'already granted' }, EXEC)
    assert.equal(same.services.approval.requests.length, 0)

    // Narrower request against danger-full-access is a no-op and does not call confinement.
    const full = makeConfiningSandbox()
    const sameFull = createHarness({ mode: 'danger-full-access', sandbox: full, subprocess: { spawn: () => immediateHandle() } })
    const fullResult = await sameFull.definition.execute({ description: 'Noop', command: 'ls', sandbox_permissions: 'workspace-write', justification: 'no need' }, EXEC)
    assert.equal(full.calls.length, 0)
    assert.deepEqual(fullResult.sandbox, { mode: 'danger-full-access', denied: false })
  })

  it('sandbox escalation rejection and unavailable approval fail closed without executing', async () => {
    for (const [outcome, expected] of [['rejected', 'SANDBOX_ESCALATION_REJECTED'], ['unavailable', 'SANDBOX_ESCALATION_UNAVAILABLE']]) {
      let spawned = 0
      const sandbox = makeConfiningSandbox()
      const harness = createHarness({
        mode: 'read-only',
        sandbox,
        approval: makeApproval(outcome),
        subprocess: { spawn() { spawned += 1; return immediateHandle() } },
      })
      await assert.rejects(
        harness.definition.execute({ description: 'Write', command: 'touch x', sandbox_permissions: 'danger-full-access', justification: 'why' }, EXEC),
        error => error instanceof SandboxEscalationError && error.code === expected,
      )
      assert.equal(sandbox.calls.length, 0)
      assert.equal(spawned, 0)
    }
    let spawned = 0
    const noApproval = createHarness({
      mode: 'read-only',
      sandbox: makeConfiningSandbox(),
      subprocess: { spawn() { spawned += 1; return immediateHandle() } },
    })
    await assert.rejects(
      noApproval.definition.execute({ description: 'Write', command: 'touch x', sandbox_permissions: 'workspace-write', justification: 'why' }, EXEC),
      error => error.code === 'SANDBOX_ESCALATION_UNAVAILABLE' && error.message.includes('no approval service is composed'),
    )
    assert.equal(spawned, 0)
  })

  it('sandbox runner failures surface as SANDBOX_UNAVAILABLE in foreground and runnerFailed notes in jobs', async () => {
    const runner = 'C:\\sandbox\\runner.exe'
    const sandbox = makeConfiningSandbox(async (argv) => ({
      argv: [runner, ...argv],
      enforcement: 'full',
      denialSignatures: ['permission denied'],
      runnerFailureRules: [{ allowedExitCodes: [1], fatalSignatures: ['sandbox exploded'] }],
    }))
    const harness = createHarness({
      mode: 'read-only',
      sandbox,
      subprocess: { spawn: () => immediateHandle({ stderr: 'sandbox exploded\n', exitCode: 1 }) },
    })
    await assert.rejects(
      harness.definition.execute({ description: 'Read', command: 'ls' }, EXEC),
      error => error instanceof SandboxUnavailableError
        && error.code === 'SANDBOX_UNAVAILABLE'
        && error.message.includes('Runner failure: sandbox exploded'),
    )

    const jobs = new FakeJobs()
    const bg = createHarness({
      mode: 'read-only',
      sandbox,
      jobs,
      subprocess: { spawn: () => immediateHandle({ stderr: 'sandbox exploded\n', exitCode: 1 }) },
    })
    try {
      const value = await bg.definition.execute({ description: 'BG read', command: 'ls', run_in_background: true }, EXEC)
      const record = jobs.records.get(value.jobId)
      const outcome = await record.done
      assert.equal(outcome.status, 'completed')
      assert.equal(outcome.exitCode, 1)
      assert.match(outcome.detail, /exit code: 1; \[sandbox: the sandbox runner itself failed under read-only mode — the command did not run; this is a sandbox problem, not a command failure]/)
    } finally {
      jobs.clear()
    }
  })

  it('sandbox preparation timeout returns a timed-out empty foreground result without spawning', async () => {
    let spawned = 0
    const sandbox = makeConfiningSandbox((argv, policy, signal) => new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    }))
    const harness = createHarness({
      mode: 'read-only',
      sandbox,
      subprocess: { spawn() { spawned += 1; return immediateHandle() } },
      config: { defaultTimeoutMs: 30, maxTimeoutMs: 30 },
    })
    const value = await harness.definition.execute({ description: 'Prepare', command: 'ls' }, EXEC)
    assert.equal(value.kind, 'foreground')
    assert.equal(value.exitCode, null)
    assert.equal(value.signal, null)
    assert.equal(value.timedOut, true)
    assert.equal(value.aborted, false)
    assert.equal(value.timeoutMs, 30)
    assert.deepEqual(value.stdout, { text: '', truncated: false })
    assert.deepEqual(value.stderr, { text: '', truncated: false })
    assert.deepEqual(value.sandbox, { mode: 'read-only', denied: false })
    assert.equal(spawned, 0)
    assert.equal(sandbox.calls[0].signal.aborted, true)
  })

  it('runner spawn failure in confined mode maps to SANDBOX_UNAVAILABLE', async () => {
    const runner = 'C:\\sandbox\\runner.exe'
    const error = Object.assign(new Error(`spawn ${runner} ENOENT`), {
      code: 'ENOENT',
      syscall: 'spawn ' + runner,
      path: runner,
    })
    const sandbox = makeConfiningSandbox(async (argv) => ({
      argv: [runner, ...argv],
      enforcement: 'full',
      denialSignatures: [],
      runnerFailureRules: [],
    }))
    const handle = {
      collected: { stdout: textReader(''), stderr: textReader('') },
      done: Promise.reject(error),
      terminate() {},
    }
    const harness = createHarness({ mode: 'read-only', sandbox, subprocess: { spawn: () => handle } })
    await assert.rejects(
      harness.definition.execute({ description: 'Read', command: 'ls' }, EXEC),
      err => err instanceof SandboxUnavailableError && err.code === 'SANDBOX_UNAVAILABLE' && err.message.includes('Runner failure:'),
    )
  })

  it('authority drift after approval aborts before spawning the command', async () => {
    let spawned = 0
    let mode = 'read-only'
    const harness = createHarness({
      mode: 'read-only',
      sandbox: makeConfiningSandbox(),
      approval: makeApproval('allowed-once'),
      subprocess: { spawn() { spawned += 1; return immediateHandle() } },
      workingDirectoryEnsure: async () => {
        mode = 'workspace-write'
        return WORKSPACE
      },
      policyResolve: (_input, state) => ({ mode, workspaceRoot: state.policy.workspaceRoot, additionalWritableRoots: [] }),
    })
    await assert.rejects(
      harness.definition.execute({ description: 'Write', command: 'touch x', sandbox_permissions: 'workspace-write', justification: 'why' }, EXEC),
      error => /AUTHORITY_CHANGED/.test(error.message),
    )
    assert.equal(spawned, 0)
  })

  // ---- rendering & presentation ---------------------------------------------

  it('renderResult handles truncation, stderr separation, empty output and official markers', () => {
    const base = {
      cwd: 'D:\\Code',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 1000,
      stdout: { text: '', truncated: false },
      stderr: { text: '', truncated: false },
    }
    assert.equal(renderResult(base), '(no output)')
    assert.equal(renderResult({ ...base, stdout: { text: 'a', truncated: false }, stderr: { text: 'b', truncated: false } }), 'a\n[stderr]\nb')
    assert.equal(renderResult({ ...base, stdout: { text: 'tail', truncated: true, spillPath: 'C:\\spill.txt' } }), 'tail\n[output truncated; full output: C:\\spill.txt]')
    assert.equal(renderResult({ ...base, stdout: { text: '', truncated: true } }), '[output truncated; full output: (unavailable)]')
    assert.equal(renderResult({ ...base, exitCode: 2 }).split('\n').at(-1), '[exit code: 2]')
    assert.equal(renderResult({ ...base, exitCode: null, signal: 'SIGKILL' }).split('\n').at(-1), '[killed by signal: SIGKILL]')
    assert.equal(renderResult({ ...base, timedOut: true, timeoutMs: 50, stopped: 'cancelled' }), '(no output)\n[timed out after 50ms]\n[stopped: cancelled]')
    const denied = renderResult({ ...base, exitCode: 1, sandbox: { mode: 'workspace-write', denied: true } }, ESCALATION_TARGETS)
    assert.equal(denied, `(no output)\n${sandboxDenialMarker('workspace-write')}\n${escalationHintMarker('command')}\n[exit code: 1]`)
    const deniedNoHint = renderResult({ ...base, exitCode: 1, sandbox: { mode: 'workspace-write', denied: true } }, [])
    assert.equal(deniedNoHint, `(no output)\n${sandboxDenialMarker('workspace-write')}\n[exit code: 1]`)
  })

  it('renderPromoted and renderJobRead mirror official job output notices', () => {
    assert.equal(renderPromoted({ output: '', timeoutMs: 50, jobId: 'bash-1' }), '[still running after 50ms; moved to background job bash-1]')
    assert.equal(renderPromoted({ output: 'a\n', timeoutMs: 50, jobId: 'bash-1' }), 'a\n[still running after 50ms; moved to background job bash-1]')
    assert.equal(renderPromoted({ output: 'a', timeoutMs: 50, jobId: 'bash-1' }), 'a\n[still running after 50ms; moved to background job bash-1]')
    assert.equal(renderJobRead('delta', true, ['C:\\a', 'C:\\b'], undefined, []), 'delta\n[some output was dropped from memory; full output: C:\\a, C:\\b]')
    assert.equal(renderJobRead('', true, [], undefined, []), '[some output was dropped from memory; full output: (unavailable)]')
    assert.equal(renderJobRead('x', false, [], { mode: 'read-only', denied: true }, ESCALATION_TARGETS), `x\n${sandboxDenialMarker('read-only')}\n${escalationHintMarker('command')}`)
    assert.equal(renderJobRead('', false, [], { mode: 'read-only', denied: false, runnerFailed: true }, ESCALATION_TARGETS), '[sandbox: the sandbox runner itself failed under read-only mode — the command did not run; this is a sandbox problem, not a command failure]')
  })

  it('parseExitStatus extracts terminal exit markers', () => {
    assert.deepEqual(parseExitStatus('out\n[exit code: 3]'), { body: 'out', exitCode: 3 })
    assert.deepEqual(parseExitStatus('out\n[killed by signal: SIGTERM]'), { body: 'out', signal: 'SIGTERM' })
    assert.deepEqual(parseExitStatus('out'), { body: 'out', exitCode: 0 })
    assert.deepEqual(parseExitStatus('(no output)'), { body: '(no output)', exitCode: 0 })
  })

  it('presentBashCall and presentBashResult mirror official cards', () => {
    assert.deepEqual(presentBashCall({ description: 'List files', command: 'ls', workdir: 'sub' }), {
      card: 'terminal', title: 'ls', description: 'List files', cwd: 'sub',
    })
    assert.deepEqual(presentBashCall({ description: 'Server', command: 'serve', run_in_background: true }), {
      card: 'generic', title: 'serve', kind: 'execute', rawInput: 'serve', content: [{ type: 'text', text: 'Server' }],
    })
    assert.deepEqual(presentBashCall({ command: 'pwd' }), { card: 'terminal', title: 'pwd' })
    assert.deepEqual(presentBashCall({ command: 'pwd', run_in_background: true }), {
      card: 'generic', title: 'pwd', kind: 'execute', rawInput: 'pwd',
    })

    const ok = presentBashResult({}, { content: [{ type: 'text', text: 'out\n[exit code: 3]' }], value: { kind: 'foreground' } })
    assert.deepEqual(ok, { card: 'terminal', output: 'out', exitCode: 3 })
    const sig = presentBashResult({}, { content: [{ type: 'text', text: 'out\n[killed by signal: SIGKILL]' }], value: { kind: 'foreground' } })
    assert.deepEqual(sig, { card: 'terminal', output: 'out', signal: 'SIGKILL' })
    const bg = presentBashResult({ run_in_background: true }, { content: [{ type: 'text', text: 'started background job bash-1\n\n' }], value: { kind: 'background' } })
    assert.deepEqual(bg, { card: 'generic', content: [{ type: 'text', text: '```console\nstarted background job bash-1\n```' }] })
    const promoted = presentBashResult({}, { content: [{ type: 'text', text: 'partial\n[still running after 50ms; moved to background job bash-1]' }], value: { kind: 'promoted' } })
    assert.equal(promoted.card, 'generic')
    const error = presentBashResult({}, { content: [{ type: 'text', text: 'boom' }], isError: true })
    assert.deepEqual(error, { card: 'generic', content: [{ type: 'text', text: '```console\nboom\n```' }] })
    assert.equal(presentBashResult({}, { content: [{ type: 'image' }] }), undefined)
    assert.equal(presentBashResult({}, { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), undefined)
  })

  it('canonicalBashResult preserves optional spillPath, enforcement and runnerFailed', () => {
    const value = canonicalBashResult({
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 10,
      stdout: { text: 'x', truncated: true, spillPath: 'C:\\spill' },
      stderr: { text: '', truncated: false },
      sandbox: { mode: 'read-only', denied: false, enforcement: 'full', runnerFailed: false },
    }, 'D:\\Code')
    assert.deepEqual(value, {
      cwd: 'D:\\Code',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 10,
      stdout: { text: 'x', truncated: true, spillPath: 'C:\\spill' },
      stderr: { text: '', truncated: false },
      sandbox: { mode: 'read-only', denied: false, enforcement: 'full', runnerFailed: false },
    })
  })
})
