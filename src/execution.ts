/**
 * Plugin-specific execution helpers. Behavior shared with official plugins
 * (escalation, sandbox diagnostics, exit markers, spawn failures) is imported
 * from the official DSH packages instead of being copied here.
 */
import { constants as osConstants } from 'node:os'
import path from 'node:path'
import { ENV_OVERRIDES } from '@deepseek-ai/dsh-bash-local'
import { composeGitBashPath, isDirectory, type GitBashProfile } from './git-bash.ts'

type EnvRecord = Record<string, string | undefined>

export {
  ESCALATION_TARGETS,
  WIDER_MODES,
  approveEscalation,
  classifyRunnerFailure,
  escalationHintMarker,
  isRunnerSpawnFailure,
  matchesSignature,
  sandboxDenialMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
} from '@deepseek-ai/dsh-sandbox'
export type {
  EscalationApproval,
  EscalationOutcome,
  EscalationRequest,
  RunnerFailureRule,
} from '@deepseek-ai/dsh-sandbox'
export { parseExitStatus } from '@deepseek-ai/dsh-shell'
export type { ParsedExitStatus } from '@deepseek-ai/dsh-shell'
export { subprocessSpawnFailure } from '@deepseek-ai/dsh-subprocess'

/**
 * Explicit environment entries handed to `ctx.subprocess.spawn`.
 *
 * The host subprocess service merges these onto its own scrubbed parent base,
 * so only the terminal overrides and the DSH_* facts are returned here — never
 * the whole process environment.
 *
 * `LC_MESSAGES=C` keeps libc error messages in English so host-supplied
 * `denialSignatures` still match. POSIX resolves `LC_ALL` before `LC_MESSAGES`,
 * so a non-empty ambient/effective `LC_ALL` is neutralized with an empty value
 * and its encoding intent is carried forward as `LC_CTYPE` (unless the caller
 * or DSH already stated one).
 *
 * `PWD` / `OLDPWD` are tombstoned (an explicit `undefined` removes the ambient
 * entry in the host subprocess service): a Windows-style `PWD` inherited from
 * the parent survives into Git Bash and makes `pwd` / `cd -` print or use
 * `C:\...` paths instead of the POSIX working directory.
 */
export function shellEnvOverrides(ambient: EnvRecord | undefined = process.env, explicit: EnvRecord = {}): EnvRecord {
  const env: EnvRecord = { ...ENV_OVERRIDES, LC_MESSAGES: 'C', PWD: undefined, OLDPWD: undefined, ...explicit }
  const all = explicit.LC_ALL ?? ambient?.LC_ALL
  if (typeof all === 'string' && all !== '') {
    env.LC_ALL = ''
    if (!(explicit.LC_CTYPE ?? ambient?.LC_CTYPE)) env.LC_CTYPE = all
  }
  return env
}

/**
 * Environment overrides for a resolved Git for Windows profile: `MSYSTEM` for
 * the selected runtime and a PATH owned by that installation (its runtime
 * directories first, foreign Git/MSYS/Cygwin entries removed). Returns an
 * empty object when the profile is unknown (for example a shim on PATH).
 */
export function gitBashProfileEnv(
  profile: GitBashProfile | undefined,
  ambientPath: string | undefined = process.env.PATH ?? process.env.Path,
  isDir: (dir: string) => boolean = isDirectory,
): EnvRecord {
  if (profile === undefined) return {}
  return { MSYSTEM: profile.msystem, PATH: composeGitBashPath(profile, ambientPath, isDir) }
}

const SIGNAL_NAMES: ReadonlyMap<number, NodeJS.Signals> = (() => {
  const names = new Map<number, NodeJS.Signals>()
  for (const [name, number] of Object.entries(osConstants.signals)) {
    if (typeof number !== 'number' || number <= 0 || number > 64 || names.has(number)) continue
    names.set(number, name as NodeJS.Signals)
  }
  return names
})()

/**
 * Normalize a process outcome for Windows.
 *
 * Git Bash (MSYS) encodes death by signal as `signalNumber << 8` in the
 * Windows exit code (`kill -TERM $$` → 3840 = 15 << 8) while Node reports
 * `signal: null` on Windows. A normal `exit N` is masked to 0..255, so a
 * positive multiple of 256 naming a known signal is that encoding. Without
 * this the result renders `[exit code: 3840]` and a killed job looks
 * completed.
 */
export function normalizeExitOutcome(
  exitCode: number | null,
  signal: NodeJS.Signals | string | null,
  platform: NodeJS.Platform | string = process.platform,
): { exitCode: number | null; signal: NodeJS.Signals | string | null } {
  if (platform !== 'win32' || signal !== null) return { exitCode, signal }
  if (exitCode === null || exitCode <= 0xFF || exitCode % 0x100 !== 0) return { exitCode, signal }
  const name = SIGNAL_NAMES.get(exitCode >>> 8)
  return name === undefined ? { exitCode, signal } : { exitCode: null, signal: name }
}

const ELECTRON_NODE_MODE = 'ELECTRON_RUN_AS_NODE'

export interface ProcessObjectLike {
  versions?: { electron?: string | undefined } | undefined
  platform?: string | undefined
  execPath?: string | undefined
}

/**
 * A confined Windows sandbox may run the desktop executable itself as the
 * runner; give it Node mode. On Windows environment names compare
 * case-insensitively, so never leave two spellings behind. Returns new objects
 * and never mutates its inputs.
 */
export function adaptElectronRunner(
  argv: readonly string[],
  env: EnvRecord,
  options: { processObject?: ProcessObjectLike } = {},
): { argv: string[]; env: EnvRecord } {
  const processObject = options.processObject ?? process
  const nextArgv = [...argv]
  if (processObject?.versions?.electron === undefined || typeof nextArgv[0] !== 'string' || nextArgv[0] === '') {
    return { argv: nextArgv, env }
  }
  const platform = processObject.platform
  const normalize = (file: string): string => {
    try {
      const resolved = path.resolve(file)
      return platform === 'win32' ? resolved.toLowerCase() : resolved
    } catch {
      return file
    }
  }
  if (normalize(nextArgv[0]) !== normalize(processObject.execPath ?? '')) return { argv: nextArgv, env }
  const keyOf = (key: string): string => platform === 'win32' ? key.toUpperCase() : key
  const existing = Object.entries(env).filter(([key]) => keyOf(key) === ELECTRON_NODE_MODE)
  if (existing.length === 1 && existing[0]![1] === '1') return { argv: nextArgv, env }
  const cleaned = Object.fromEntries(Object.entries(env).filter(([key]) => keyOf(key) !== ELECTRON_NODE_MODE))
  return { argv: nextArgv, env: { ...cleaned, [ELECTRON_NODE_MODE]: '1' } }
}

export interface StreamReaderLike {
  readFrom?(offset: number): {
    text?: unknown
    nextOffset?: number
    lossy?: unknown
    spillPath?: unknown
  } | undefined
}

export interface CollectedOutput {
  text: string
  truncated: boolean
  spillPath?: string
}

/** Read one collected stream after settlement, preserving truncation facts. */
export function collectStream(reader: StreamReaderLike | null | undefined): CollectedOutput {
  let read: { text?: unknown; nextOffset?: number; lossy?: unknown; spillPath?: unknown } = { text: '', nextOffset: 0, lossy: false }
  try {
    if (typeof reader?.readFrom === 'function') read = reader.readFrom(0) ?? read
  } catch {
    read = { text: '', nextOffset: 0, lossy: false }
  }
  const text = typeof read.text === 'string' ? read.text : ''
  return {
    text,
    truncated: read.lossy === true,
    ...(typeof read.spillPath === 'string' ? { spillPath: read.spillPath } : {}),
  }
}

interface AuthorityLike {
  mode?: unknown
  workspaceRoot?: unknown
  additionalWritableRoots?: unknown
}

/** Compare every host-owned authority field before admitting a prepared action. */
export function sameAuthority(left: unknown, right: unknown): boolean {
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  const a = left as AuthorityLike
  const b = right as AuthorityLike
  return a.mode === b.mode && a.workspaceRoot === b.workspaceRoot
    && JSON.stringify(a.additionalWritableRoots ?? []) === JSON.stringify(b.additionalWritableRoots ?? [])
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}