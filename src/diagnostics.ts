/**
 * Host diagnostics backing the bundle settings card: a snapshot of how Git
 * Bash was resolved and which host services are composed, plus a plain probe
 * that runs a tiny command through the same profile environment the `bash`
 * tool exports. DSH's Windows ACL sandbox cannot run MSYS2/Git Bash, so no
 * confined probe is offered.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConfigValues } from './config.ts'
import { DEFAULT_MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, MAX_OUTPUT_BYTES, MAX_SPILL_BYTES } from './constants.ts'
import {
  adaptElectronRunner,
  errorMessage,
  gitBashProfileEnv,
  normalizeExitOutcome,
  shellEnvOverrides,
} from './execution.ts'
import { gitBashPathEntries } from './git-bash.ts'
import type { ResolveGitBashResult } from './git-bash.ts'
import { PROBE_COMMAND, PROBE_TIMEOUT_MS } from './diagnostics-types.ts'
import type {
  AgentPublicationSummary,
  BashSource,
  CapabilitiesSummary,
  ConfigSummary,
  DiagnosticsSnapshot,
  EnvironmentSummary,
  ProbeReport,
  ResolvedBashSummary,
  RuntimeSummary,
} from './diagnostics-types.ts'

/** The session-manager face the diagnostics read from. */
export interface DiagnosticsSessionFace {
  snapshot(): { ready: boolean; hidePwsh: boolean; agents: AgentPublicationSummary[] }
}

/** Mutable runtime facts shared between `apply` and the diagnostics routes. */
export interface DiagnosticsRuntime {
  resolved: ResolveGitBashResult
  config: ConfigValues
  mounted: boolean
  error: string | null
  session: DiagnosticsSessionFace | undefined
}

/** Values parsed from {@link PROBE_COMMAND} stdout. */
export interface ProbeFacts {
  uname: string | null
  bashVersion: string | null
  msystem: string | null
  pwd: string | null
}

interface StreamReaderFace {
  readFrom?(offset: number): { text?: unknown } | undefined
}

interface StreamRead {
  text: string
}

function safeService(ctx: Context, name: string): any {
  try {
    return ctx.get(name as any)
  } catch {
    return undefined
  }
}

function envString(value: string | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function readStream(reader: unknown): string {
  const face = reader as StreamReaderFace | undefined
  if (face === undefined || face === null || typeof face.readFrom !== 'function') return ''
  try {
    const read = face.readFrom(0) as StreamRead | undefined
    return typeof read?.text === 'string' ? read.text : ''
  } catch {
    return ''
  }
}

/** Parse the `key=value` lines emitted by {@link PROBE_COMMAND}. */
export function parseProbeOutput(stdout: string): ProbeFacts {
  const facts: ProbeFacts = { uname: null, bashVersion: null, msystem: null, pwd: null }
  for (const line of stdout.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (key === 'uname') facts.uname = value === '' ? null : value
    else if (key === 'bash') facts.bashVersion = value === '' ? null : value
    else if (key === 'msystem') facts.msystem = value === '' ? null : value
    else if (key === 'pwd') facts.pwd = value === '' ? null : value
  }
  return facts
}

/** Effective timeout policy shown by the card; mirrors the executor's clamping inputs. */
function effectiveConfig(config: ConfigValues): ConfigSummary {
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  return {
    bashPath: config.bashPath ?? '',
    hidePwsh: config.hidePwsh !== false,
    defaultTimeoutMs,
    maxTimeoutMs: Math.max(config.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS, defaultTimeoutMs),
    enableRunInBackground: config.enableRunInBackground !== false,
    promoteOnTimeout: config.promoteOnTimeout !== false,
  }
}

function resolvedSummary(resolved: ResolveGitBashResult): ResolvedBashSummary {
  if (!resolved.available) {
    return {
      available: false,
      source: resolved.source as BashSource,
      file: null,
      requestedFile: null,
      detail: resolved.detail,
      profile: null,
    }
  }
  const profile = resolved.profile === undefined
    ? null
    : {
      root: resolved.profile.root,
      msystem: resolved.profile.msystem,
      pathEntries: gitBashPathEntries(resolved.profile),
    }
  return {
    available: true,
    source: resolved.source,
    file: resolved.file,
    requestedFile: resolved.requestedFile ?? null,
    detail: resolved.detail,
    profile,
  }
}

function capabilitiesOf(ctx: Context): CapabilitiesSummary {
  const jobs = safeService(ctx, 'jobs')
  const sandbox = safeService(ctx, 'sandbox')
  const sandboxPolicy = safeService(ctx, 'sandboxPolicy')
  const approval = safeService(ctx, 'approval')
  const shellEnv = safeService(ctx, 'shellEnv')
  const subprocess = safeService(ctx, 'subprocess')
  return {
    jobs: jobs !== undefined && jobs !== null,
    sandbox: sandbox !== undefined && sandbox !== null,
    sandboxConfine: typeof sandbox?.confine === 'function',
    sandboxPolicy: typeof sandboxPolicy?.resolve === 'function',
    approval: approval !== undefined && approval !== null,
    shellEnv: typeof shellEnv?.collect === 'function',
    systemPrompt: safeService(ctx, 'systemPrompt') !== undefined,
    subprocess: typeof subprocess?.spawn === 'function',
    workingDirectory: safeService(ctx, 'workingDirectory') !== undefined,
    agents: typeof safeService(ctx, 'agents')?.list === 'function',
  }
}

function runtimeSummary(runtime: DiagnosticsRuntime, config: ConfigSummary): RuntimeSummary {
  const session = runtime.session?.snapshot()
  return {
    mounted: runtime.mounted,
    error: runtime.error,
    hidePwsh: session?.hidePwsh ?? config.hidePwsh,
    ready: session?.ready ?? false,
    agents: session?.agents ?? [],
  }
}

/** Capture the diagnostics snapshot served by `GET /api/dsh-tool-gitbash/diagnostics`. */
export function collectDiagnostics(ctx: Context, runtime: DiagnosticsRuntime): DiagnosticsSnapshot {
  const config = effectiveConfig(runtime.config)
  const environment: EnvironmentSummary = {
    DSH_GIT_BASH_PATH: envString(process.env.DSH_GIT_BASH_PATH),
    GIT_BASH: envString(process.env.GIT_BASH),
  }
  return {
    platform: process.platform,
    config,
    environment,
    resolved: resolvedSummary(runtime.resolved),
    capabilities: capabilitiesOf(ctx),
    runtime: runtimeSummary(runtime, config),
  }
}

function spawnFailureText(error: unknown, timedOut: boolean): string {
  if (timedOut) return `the probe did not finish within ${PROBE_TIMEOUT_MS}ms`
  return errorMessage(error)
}

/**
 * Run the plain probe through the host `subprocess` service using the same
 * profile environment the tool exports (`MSYSTEM`, composed `PATH`,
 * PWD/OLDPWD tombstones). Never throws.
 */
export async function runProbe(
  ctx: Context,
  runtime: DiagnosticsRuntime,
  callerSignal?: AbortSignal,
): Promise<ProbeReport> {
  const started = Date.now()
  const base: ProbeReport = {
    ok: false,
    exitCode: null,
    signal: null,
    timedOut: false,
    durationMs: 0,
    stdout: '',
    stderr: '',
    uname: null,
    bashVersion: null,
    msystem: null,
    pwd: null,
    error: null,
  }
  const finish = (patch: Partial<ProbeReport>): ProbeReport => ({
    ...base,
    ...patch,
    durationMs: Date.now() - started,
  })

  const bash = runtime.resolved
  if (!bash.available) return finish({ error: bash.detail })

  const subprocess = safeService(ctx, 'subprocess')
  if (typeof subprocess?.spawn !== 'function') {
    return finish({ error: 'the host subprocess service is unavailable' })
  }

  const timeoutSignal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  const signal = callerSignal === undefined ? timeoutSignal : AbortSignal.any([callerSignal, timeoutSignal])
  const timedOut = (): boolean => timeoutSignal.aborted

  const profileEnv = gitBashProfileEnv(bash.profile, process.env.PATH ?? process.env.Path)
  const envInput = { ...shellEnvOverrides(process.env, profileEnv) }
  const adapted = adaptElectronRunner([bash.file, '-c', PROBE_COMMAND], envInput)
  const argv = adapted.argv
  const env = adapted.env

  let running: any
  try {
    running = subprocess.spawn({
      argv,
      cwd: process.cwd(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: MAX_OUTPUT_BYTES, spill: { maxBytes: MAX_SPILL_BYTES } },
        stderr: { maxBytes: MAX_OUTPUT_BYTES, spill: { maxBytes: MAX_SPILL_BYTES } },
      },
      graceMs: 500,
      signal,
      env,
    })
  } catch (error) {
    return finish({ error: spawnFailureText(error, timedOut()) })
  }

  const stdoutReader: unknown = running?.collected?.stdout
  const stderrReader: unknown = running?.collected?.stderr
  try {
    const outcome = await running.done
    const normalized = normalizeExitOutcome(outcome?.exitCode ?? null, outcome?.signal ?? null)
    const stdout = readStream(stdoutReader)
    const stderr = readStream(stderrReader)
    const parsed = parseProbeOutput(stdout)
    return finish({
      ok: !timedOut() && normalized.exitCode === 0 && normalized.signal === null,
      exitCode: normalized.exitCode,
      signal: normalized.signal === null ? null : String(normalized.signal),
      timedOut: timedOut(),
      stdout,
      stderr,
      uname: parsed.uname,
      bashVersion: parsed.bashVersion,
      msystem: parsed.msystem,
      pwd: parsed.pwd,
      error: null,
    })
  } catch (error) {
    return finish({ timedOut: timedOut(), error: spawnFailureText(error, timedOut()) })
  }
}