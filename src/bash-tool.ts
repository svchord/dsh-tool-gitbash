/**
 * The Git Bash `bash` tool definition and its model-facing behavior, modeled
 * on the official `@deepseek-ai/dsh-tool-bash` local execution path:
 * background jobs and timeout promotion through `ctx.jobs`, one-shot sandbox
 * escalation through `ctx.approval`, official schemas, rendering, markers,
 * presenters and guidance.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { JobRegistry } from '@deepseek-ai/dsh-jobs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import {
  ESCALATION_TARGETS,
  approveEscalation,
  escalationHintMarker,
  sandboxDenialMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
} from '@deepseek-ai/dsh-sandbox'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellRunResult, DshEnvironment } from '@deepseek-ai/dsh-shell'
import { subprocessSpawnFailure } from '@deepseek-ai/dsh-subprocess'
import {
  TOOL_ABORTED,
  ToolArgsError,
  ToolContextUnavailableError,
  defineTool,
} from '@deepseek-ai/dsh-tools'
import type { ToolCallView, ToolDefinition, ToolExecution, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'
import { BASH_TOOL_NAME } from './constants.ts'
import { createGitBashExecutor } from './executor.ts'
import { sameAuthority } from './execution.ts'
import type { GitBashProfile } from './git-bash.ts'
import type { ConfigValues } from './config.ts'
import { sessionWorkdir } from './workdir.ts'

export const BACKGROUND_UNAVAILABLE = 'background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs'

export const OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'background' },
        jobId: { type: 'string', required: true },
        cwd: { type: 'string', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'promoted' },
        cwd: { type: 'string', required: true },
        jobId: { type: 'string', required: true },
        timeoutMs: { type: 'number', required: true },
        output: { type: 'string', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'foreground' },
        cwd: { type: 'string', required: true },
        exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
        signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
        timedOut: { type: 'boolean', required: true },
        aborted: { type: 'boolean', required: true },
        stopped: { type: 'string' },
        timeoutMs: { type: 'number', required: true },
        stdout: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            text: { type: 'string', required: true },
            truncated: { type: 'boolean', required: true },
            spillPath: { type: 'string' },
          },
        },
        stderr: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            text: { type: 'string', required: true },
            truncated: { type: 'boolean', required: true },
            spillPath: { type: 'string' },
          },
        },
        sandbox: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: { type: 'string', required: true },
            denied: { type: 'boolean', required: true },
            enforcement: { type: 'string' },
            runnerFailed: { type: 'boolean' },
            remote: { type: 'boolean' },
          },
        },
      },
    },
  ],
} as const

export function bashDescription(): string {
  return 'Execute a bash command (`bash -c`) with local Git Bash and return its stdout/stderr. Each call runs in a fresh non-login shell; pass `workdir` instead of using `cd`. Managed `$DSH_*` variables expose current harness environment facts. Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. Provide `description` before `command` in the arguments. Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. An unset variable expands to an empty string, so guard variables in such paths with `${VAR:?}`. Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.'
}

export interface BuildParametersOptions {
  background?: boolean
  promote?: boolean
  escalation?: boolean
}

export function buildParameters({ background = false, promote = false, escalation = false }: BuildParametersOptions = {}) {
  return {
    description: {
      type: 'string' as const,
      description: 'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; "git status" → "Show working tree status"; "npm install" → "Install package dependencies".',
    },
    command: {
      type: 'string' as const,
      required: true as const,
      description: 'The bash command to execute.',
    },
    timeoutMs: {
      type: 'number' as const,
      description: promote
        ? 'Timeout in milliseconds. The executor applies its configured default and cap; on expiry the command moves to the background as a job instead of being killed.'
        : 'Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.',
    },
    workdir: {
      type: 'string' as const,
      description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.',
    },
    ...(background ? {
      run_in_background: {
        type: 'boolean' as const,
        description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.',
      },
    } : {}),
    ...(escalation ? {
      sandbox_permissions: {
        type: 'string' as const,
        enum: [...ESCALATION_TARGETS],
        description: sandboxPermissionsDescription('command'),
      },
      justification: {
        type: 'string' as const,
        description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. Use the language of the user’s current request.',
      },
    } : {}),
  }
}

interface AdvertisedArgs {
  escalation: boolean
  background: boolean
}

function rejectUnadvertisedArgs(args: Record<string, any>, advertised: AdvertisedArgs): void {
  if (!advertised.escalation && (args.sandbox_permissions !== undefined || (args.justification ?? '').trim() !== '')) {
    throw new ToolArgsError(['sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)'])
  }
  if (!advertised.background && args.run_in_background === true) {
    throw new ToolArgsError(['run_in_background is disabled for this deployment (enableRunInBackground: false)'])
  }
}

function validateCommandArgs(args: Record<string, any>): void {
  if (typeof args.command !== 'string' || args.command.trim().length === 0) {
    throw new ToolArgsError(['invalid command: expected a non-empty string'])
  }
  if (args.description !== undefined && (typeof args.description !== 'string' || args.description.trim().length === 0)) {
    throw new ToolArgsError(['invalid description: expected a non-empty string'])
  }
  if (args.timeoutMs !== undefined && (typeof args.timeoutMs !== 'number' || !Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new ToolArgsError([`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`])
  }
  if (args.workdir !== undefined && typeof args.workdir !== 'string') {
    throw new ToolArgsError(['invalid workdir: expected a string'])
  }
  if (args.run_in_background !== undefined && typeof args.run_in_background !== 'boolean') {
    throw new ToolArgsError(['invalid run_in_background: expected a boolean'])
  }
  if (args.justification !== undefined && typeof args.justification !== 'string') {
    throw new ToolArgsError(['invalid justification: expected a string'])
  }
}

export function validateBashArgs(args: Record<string, any>, effectiveMode: SandboxMode | undefined, advertised: AdvertisedArgs): void {
  validateCommandArgs(args)
  rejectUnadvertisedArgs(args, advertised)
  if (args.sandbox_permissions !== undefined && args.sandbox_permissions === effectiveMode) return
  const justification = args.sandbox_permissions === undefined && typeof args.justification === 'string' && args.justification.trim() === ''
    ? undefined
    : args.justification
  validateEscalationArgs(args.sandbox_permissions, justification)
}

export function resolveWorkdir(modelWorkdir: string | undefined, sessionCwd: string | undefined): string | undefined {
  if (modelWorkdir === undefined) return sessionCwd
  if (sessionCwd !== undefined && !path.isAbsolute(modelWorkdir)) return `${sessionCwd}${path.sep}${modelWorkdir}`
  return modelWorkdir
}

function assertWorkdir(candidate: unknown): string {
  if (typeof candidate !== 'string' || candidate === '') {
    throw new ToolArgsError(['invalid workdir: expected an absolute directory path'])
  }
  let stat: fs.Stats | undefined
  try {
    stat = fs.statSync(candidate, { throwIfNoEntry: false })
  } catch {
    throw new ToolArgsError([`invalid workdir: cannot access directory: ${candidate}`])
  }
  if (stat?.isDirectory() !== true) {
    throw new ToolArgsError([`invalid workdir: must be an existing directory, got ${candidate}`])
  }
  return candidate
}

/** Resolve the session workspace, preferring host `workingDirectory.ensure`. */
async function resolveSessionCwd(ctx: Context, agent: any, signal?: AbortSignal): Promise<string> {
  const service = ctx.get('workingDirectory')
  let value: unknown
  if (service !== undefined && typeof service.ensure === 'function') {
    value = await service.ensure(agent, signal)
    if (typeof value !== 'string' || !path.isAbsolute(value)) {
      throw new Error('EXECUTOR_UNAVAILABLE: the workingDirectory service returned a non-absolute session cwd: ' + JSON.stringify(value))
    }
    return value
  }
  value = agent?.session?.header?.cwd
  if (typeof value === 'string' && value !== '') return value
  throw new Error('EXECUTOR_UNAVAILABLE: an authoritative session workspace is required; no command executed.')
}

export function canonicalBashResult(result: ShellRunResult, cwd: string) {
  const output = (stream: ShellRunResult['stdout']) => ({
    text: stream.text,
    truncated: stream.truncated,
    ...(stream.spillPath !== undefined ? { spillPath: stream.spillPath } : {}),
  })
  return {
    cwd,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: result.aborted,
    timeoutMs: result.timeoutMs,
    stdout: output(result.stdout),
    stderr: output(result.stderr),
    ...(result.sandbox !== undefined ? {
      sandbox: {
        mode: result.sandbox.mode,
        denied: result.sandbox.denied,
        ...(result.sandbox.enforcement !== undefined ? { enforcement: result.sandbox.enforcement } : {}),
        ...(result.sandbox.runnerFailed !== undefined ? { runnerFailed: result.sandbox.runnerFailed } : {}),
      },
    } : {}),
  }
}

function streamText(output: { text: string; truncated: boolean; spillPath?: string }): string {
  if (!output.truncated) return output.text
  const notice = `[output truncated; full output: ${output.spillPath ?? '(unavailable)'}]`
  return output.text.length === 0 ? notice : `${output.text}\n${notice}`
}

export function renderResult(result: any, escalationModes: readonly string[] = []): string {
  const out = streamText(result.stdout)
  const err = streamText(result.stderr)
  let body = out
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'
  const markers: string[] = []
  if (result.sandbox?.denied) {
    markers.push(sandboxDenialMarker(result.sandbox.mode))
    if (escalationModes.length > 0) markers.push(escalationHintMarker('command'))
  }
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`)
  if (result.stopped !== undefined) markers.push(`[stopped: ${result.stopped}]`)
  if (result.signal !== null) markers.push(`[killed by signal: ${result.signal}]`)
  else if (result.exitCode !== 0) markers.push(`[exit code: ${result.exitCode}]`)
  if (markers.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

export function renderPromoted(promoted: { output: string; timeoutMs: number; jobId: string }): string {
  return `${promoted.output.length > 0 ? promoted.output.endsWith('\n') ? promoted.output : `${promoted.output}\n` : ''}[still running after ${promoted.timeoutMs}ms; moved to background job ${promoted.jobId}]`
}

export function renderJobRead(delta: string, lossy: boolean, spillPaths: readonly string[], sandbox: any, escalationModes: readonly string[] = []): string {
  const notices: string[] = []
  if (lossy) notices.push(`[some output was dropped from memory; full output: ${spillPaths.length > 0 ? spillPaths.join(', ') : '(unavailable)'}]`)
  if (sandbox?.runnerFailed) notices.push(`[sandbox: the sandbox runner itself failed under ${sandbox.mode} mode — the command did not run; this is a sandbox problem, not a command failure]`)
  else if (sandbox?.denied) {
    notices.push(sandboxDenialMarker(sandbox.mode))
    if (escalationModes.length > 0) notices.push(escalationHintMarker('command'))
  }
  if (notices.length === 0) return delta
  return `${delta}${delta.length > 0 && !delta.endsWith('\n') ? '\n' : ''}${notices.join('\n')}`
}

function sandboxNotes(sandbox: any, escalationModes: readonly string[]): string[] {
  if (sandbox?.runnerFailed) return [`[sandbox: the sandbox runner itself failed under ${sandbox.mode} mode — the command did not run; this is a sandbox problem, not a command failure]`]
  if (sandbox?.denied) {
    const notes = [sandboxDenialMarker(sandbox.mode)]
    if (escalationModes.length > 0) notes.push(escalationHintMarker('command'))
    return notes
  }
  return []
}

function processOutcome(proc: any, escalationModes: readonly string[] = []) {
  const base = proc.status === 'killed' ? {
    status: 'killed',
    detail: proc.signal !== null ? `signal: ${proc.signal}` : 'killed before exit',
  } : {
    status: 'completed',
    detail: `exit code: ${proc.exitCode ?? 0}`,
    exitCode: proc.exitCode ?? 0,
  }
  const notes = sandboxNotes(proc.sandbox, escalationModes)
  return notes.length === 0 ? base : { ...base, detail: `${base.detail}; ${notes.join(' ')}` }
}

function processSources(proc: () => any) {
  const source = (channel: 'stdout' | 'stderr') => ({
    channel,
    read: (fromByte: number) => {
      const live = proc()
      return live === undefined
        ? { text: '', nextOffset: fromByte, lossy: false }
        : live.observed[channel].readFrom(fromByte)
    },
  })
  return [source('stdout'), source('stderr')]
}

function ringDelta(chunks: Array<{ channel: string; text: string }>): string {
  const out = chunks.filter(chunk => chunk.channel !== 'stderr').map(chunk => chunk.text).join('')
  const err = chunks.filter(chunk => chunk.channel === 'stderr').map(chunk => chunk.text).join('')
  const separator = out.length > 0 && !out.endsWith('\n') ? '\n' : ''
  return out + (err.length > 0 ? `${separator}[stderr]\n${err}` : '')
}

function processJob(start: (signal: AbortSignal) => Promise<any>, outcome: (proc: any) => any) {
  const controller = new AbortController()
  let proc: any
  let failure: { error: unknown } | undefined
  return {
    cancel: (reason: unknown) => {
      if (controller.signal.aborted) return
      controller.abort(reason)
      proc?.kill()
    },
    done: (async () => {
      try {
        proc = await start(controller.signal)
        try {
          if (controller.signal.aborted) proc.kill()
        } finally {
          await proc.done
        }
        return outcome(proc)
      } catch (error) {
        const killed = controller.signal.aborted && proc === undefined
        if (!killed) failure = { error }
        return {
          status: killed ? 'killed' : 'failed',
          detail: error instanceof Error ? error.message : String(error),
        }
      }
    })(),
    failure: () => failure,
  }
}

export function presentBashCall(args: Record<string, any>): ToolCallView {
  if (args.run_in_background === true) {
    return {
      card: 'generic',
      title: args.command,
      kind: 'execute',
      rawInput: args.command,
      ...(args.description !== undefined ? { content: [{ type: 'text', text: args.description }] } : {}),
    }
  }
  return {
    card: 'terminal',
    title: args.command,
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.workdir !== undefined ? { cwd: args.workdir } : {}),
  }
}

export function presentBashResult(args: any, result: ToolResult): ToolResultView | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const raw = block.text
  const isBackground = typeof args === 'object' && args !== null && args.run_in_background === true
  const isPromoted = (result as { value?: { kind?: unknown } }).value?.kind === 'promoted'
  if (isBackground || isPromoted || result.isError) {
    return {
      card: 'generic',
      content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }],
    }
  }
  const { body, ...exit } = parseExitStatus(raw)
  return { card: 'terminal', output: body, ...exit } as ToolResultView
}

function jobIdentity(args: Record<string, any>, exec: any) {
  return {
    kind: 'bash',
    label: args.command,
    toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
    ...(exec.agent ? { owner: exec.agent.id } : {}),
  }
}

function toolAborted(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

function launchFailure(error: unknown, signal?: AbortSignal): unknown {
  return signal?.aborted && error === signal.reason ? error : subprocessSpawnFailure(error, 'bash')
}

function hasJobs(jobs: any): boolean {
  return jobs !== undefined && jobs !== null
    && typeof jobs.start === 'function'
    && typeof jobs.wait === 'function'
    && typeof jobs.read === 'function'
    && typeof jobs.kill === 'function'
    && typeof jobs.remove === 'function'
}

export interface CreateBashToolOptions {
  bash: { file: string; profile?: GitBashProfile | undefined }
  config?: ConfigValues
}

/**
 * Build the `definitionFor(capabilities)` factory. `capabilities.jobs` is the
 * host jobs registry captured when the current variant was registered;
 * `capabilities.escalation` toggles the sandbox escalation argument group.
 */
export function createBashTool(ctx: Context, { bash, config = {} }: CreateBashToolOptions) {
  const backgroundEnabled = config.enableRunInBackground !== false
  const promoteOnTimeout = (config.promoteOnTimeout !== false) && backgroundEnabled
  const executor = createGitBashExecutor(ctx, { bash, config })

  const definitionFor = (capabilities: { jobs?: any; escalation?: boolean } = {}) => {
    const jobs = backgroundEnabled && hasJobs(capabilities.jobs) ? capabilities.jobs : undefined
    const background = jobs !== undefined
    const promote = promoteOnTimeout && background
    const escalationModes = capabilities.escalation === true ? [...ESCALATION_TARGETS] : []
    const advertised = { escalation: escalationModes.length > 0, background: backgroundEnabled }

    const approveBashEscalation = (mode: string, justification: string, exec: ToolExecution, standingPolicy: SandboxExecutionPolicy) => {
      const effectiveMode = standingPolicy.mode
      return approveEscalation({
        requestedMode: mode,
        justification,
        effectiveMode,
        subject: 'command',
      }, {
        approver: ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName: BASH_TOOL_NAME,
        signal: exec.signal,
      })
    }

    // DSH 0.4 added `attached`: a foreground job registered this way stays out
    // of the background roster and `job_list` until `detach()` promotes it on
    // timeout. Older registries lack `detach` and ignore the flag, so only
    // mark jobs attached when the registry can actually promote them.
    const canDetach = (registry: any): boolean => typeof registry.detach === 'function'

    const startJob = (registry: any, args: Record<string, any>, exec: any, spec: any, attached = false) => {
      let proc: any
      let stopped: unknown
      let hooks: any
      return {
        id: registry.start({
          ...jobIdentity(args, exec),
          ...(attached && canDetach(registry) ? { attached: true } : {}),
          output: processSources(() => proc),
          run: () => {
            const job = processJob(async (signal) => {
              proc = await executor.execute({ ...spec, signal })
              return proc
            }, (started: any) => processOutcome(started, escalationModes))
            hooks = job
            return {
              done: job.done,
              cancel: (reason: unknown) => {
                stopped = reason
                job.cancel(reason)
              },
            }
          },
        }),
        process: () => proc,
        stopped: () => stopped,
        failure: () => hooks?.failure(),
      }
    }

    const waitOnJob = async (registry: any, attached: any, exec: any, spec: any) => {
      const owner = exec.agent?.id
      const timeoutMs = spec.timeoutMs
      /**
       * Stop the job on this call's own account and stay on it until it
       * settles, so no completion notice follows a result this call already
       * carries; the record then leaves with the call, as the model never saw
       * the id. If it is still alive when the wait expires, detach it into
       * the background roster so it stays visible alongside any later
       * completion notice (DSH 0.4; older registries have no `detach`).
       */
      const stop = async (reason: string) => {
        registry.kill(attached.id, owner, reason)
        const settled = await registry.wait(attached.id, timeoutMs, owner)
        if (settled.status !== 'running' && settled.status !== 'stopping') registry.remove(attached.id, owner)
        else if (canDetach(registry)) registry.detach(attached.id, owner)
        return settled
      }
      let view: any
      try {
        view = await registry.wait(attached.id, timeoutMs, owner, exec.signal)
      } catch {
        await stop('tool call aborted')
        throw toolAborted()
      }
      if ((view.status === 'running' || view.status === 'stopping') && attached.process() === undefined) {
        await stop('timed out during preparation')
        return {
          kind: 'foreground' as const,
          cwd: spec.workdir,
          exitCode: null,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
          ...(spec.sandboxPolicy !== undefined ? { sandbox: { mode: spec.sandboxPolicy.mode, denied: false } } : {}),
        }
      }
      if (view.status === 'running' || view.status === 'stopping') {
        // The wait timed out: promote the attached job into the background
        // roster so it becomes visible to the UI and `job_list` only now.
        if (canDetach(registry)) registry.detach(attached.id, owner)
        const read = registry.read(attached.id, owner)
        return {
          kind: 'promoted' as const,
          cwd: spec.workdir,
          jobId: attached.id,
          timeoutMs,
          output: renderJobRead(ringDelta(read.chunks), read.lossy, read.job.output.spillPaths ?? [], attached.process()?.sandbox, escalationModes),
        }
      }
      registry.remove(attached.id, owner)
      const proc = attached.process()
      if (proc === undefined) {
        const failure = attached.failure()
        throw failure === undefined ? new Error(view.detail) : launchFailure(failure.error, exec.signal)
      }
      const result = await proc.result().catch((error: unknown) => {
        throw launchFailure(error, exec.signal)
      })
      const stopped = attached.stopped()
      return {
        kind: 'foreground' as const,
        ...canonicalBashResult(result, spec.workdir),
        ...(stopped !== undefined ? { stopped } : {}),
      }
    }

    async function execute(args: any, exec: ToolExecution) {
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        throw new ToolArgsError(['arguments must be an object'])
      }
      const sandboxPolicy: SandboxPolicyService | undefined = ctx.get('sandboxPolicy')
      if (sandboxPolicy === undefined || typeof sandboxPolicy.resolve !== 'function') {
        throw new Error('EXECUTOR_UNAVAILABLE: the host sandboxPolicy service is unavailable; no command executed.')
      }
      const policyInput = exec.agent === undefined ? {} : { session: exec.agent.session }
      if (exec.agent !== undefined && exec.agent.session === undefined) {
        throw new Error('EXECUTOR_UNAVAILABLE: an authoritative session is required; no command executed.')
      }
      const standingPolicy = sandboxPolicy.resolve(policyInput)
      if (standingPolicy === null || typeof standingPolicy !== 'object'
        || typeof standingPolicy.mode !== 'string'
        || !SANDBOX_MODES.includes(standingPolicy.mode as SandboxMode)) {
        throw new Error('EXECUTOR_UNAVAILABLE: an authoritative session policy is unavailable; no command executed.')
      }
      validateBashArgs(args, standingPolicy.mode, advertised)
      if (args.sandbox_permissions !== undefined
        && typeof args.sandbox_permissions === 'string'
        && !['workspace-write', 'danger-full-access', 'read-only'].includes(args.sandbox_permissions)) {
        throw new ToolArgsError([`invalid sandbox_permissions: must be one of ${JSON.stringify(ESCALATION_TARGETS)}`])
      }
      if (escalationModes.length === 0 && args.sandbox_permissions !== undefined) {
        // Unreachable after rejectUnadvertisedArgs; kept as a fail-closed guard.
        throw new ToolArgsError(['sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)'])
      }
      const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
        ? await approveBashEscalation(args.sandbox_permissions, args.justification, exec, standingPolicy)
        : undefined
      const policy = approvedMode === undefined ? standingPolicy : { ...standingPolicy, mode: approvedMode }

      const cwd = exec.agent === undefined ? undefined : await resolveSessionCwd(ctx, exec.agent, exec.signal)
      const workdir = assertWorkdir(sessionWorkdir(args.workdir, { cwd }))
      let dshEnv: DshEnvironment = {} as DshEnvironment
      const shellEnv = ctx.get('shellEnv')
      if (typeof shellEnv?.collect === 'function') dshEnv = shellEnv.collect(exec) ?? {} as DshEnvironment
      const request: ShellExecRequest = {
        command: args.command,
        workdir,
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
        dshEnv,
        sandboxPolicy: policy,
      }

      const checkAuthority = () => {
        const current = sandboxPolicy.resolve(policyInput)
        if (!sameAuthority(current, standingPolicy)) {
          throw new Error('AUTHORITY_CHANGED: session authority changed before execution; no command executed. Read the current policy before another call.')
        }
      }

      if (args.run_in_background === true) {
        if (jobs === undefined) throw new ToolContextUnavailableError(BACKGROUND_UNAVAILABLE)
        if (exec.signal?.aborted) throw toolAborted()
        checkAuthority()
        const spec = executor.resolve({ ...request, onExpiry: 'none' })
        return {
          kind: 'background' as const,
          jobId: startJob(jobs, args, exec, spec).id,
          cwd: spec.workdir,
        }
      }
      if (jobs !== undefined && promote) {
        checkAuthority()
        const spec = executor.resolve({ ...request, onExpiry: 'none' })
        let attached: any
        try {
          // A foreground call registers an attached job the tool waits on,
          // staying out of the background roster until the timeout promotes
          // (detaches) it.
          attached = startJob(jobs, args, exec, spec, true)
        } catch (error) {
          ctx.logger.warn(`bash: job registration refused, running in the foreground with the timeout kill instead: ${String(error)}`)
        }
        if (attached !== undefined) return waitOnJob(jobs, attached, exec, spec)
      }
      checkAuthority()
      const spec = executor.resolve({ ...request, signal: exec.signal, onExpiry: 'kill' })
      let result: any
      try {
        result = await (await executor.execute(spec)).result()
      } catch (error) {
        throw launchFailure(error, exec.signal)
      }
      if (result.aborted) throw toolAborted()
      return {
        kind: 'foreground' as const,
        ...canonicalBashResult(result, spec.workdir),
      }
    }

    const tool = defineTool({
      name: BASH_TOOL_NAME,
      description: bashDescription(),
      parameters: buildParameters({ background, promote, escalation: escalationModes.length > 0 }),
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => {
          if (value.kind === 'background') {
            return [{ type: 'text', text: `started background job ${value.jobId}` }]
          }
          if (value.kind === 'promoted') {
            return [{ type: 'text', text: renderPromoted(value) }]
          }
          return [{ type: 'text', text: renderResult(value, escalationModes) }]
        },
        presentationMeta: (_args, value) => ({ cwd: value.cwd }),
      },
      guidance: {
        order: 'TOOL_BASH',
        text: 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.',
        retirement: 'The bash tool is no longer available. Its guidance no longer applies.',
      },
      presentCall: presentBashCall,
      presentResult: presentBashResult,
      execute,
    })
    // Keep the model's required fields separate from the schema defineTool uses for execution and replay.
    return { ...tool, parameters: { ...tool.parameters, required: ['description', 'command'] } }
  }

  return { definitionFor }
}