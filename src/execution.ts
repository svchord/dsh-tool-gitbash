/**
 * Plugin-specific execution helpers. Behavior shared with official plugins
 * (escalation, sandbox diagnostics, exit markers, spawn failures) is imported
 * from the official DSH packages instead of being copied here.
 */
import path from 'node:path'
import { ENV_OVERRIDES } from '@deepseek-ai/dsh-bash-local'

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
 */
export function shellEnvOverrides(ambient: EnvRecord | undefined = process.env, explicit: EnvRecord = {}): EnvRecord {
  const env: EnvRecord = { ...ENV_OVERRIDES, LC_MESSAGES: 'C', ...explicit }
  const all = explicit.LC_ALL ?? ambient?.LC_ALL
  if (typeof all === 'string' && all !== '') {
    env.LC_ALL = ''
    if (!(explicit.LC_CTYPE ?? ambient?.LC_CTYPE)) env.LC_CTYPE = all
  }
  return env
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