/**
 * Shared wire contract between the Host diagnostics module and the browser
 * bundle settings card. Pure types and constants only: this file is imported by
 * both the Node host bundle and the browser client bundle.
 */

/** Profile row id and settings namespace of the plugin; also the settings card's `configForms` key. */
export const SETTINGS_KEY = 'dsh-tool-gitbash'

/** Exact Host fetch routes backing the settings card. */
export const DIAGNOSTICS_ROUTE = '/api/dsh-tool-gitbash/diagnostics'
export const PROBE_ROUTE = '/api/dsh-tool-gitbash/probe'

/** Upper bound for one diagnostic probe. */
export const PROBE_TIMEOUT_MS = 15_000

/**
 * Command run by the probe. Emits `key=value` lines parsed by the Host so the
 * card can show the runtime facts that only exist inside bash: kernel name,
 * bash version, effective MSYSTEM, and the Windows spelling of the working
 * directory (`pwd -W`), which exposes a leaked Windows-style PWD.
 */
export const PROBE_COMMAND = 'printf \'uname=%s\\nbash=%s\\nmsystem=%s\\npwd=%s\\n\' "$(uname -s)" "$BASH_VERSION" "${MSYSTEM-}" "$(pwd -W 2>/dev/null || pwd)"'

/** Where the resolved Git Bash came from, or why none was found. */
export type BashSource = 'config' | 'env' | 'path' | 'well-known' | 'missing' | 'unsupported'

/** Install profile derived from the resolved executable. */
export interface BashProfileSummary {
  /** Git for Windows install root. */
  root: string
  /** MSYSTEM the plugin exports for this root: UCRT64, MINGW64, or MINGW32. */
  msystem: string
  /** PATH entries placed in front of the inherited PATH, in order. */
  pathEntries: string[]
}

/** Result of the Host-side Git Bash resolution. */
export interface ResolvedBashSummary {
  available: boolean
  source: BashSource
  file: string | null
  /** User-supplied path before `bin\bash.exe` was normalized to `usr\bin\bash.exe`, when it changed. */
  requestedFile: string | null
  detail: string
  profile: BashProfileSummary | null
}

/** Effective plugin configuration. */
export interface ConfigSummary {
  bashPath: string
  hidePwsh: boolean
  defaultTimeoutMs: number
  maxTimeoutMs: number
  enableRunInBackground: boolean
  promoteOnTimeout: boolean
}

/** Bash path environment variables visible to the Host process. */
export interface EnvironmentSummary {
  DSH_GIT_BASH_PATH: string | null
  GIT_BASH: string | null
}

/** Host services whose presence changes what the published bash tool advertises. */
export interface CapabilitiesSummary {
  jobs: boolean
  sandbox: boolean
  sandboxConfine: boolean
  sandboxPolicy: boolean
  approval: boolean
  shellEnv: boolean
  systemPrompt: boolean
  subprocess: boolean
  workingDirectory: boolean
  agents: boolean
}

/** Publication state of the bash tool and pwsh mask for one agent. */
export interface AgentPublicationSummary {
  id: string
  published: boolean
  masked: boolean
  warning: string | null
}

/** Live state of the session manager mounted by this plugin instance. */
export interface RuntimeSummary {
  mounted: boolean
  error: string | null
  hidePwsh: boolean
  ready: boolean
  agents: AgentPublicationSummary[]
}

/** Snapshot served by `GET /api/dsh-tool-gitbash/diagnostics`. */
export interface DiagnosticsSnapshot {
  platform: string
  config: ConfigSummary
  environment: EnvironmentSummary
  resolved: ResolvedBashSummary
  capabilities: CapabilitiesSummary
  runtime: RuntimeSummary
}

/**
 * Body of `POST /api/dsh-tool-gitbash/probe`. Only the plain probe exists: DSH's
 * Windows ACL sandbox cannot run MSYS2/Git Bash, so no confined probe is offered.
 */
export interface ProbeRequest {
  mode: 'plain'
}

/** Outcome of one probe; `stdout`/`stderr` are raw collected text (already bounded by the host caps). */
export interface ProbeReport {
  ok: boolean
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  uname: string | null
  bashVersion: string | null
  msystem: string | null
  pwd: string | null
  error: string | null
}

export type DiagnosticsErrorCode = 'unavailable' | 'invalid' | 'failed'

/** Reply envelope shared by both diagnostic routes. */
export type DiagnosticsReply<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: DiagnosticsErrorCode; message: string } }