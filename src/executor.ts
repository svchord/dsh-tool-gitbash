/**
 * Git Bash process executor, modeled on the official `dsh-bash-local` and
 * `dsh-bash-sandbox` service implementations: resolved specs, deadline/cancel
 * signals, collect-mode subprocess output with spill, sandbox confinement,
 * settlement facts, and the process handle consumed by the jobs adapter.
 */
import {
  classifyRunnerFailure,
  isRunnerSpawnFailure,
  matchesSignature,
  SandboxUnavailableError,
} from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, RunnerFailureRule, SandboxEnforcement, SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import { clampTimeout, deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import {
  adaptElectronRunner,
  errorMessage,
  gitBashProfileEnv,
  normalizeExitOutcome,
  shellEnvOverrides,
} from './execution.ts'
import type { GitBashProfile } from './git-bash.ts'
import {
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  GRACE_MS,
  MAX_OUTPUT_BYTES,
  MAX_SPILL_BYTES,
} from './constants.ts'

interface StreamRead {
  text: string
  lossy?: boolean | undefined
  spillPath?: string | undefined
  nextOffset: number
}

interface StreamReader {
  readFrom(offset: number): StreamRead
}

interface ExecutorConfig {
  defaultTimeoutMs?: number | undefined
  maxTimeoutMs?: number | undefined
  maxOutputBytes?: number | undefined
  maxSpillBytes?: number | undefined
  graceMs?: number | undefined
}

interface ExecutorContext {
  get(name: string): any
}

interface GitBashSpec {
  file: string
  profile?: GitBashProfile | undefined
}

interface ResolveRequest {
  command: string
  workdir?: string | undefined
  timeoutMs?: number | undefined
  onExpiry?: string | undefined
  stdoutMaxBytes?: number | undefined
  signal?: AbortSignal | undefined
  stdin?: unknown
  env?: Record<string, string | undefined> | undefined
  dshEnv?: Record<string, string | undefined> | undefined
  sandboxPolicy?: SandboxExecutionPolicy | undefined
}

interface ConfinementFacts {
  mode: SandboxMode
  enforcement: SandboxEnforcement
  denialSignatures: readonly string[]
  runnerFailureRules: readonly RunnerFailureRule[]
  runnerProgram: string
  workdir: string
}

interface ProcessOutcome {
  exitCode: number | null
  signal: string | null
}

interface ProcessHandle {
  status: string
  exitCode: number | null
  signal: string | null
  observed: { stdout: StreamReader; stderr: StreamReader }
  done: Promise<unknown>
  readOutput(): { delta: string; lossy?: boolean; stdoutSpillPath?: string; stderrSpillPath?: string }
  kill(): boolean
  result(): Promise<any>
  sandbox?: Record<string, unknown>
}

function withResolvers<T>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function finalOutput(reader: StreamReader): { text: string; truncated: boolean; spillPath?: string } {
  const read = reader.readFrom(0)
  return {
    text: read.text,
    truncated: read.lossy === true,
    ...(read.spillPath !== undefined ? { spillPath: read.spillPath } : {}),
  }
}

function collectedStreams(handle: any): { stdout: StreamReader; stderr: StreamReader } {
  const stdout = handle?.collected?.stdout
  const stderr = handle?.collected?.stderr
  if (stdout === undefined || stderr === undefined) {
    throw new Error('git-bash: subprocess implementation dropped a requested collect stream')
  }
  return { stdout, stderr }
}

export interface GitBashExecutorOptions {
  bash: GitBashSpec
  config: ExecutorConfig
}

/**
 * Create the Git Bash executor used by the tool. The executor resolves requests
 * with the plugin's timeout/output policy and executes through the host
 * `subprocess` service, optionally wrapping the argv with `sandbox.confine`.
 */
export function createGitBashExecutor(ctx: ExecutorContext, { bash, config }: GitBashExecutorOptions) {
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxTimeoutMs = Math.max(config.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS, defaultTimeoutMs)
  const maxOutputBytes = config.maxOutputBytes ?? MAX_OUTPUT_BYTES
  const maxSpillBytes = config.maxSpillBytes ?? MAX_SPILL_BYTES
  const graceMs = config.graceMs ?? GRACE_MS

  function resolve(request: ResolveRequest) {
    const timeoutMs = clampTimeout(request.timeoutMs, defaultTimeoutMs, maxTimeoutMs, 'git-bash: request.timeoutMs')
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      timeoutMs,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: request.stdoutMaxBytes ?? maxOutputBytes,
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      ...(request.stdin !== undefined ? { stdin: request.stdin } : {}),
      ...(request.env !== undefined ? { env: request.env } : {}),
      ...(request.dshEnv !== undefined ? { dshEnv: request.dshEnv } : {}),
      ...(request.sandboxPolicy !== undefined ? { sandboxPolicy: request.sandboxPolicy } : {}),
    }
  }

  async function execute(spec: any): Promise<ProcessHandle> {
    const policy = spec.sandboxPolicy
    const rawMode = policy?.mode
    if (policy === undefined || typeof rawMode !== 'string' || !SANDBOX_MODES.includes(rawMode as SandboxMode)) {
      throw new Error('EXECUTOR_UNAVAILABLE: an authoritative sandbox policy is unavailable; no command executed.')
    }
    const mode = rawMode as SandboxMode
    const confined = mode !== 'danger-full-access'

    let spawnSignal: AbortSignal | undefined
    let classify: () => { timedOut: boolean; aborted: boolean }
    let disarm = (): void => {}
    if (spec.onExpiry === 'kill') {
      const d = deadline(spec.signal, spec.timeoutMs, 'BASH_TIMEOUT')
      spawnSignal = d.signal
      classify = () => {
        const timedOut = timeoutOf(d.signal, 'BASH_TIMEOUT') !== undefined
        return { timedOut, aborted: d.signal.aborted && !timedOut }
      }
      disarm = () => { d[Symbol.dispose]() }
    } else {
      spawnSignal = spec.signal
      classify = () => ({ timedOut: false, aborted: spec.signal?.aborted === true })
    }

    let argv: string[] = []
    let confinementFacts: ConfinementFacts | undefined
    let preparationTimedOut = false

    try {
      if (!confined) {
        argv = [bash.file, '-c', spec.command]
      } else {
        const signal = spawnSignal ?? new AbortController().signal
        const cancelled = withResolvers<never>()
        const abort = () => cancelled.reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        try {
          argv = await Promise.race([
            Promise.resolve().then(async () => {
              signal.throwIfAborted()
              const sandbox = ctx.get('sandbox')
              if (typeof sandbox?.confine !== 'function') {
                throw new SandboxUnavailableError(mode, 'the confinement service is unavailable')
              }
              const prepared = await sandbox.confine([bash.file, '-c', spec.command], { ...policy, mode }, signal) as ConfinedArgv
              signal.throwIfAborted()
              if (prepared === null || typeof prepared !== 'object'
                || !Array.isArray(prepared.argv) || prepared.argv.length === 0
                || prepared.argv.some((part: unknown) => typeof part !== 'string' || part.length === 0)
                || (prepared.enforcement !== 'full' && prepared.enforcement !== 'partial')) {
                throw new SandboxUnavailableError(mode, 'the confinement provider returned an invalid preparation')
              }
              confinementFacts = {
                mode,
                enforcement: prepared.enforcement,
                denialSignatures: Array.isArray(prepared.denialSignatures) ? prepared.denialSignatures : [],
                runnerFailureRules: Array.isArray(prepared.runnerFailureRules) ? prepared.runnerFailureRules : [],
                runnerProgram: prepared.argv[0]!,
                workdir: spec.workdir,
              }
              return prepared.argv as string[]
            }),
            cancelled.promise,
          ])
        } catch (error) {
          if (!classify().timedOut) {
            disarm()
            throw error
          }
          preparationTimedOut = true
        } finally {
          signal.removeEventListener('abort', abort)
        }
      }
    } catch (error) {
      disarm()
      throw error
    }

    const profileEnv = gitBashProfileEnv(bash.profile, process.env.PATH ?? process.env.Path)
    const envInput = { ...shellEnvOverrides(process.env, { ...profileEnv, ...(spec.env ?? {}), ...(spec.dshEnv ?? {}) }) }
    const adapted = adaptElectronRunner(argv, envInput)
    argv = adapted.argv
    const env = adapted.env
    if (confinementFacts !== undefined) confinementFacts.runnerProgram = argv[0] ?? bash.file

    let running: any
    let syncSpawnError: { error: unknown } | undefined
    if (!preparationTimedOut) {
      const subprocess = ctx.get('subprocess')
      if (typeof subprocess?.spawn !== 'function') {
        disarm()
        throw new Error('EXECUTOR_UNAVAILABLE: the host subprocess service is unavailable; no command executed.')
      }
      try {
        running = subprocess.spawn({
          argv,
          cwd: spec.workdir,
          stdio: {
            stdin: spec.stdin !== undefined ? { data: spec.stdin } : 'ignore',
            stdout: { maxBytes: spec.stdoutMaxBytes, spill: { maxBytes: maxSpillBytes } },
            stderr: { maxBytes: maxOutputBytes, spill: { maxBytes: maxSpillBytes } },
          },
          graceMs,
          ...(spawnSignal !== undefined ? { signal: spawnSignal } : {}),
          env,
        })
      } catch (error) {
        syncSpawnError = { error }
      }
    }

    const emptyReader: StreamReader = {
      readFrom: () => ({ text: '', lossy: false, nextOffset: 0 }),
    }
    let collected: { stdout: StreamReader; stderr: StreamReader } = { stdout: emptyReader, stderr: emptyReader }
    if (running !== undefined) {
      try {
        collected = collectedStreams(running)
      } catch (error) {
        disarm()
        throw error
      }
    }

    let providerFailure: { error: unknown; note: string } | undefined
    let providerFailureReported = false
    const consumeProviderFailure = (): string => {
      if (providerFailure === undefined || providerFailureReported) return ''
      providerFailureReported = true
      return providerFailure.note
    }
    const observedStderr: StreamReader = {
      readFrom: (fromByte: number) => {
        if (providerFailure === undefined) return collected.stderr.readFrom(fromByte)
        const note = Buffer.from(providerFailure.note, 'utf8')
        return {
          text: note.subarray(Math.min(fromByte, note.length)).toString('utf8'),
          nextOffset: note.length,
          lossy: false,
        }
      },
    }

    const spawned: Promise<ProcessOutcome> = preparationTimedOut
      ? Promise.resolve({ exitCode: null, signal: null })
      : running !== undefined
        ? running.done
        : Promise.reject(syncSpawnError?.error ?? new Error('git-bash: subprocess spawn failed'))

    const onProcessDone = (proc: ProcessHandle, stderr: string, providerRejected: boolean, providerError: unknown): void => {
      if (!confined) {
        proc.sandbox = { mode, denied: false }
        return
      }
      if (confinementFacts === undefined) {
        proc.sandbox = { mode, denied: false }
        return
      }
      const facts = confinementFacts
      const runnerFailed = providerRejected
        ? isRunnerSpawnFailure(providerError, facts.runnerProgram, facts.workdir)
        : classifyRunnerFailure(proc.exitCode, stderr, facts.runnerFailureRules) !== undefined
      proc.sandbox = {
        mode: facts.mode,
        denied: !runnerFailed && matchesSignature(proc.exitCode, stderr, facts.denialSignatures),
        enforcement: facts.enforcement,
        ...(runnerFailed ? { runnerFailed: true } : {}),
      }
    }

    let stdoutOffset = 0
    let stderrOffset = 0
    let resultPromise: Promise<any> | undefined
    const proc: ProcessHandle = {
      status: 'running',
      exitCode: null,
      signal: null,
      observed: {
        stdout: collected.stdout,
        stderr: observedStderr,
      },
      done: spawned.then((outcome) => {
        const normalized = normalizeExitOutcome(outcome?.exitCode ?? null, outcome?.signal ?? null)
        const outcomeExitCode = normalized.exitCode
        const outcomeSignal = normalized.signal
        if (proc.status === 'running') {
          proc.status = spawnSignal?.aborted === true || outcomeSignal !== null ? 'killed' : 'completed'
        }
        proc.exitCode = outcomeExitCode
        proc.signal = outcomeSignal
        onProcessDone(proc, collected.stderr.readFrom(0).text, false, undefined)
        disarm()
      }, (error) => {
        if (running !== undefined && (proc.status === 'killed' || spawnSignal?.aborted === true)) {
          proc.status = 'killed'
          onProcessDone(proc, collected.stderr.readFrom(0).text, false, undefined)
          disarm()
          return
        }
        proc.status = 'killed'
        let detail = 'unprintable provider failure'
        try {
          detail = String(error)
        } catch {}
        providerFailure = {
          error,
          note: `subprocess failed before reporting an outcome: ${detail}`,
        }
        onProcessDone(proc, providerFailure.note, true, error)
        disarm()
      }),
      readOutput: () => {
        const out = collected.stdout.readFrom(stdoutOffset)
        const err = collected.stderr.readFrom(stderrOffset)
        stdoutOffset = out.nextOffset
        stderrOffset = err.nextOffset
        const failure = consumeProviderFailure()
        const failureSeparator = err.text.length > 0 && !err.text.endsWith('\n') ? '\n' : ''
        const errText = err.text + (failure.length > 0 ? `${failureSeparator}${failure}` : '')
        const separator = out.text.length > 0 && !out.text.endsWith('\n') ? '\n' : ''
        return {
          delta: out.text + (errText.length > 0 ? `${separator}[stderr]\n${errText}` : ''),
          lossy: out.lossy || err.lossy,
          ...(out.spillPath !== undefined ? { stdoutSpillPath: out.spillPath } : {}),
          ...(err.spillPath !== undefined ? { stderrSpillPath: err.spillPath } : {}),
        }
      },
      kill: () => {
        if (proc.status !== 'running') return false
        proc.status = 'killed'
        running?.terminate?.()
        return true
      },
      result: () => {
        resultPromise ??= proc.done.then(() => {
          if (providerFailure !== undefined) throw providerFailure.error
          const base = {
            exitCode: proc.exitCode,
            signal: proc.signal,
            ...classify(),
            timeoutMs: spec.timeoutMs,
            stdout: finalOutput(collected.stdout),
            stderr: finalOutput(collected.stderr),
          }
          if (!confined || confinementFacts === undefined) {
            return { ...base, sandbox: { mode, denied: false } }
          }
          const runnerFailure = classifyRunnerFailure(base.exitCode, base.stderr.text, confinementFacts.runnerFailureRules)
          if (runnerFailure !== undefined) throw new SandboxUnavailableError(mode, runnerFailure.detail)
          return {
            ...base,
            sandbox: {
              mode,
              denied: matchesSignature(base.exitCode, base.stderr.text, confinementFacts.denialSignatures),
              enforcement: confinementFacts.enforcement,
            },
          }
        }).catch((error) => {
          if (spec.signal?.aborted === true) spec.signal.throwIfAborted()
          if (confined && confinementFacts !== undefined
            && isRunnerSpawnFailure(error, confinementFacts.runnerProgram, spec.workdir)) {
            throw new SandboxUnavailableError(mode, errorMessage(error))
          }
          throw error
        })
        return resultPromise
      },
    }
    return proc
  }

  return { resolve, execute }
}