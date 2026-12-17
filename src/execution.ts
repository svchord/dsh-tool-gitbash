/**
 * Pure execution helpers: environment overrides, Electron-runner adaptation,
 * subprocess stream collection, sandbox failure/denial classification.
 */
import fs from 'node:fs'
import path from 'node:path'
import { ENV_OVERRIDES } from './constants.js'
import { SandboxEscalationError } from './errors.js'

type EnvRecord = Record<string, string | undefined>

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
  const env: EnvRecord = { ...ENV_OVERRIDES, ...explicit }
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

interface RunnerFailureRule {
  allowedExitCodes?: unknown
  informationalLines?: unknown
  fatalSignatures?: unknown
}

/**
 * Match the host confinement provider's runner-failure rules against stderr.
 * An exit code must be non-zero and, when a rule lists `allowedExitCodes`, be
 * one of them. Informational lines are ignored; fatal signatures are matched
 * case-insensitively per line.
 */
export function classifyRunnerFailure(exitCode: number | null, stderr: unknown, rules: unknown): { detail: string } | undefined {
  if (exitCode === null || exitCode === 0) return undefined
  if (!Array.isArray(rules) || rules.length === 0) return undefined
  const lines = String(stderr ?? '').split(/\r?\n/)
  for (const rawRule of rules) {
    if (rawRule === null || typeof rawRule !== 'object') continue
    const rule = rawRule as RunnerFailureRule
    if (Array.isArray(rule.allowedExitCodes) && !rule.allowedExitCodes.includes(exitCode)) continue
    const informational = (Array.isArray(rule.informationalLines) ? rule.informationalLines : [])
      .filter((line): line is string => typeof line === 'string')
      .map(line => line.toLowerCase())
    const fatal = (Array.isArray(rule.fatalSignatures) ? rule.fatalSignatures : [])
      .filter((signature): signature is string => typeof signature === 'string' && signature.trim().length > 0)
      .map(signature => signature.toLowerCase())
    for (const line of lines) {
      const lowered = line.toLowerCase()
      if (informational.includes(lowered)) continue
      if (fatal.some(signature => lowered.includes(signature))) return { detail: line }
    }
  }
  return undefined
}

/** Match the host confinement provider's denial signatures against stderr. */
export function matchesDenial(exitCode: number | null, stderr: unknown, signatures: unknown): boolean {
  if (exitCode === null || exitCode === 0) return false
  if (!Array.isArray(signatures) || signatures.length === 0) return false
  const text = String(stderr ?? '').toLowerCase()
  return signatures.some(signature => typeof signature === 'string' && signature !== '' && text.includes(signature.toLowerCase()))
}

/** MSYS / sandbox-runtime failure messages that mean the command never ran under confinement. */
export const RUNTIME_FAILURE_PATTERN = /couldn't create signal pipe|createfilemapping\b.*win32 error|fatal error.*win32 error|sandbox_unavailable/iu

const EXECUTABLE_SPAWN_CODES = new Set(['EACCES', 'ENOENT'])

function isUsableWorkdir(dir: unknown): dir is string {
  if (typeof dir !== 'string') return false
  try {
    if (!fs.statSync(dir).isDirectory()) return false
    fs.accessSync(dir, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a spawn rejection names the confinement runner program rather than
 * the user's command: code EACCES/ENOENT with a `spawn` syscall for the runner
 * program, while the working directory itself is usable. Only meaningful when
 * confinement rewrote argv[0].
 */
export function isRunnerSpawnFailure(error: unknown, runnerProgram: unknown, workdir: unknown): boolean {
  if (typeof runnerProgram !== 'string' || runnerProgram === '' || !isUsableWorkdir(workdir)) return false
  if (error === null || typeof error !== 'object') return false
  const { code, path: errorPath, syscall } = error as { code?: unknown; path?: unknown; syscall?: unknown }
  if (typeof code !== 'string' || !EXECUTABLE_SPAWN_CODES.has(code)) return false
  if (typeof syscall !== 'string') return false
  const exact = 'spawn ' + runnerProgram
  if (errorPath === undefined) return syscall === exact
  if (typeof errorPath !== 'string' || errorPath === '' || errorPath !== runnerProgram) return false
  return syscall === 'spawn' || syscall === exact
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

export const ESCALATION_TARGETS: readonly string[] = Object.freeze(['workspace-write', 'danger-full-access'])

/** Strictly-wider escalation ladder (official dsh-sandbox table). */
export const WIDER_MODES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'read-only': Object.freeze(['workspace-write', 'danger-full-access']),
  'workspace-write': Object.freeze(['danger-full-access']),
})

const ESCALATION_LOCALES: Record<string, (mode: string, justification: string) => string> = {
  en: (mode, justification) => `Allow this operation with ${mode} permissions: ${justification}`,
  zh: (mode, justification) => `允许本次操作使用 ${mode} 权限：${justification}`,
  ja: (mode, justification) => `${mode} 権限でこの操作を許可します：${justification}`,
  es: (mode, justification) => `Permitir esta operación con ${mode} permisos: ${justification}`,
  fr: (mode, justification) => `Autoriser cette opération avec les permissions ${mode} : ${justification}`,
  de: (mode, justification) => `Diesen Vorgang mit ${mode}-Berechtigungen zulassen: ${justification}`,
  ru: (mode, justification) => `Разрешить эту операцию с правами ${mode}: ${justification}`,
  pt: (mode, justification) => `Permitir esta operação com permissões ${mode}: ${justification}`,
}

export function escalationDisplayReason(mode: string, justification: string): Record<string, string> {
  return Object.fromEntries(Object.entries(ESCALATION_LOCALES).map(([locale, text]) => [locale, text(mode, justification)]))
}

export function validateEscalationArgs(sandboxPermissions: string | undefined, justification: string | undefined): void {
  if (sandboxPermissions !== undefined && justification === undefined) {
    throw new SandboxEscalationError('invalid escalation: sandbox_permissions requires a justification', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
  if (justification !== undefined && sandboxPermissions === undefined) {
    throw new SandboxEscalationError('invalid escalation: justification is only valid together with sandbox_permissions', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
  if (justification !== undefined && justification.trim().length === 0) {
    throw new SandboxEscalationError('invalid justification: expected a non-empty sentence', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
}

export function sandboxDenialMarker(mode: string): string {
  return `[sandbox: file access denied under ${mode} mode]`
}

export function escalationHintMarker(subject: string): string {
  return `[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`
}

export function sandboxPermissionsDescription(subject: string): string {
  return `The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; the retry asks the user for approval.`
}

export interface EscalationRequest {
  requestedMode: string
  effectiveMode: string
  justification: string
  subject: string
}

export interface ApprovalServiceLike {
  approver?: { request(request: Record<string, unknown>): Promise<string> } | undefined
  agent?: unknown
  toolName?: string | undefined
  callId?: string | undefined
  signal?: AbortSignal | undefined
}

/**
 * Resolve a sandbox-permission request through the approval channel before
 * execution. Mirrors `approveEscalation` from `@deepseek-ai/dsh-sandbox`.
 */
export async function approveEscalation(request: EscalationRequest, approval: ApprovalServiceLike): Promise<string> {
  const { requestedMode: mode, effectiveMode, justification, subject } = request
  if (mode === effectiveMode || (WIDER_MODES[mode] ?? []).includes(effectiveMode)) return effectiveMode
  if (!(WIDER_MODES[effectiveMode] ?? []).includes(mode)) {
    throw new SandboxEscalationError(`unsupported sandbox escalation from "${effectiveMode}" to "${mode}"`, 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
  if (approval.approver === undefined) {
    throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but no approval service is composed`, 'SANDBOX_ESCALATION_UNAVAILABLE')
  }
  if (approval.agent === undefined) {
    throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but the call has no agent to route it through`, 'SANDBOX_ESCALATION_UNAVAILABLE')
  }
  const outcome = await approval.approver.request({
    agent: approval.agent,
    toolName: approval.toolName,
    callId: approval.callId,
    reason: `escalate sandbox to ${mode}: ${justification}`,
    displayReason: escalationDisplayReason(mode, justification),
    ...approval.signal ? { signal: approval.signal } : {},
  })
  switch (outcome) {
    case 'allowed-once':
      return mode
    case 'rejected':
      throw new SandboxEscalationError(`the user rejected escalating this ${subject} to "${mode}"; it stays denied, so stop and explain instead of working around it`, 'SANDBOX_ESCALATION_REJECTED')
    case 'cancelled':
      approval.signal?.throwIfAborted()
      throw new SandboxEscalationError(`approval for escalating to "${mode}" was cancelled`, 'SANDBOX_ESCALATION_CANCELLED')
    case 'unavailable':
      throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but no approval channel is available`, 'SANDBOX_ESCALATION_UNAVAILABLE')
    default:
      throw new SandboxEscalationError(`unexpected approval outcome ${JSON.stringify(outcome)} for escalating to "${mode}"`, 'SANDBOX_ESCALATION_UNAVAILABLE')
  }
}

export interface ParsedExitStatus {
  body: string
  signal?: string
  exitCode?: number
}

/** Parse the trailing exit-status marker of rendered foreground output. */
export function parseExitStatus(text: string): ParsedExitStatus {
  const signal = /\n\[killed by signal: ([^\]\n]+)\]$/.exec(text)
  if (signal !== null) return { body: text.slice(0, signal.index), signal: signal[1]! }
  const exit = /\n\[exit code: (\d+)\]$/.exec(text)
  if (exit !== null) return { body: text.slice(0, exit.index), exitCode: Number(exit[1]) }
  return { body: text, exitCode: 0 }
}