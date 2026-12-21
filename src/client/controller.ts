/**
 * Settings page controller for the Git Bash bundle card. It owns the staged
 * configuration drafts (saved to the plugin's volatile namespace through the
 * shared `configForms` form), the Host diagnostics snapshot, and the two
 * probes. React reads snapshots through `useSyncExternalStore`.
 */
import {
  DIAGNOSTICS_ROUTE,
  PROBE_ROUTE,
  SETTINGS_KEY,
  type DiagnosticsReply,
  type DiagnosticsSnapshot,
  type ProbeReport,
  type ProbeRequest,
} from '../diagnostics-types.ts'
import type { ConfigSnapshot, SettingsClientContext, SettingsPathOp } from './context.ts'
import type { MessageKey } from './locales.ts'

/** Settings namespace exposed by the Host plugin (the profile entry id). */
export const SETTINGS_NAMESPACE = SETTINGS_KEY

/** Largest timeout the plugin schema accepts (`MAX_TIMER_DELAY_MS`). */
export const MAX_TIMEOUT_LIMIT = 2_147_483_647

/** Committed configuration values resolved from the settings namespace. */
export interface ConfigValues {
  bashPath: string
  hidePwsh: boolean
  defaultTimeoutMs: number
  maxTimeoutMs: number
  enableRunInBackground: boolean
  promoteOnTimeout: boolean
}

/** Draft texts staged by the configuration form before a save. */
export interface ConfigDraft {
  bashPath: string
  hidePwsh: boolean
  defaultTimeoutMs: string
  maxTimeoutMs: string
  enableRunInBackground: boolean
  promoteOnTimeout: boolean
}

/** Inline feedback rendered inside the configuration section. */
export interface Feedback {
  tone: 'success' | 'error'
  key: MessageKey
  /** Multi-line diagnostic log for failed saves; shown with a copy button. */
  detail?: string
}

/** State of the probe section. */
export interface ProbeState {
  busy: boolean
  report: ProbeReport | null
  /** Transport or envelope failure; a Host report carries its own `error` field instead. */
  error: { key: MessageKey; detail?: string } | null
}

/** Immutable snapshot rendered by the settings card. */
export interface DiagnosticsCardState {
  configPhase: 'loading' | 'ready' | 'unavailable'
  writable: boolean
  saved: ConfigValues
  draft: ConfigDraft
  configBusy: 'saving' | null
  configFeedback: Feedback | null
  refreshBusy: boolean
  diagnosticsPhase: 'loading' | 'ready' | 'error'
  snapshot: DiagnosticsSnapshot | null
  diagnosticsError: string | null
  probe: ProbeState
}

/** Plugin schema defaults, used when the namespace carries no value yet. */
export const DEFAULT_CONFIG: ConfigValues = Object.freeze({
  bashPath: '',
  hidePwsh: true,
  defaultTimeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  enableRunInBackground: true,
  promoteOnTimeout: true,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeConfig(snapshot: ConfigSnapshot): ConfigValues {
  const value = isRecord(snapshot.value) ? snapshot.value : {}
  return {
    bashPath: typeof value.bashPath === 'string' ? value.bashPath : DEFAULT_CONFIG.bashPath,
    hidePwsh: value.hidePwsh !== false,
    defaultTimeoutMs: typeof value.defaultTimeoutMs === 'number' ? value.defaultTimeoutMs : DEFAULT_CONFIG.defaultTimeoutMs,
    maxTimeoutMs: typeof value.maxTimeoutMs === 'number' ? value.maxTimeoutMs : DEFAULT_CONFIG.maxTimeoutMs,
    enableRunInBackground: value.enableRunInBackground !== false,
    promoteOnTimeout: value.promoteOnTimeout !== false,
  }
}

function draftOf(values: ConfigValues): ConfigDraft {
  return {
    bashPath: values.bashPath,
    hidePwsh: values.hidePwsh,
    defaultTimeoutMs: String(values.defaultTimeoutMs),
    maxTimeoutMs: String(values.maxTimeoutMs),
    enableRunInBackground: values.enableRunInBackground,
    promoteOnTimeout: values.promoteOnTimeout,
  }
}

/**
 * Whether the form holds edits a save would write.
 * @param state - current controller snapshot.
 * @returns true when saving would change the configuration.
 */
export function isConfigDirty(state: DiagnosticsCardState): boolean {
  const { draft, saved } = state
  return draft.bashPath.trim() !== saved.bashPath
    || draft.hidePwsh !== saved.hidePwsh
    || draft.defaultTimeoutMs.trim() !== String(saved.defaultTimeoutMs)
    || draft.maxTimeoutMs.trim() !== String(saved.maxTimeoutMs)
    || draft.enableRunInBackground !== saved.enableRunInBackground
    || draft.promoteOnTimeout !== saved.promoteOnTimeout
}

/** Writes planned for one save and the effective values they produce. */
export interface SavePlan {
  ops: SettingsPathOp[]
  values: ConfigValues
  /** Textual value the draft should settle on after the save. */
  draft: ConfigDraft
}

type ParsedTimeout = { kind: 'unset' } | { kind: 'set'; value: number }

function parseTimeout(text: string): ParsedTimeout | null {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'unset' }
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMEOUT_LIMIT) return null
  return { kind: 'set', value }
}

/**
 * Validate the staged drafts and build the settings writes for a save.
 * @param saved - committed configuration the draft was staged against.
 * @param draft - staged draft texts.
 * @returns the planned writes plus the resulting values, or the feedback to show.
 */
export function planSave(saved: ConfigValues, draft: ConfigDraft): SavePlan | { error: Feedback } {
  const ops: SettingsPathOp[] = []
  const values: ConfigValues = { ...saved }

  const bashPath = draft.bashPath.trim()
  if (bashPath !== saved.bashPath) {
    if (bashPath === '') {
      ops.push({ op: 'unset', path: ['bashPath'] })
      values.bashPath = DEFAULT_CONFIG.bashPath
    } else if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(bashPath)) {
      ops.push({ op: 'set', path: ['bashPath'], value: bashPath })
      values.bashPath = bashPath
    } else {
      return { error: { tone: 'error', key: 'invalidBashPath' } }
    }
  }

  if (draft.hidePwsh !== saved.hidePwsh) {
    ops.push({ op: 'set', path: ['hidePwsh'], value: draft.hidePwsh })
    values.hidePwsh = draft.hidePwsh
  }
  if (draft.enableRunInBackground !== saved.enableRunInBackground) {
    ops.push({ op: 'set', path: ['enableRunInBackground'], value: draft.enableRunInBackground })
    values.enableRunInBackground = draft.enableRunInBackground
  }
  if (draft.promoteOnTimeout !== saved.promoteOnTimeout) {
    ops.push({ op: 'set', path: ['promoteOnTimeout'], value: draft.promoteOnTimeout })
    values.promoteOnTimeout = draft.promoteOnTimeout
  }

  const defaultParsed = parseTimeout(draft.defaultTimeoutMs)
  if (defaultParsed === null) return { error: { tone: 'error', key: 'invalidTimeout' } }
  const maxParsed = parseTimeout(draft.maxTimeoutMs)
  if (maxParsed === null) return { error: { tone: 'error', key: 'invalidTimeout' } }

  const effectiveDefault = defaultParsed.kind === 'set' ? defaultParsed.value : DEFAULT_CONFIG.defaultTimeoutMs
  const effectiveMax = maxParsed.kind === 'set' ? maxParsed.value : DEFAULT_CONFIG.maxTimeoutMs
  if (effectiveMax < effectiveDefault) return { error: { tone: 'error', key: 'maxBelowDefault' } }

  if (defaultParsed.kind === 'unset') {
    if (saved.defaultTimeoutMs !== DEFAULT_CONFIG.defaultTimeoutMs) {
      ops.push({ op: 'unset', path: ['defaultTimeoutMs'] })
    }
    values.defaultTimeoutMs = DEFAULT_CONFIG.defaultTimeoutMs
  } else if (defaultParsed.value !== saved.defaultTimeoutMs) {
    ops.push({ op: 'set', path: ['defaultTimeoutMs'], value: defaultParsed.value })
    values.defaultTimeoutMs = defaultParsed.value
  }

  if (maxParsed.kind === 'unset') {
    if (saved.maxTimeoutMs !== DEFAULT_CONFIG.maxTimeoutMs) {
      ops.push({ op: 'unset', path: ['maxTimeoutMs'] })
    }
    values.maxTimeoutMs = DEFAULT_CONFIG.maxTimeoutMs
  } else if (maxParsed.value !== saved.maxTimeoutMs) {
    ops.push({ op: 'set', path: ['maxTimeoutMs'], value: maxParsed.value })
    values.maxTimeoutMs = maxParsed.value
  }

  return { ops, values, draft: draftOf(values) }
}

function decodeReply<T>(response: Response): Promise<DiagnosticsReply<T>> {
  return (async () => {
    if (!response.ok) {
      return { ok: false, error: { code: 'unavailable', message: `Host route answered ${String(response.status)}.` } } as const
    }
    const body: unknown = await response.json().catch(() => undefined)
    if (!isRecord(body) || typeof body.ok !== 'boolean') {
      return { ok: false, error: { code: 'unavailable', message: 'Invalid reply from the Host plugin route.' } } as const
    }
    if (body.ok) {
      if (!isRecord(body.value)) {
        return { ok: false, error: { code: 'unavailable', message: 'Invalid reply from the Host plugin route.' } } as const
      }
      return { ok: true, value: body.value as unknown as T } as const
    }
    const error = isRecord(body.error) ? body.error : {}
    const code = error.code === 'invalid' || error.code === 'failed' || error.code === 'unavailable'
      ? error.code
      : 'unavailable'
    const message = typeof error.message === 'string' ? error.message : 'Host route failed.'
    return { ok: false, error: { code, message } } as const
  })()
}

/** Ask the Host for the current diagnostics snapshot. */
export async function fetchDiagnostics(signal: AbortSignal): Promise<DiagnosticsReply<DiagnosticsSnapshot>> {
  let response: Response
  try {
    response = await fetch(`.${DIAGNOSTICS_ROUTE}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw error
    return { ok: false, error: { code: 'unavailable', message: 'Could not reach the Host plugin route.' } }
  }
  return decodeReply<DiagnosticsSnapshot>(response)
}

/** Ask the Host to run the plain probe. */
export async function postProbe(
  request: ProbeRequest,
  signal: AbortSignal,
): Promise<DiagnosticsReply<ProbeReport>> {
  let response: Response
  try {
    response = await fetch(`.${PROBE_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw error
    return { ok: false, error: { code: 'unavailable', message: 'Could not reach the Host plugin route.' } }
  }
  return decodeReply<ProbeReport>(response)
}

/** Reactive controller for the Git Bash bundle settings card. */
export class DiagnosticsController {
  private readonly scopeForm: ReturnType<SettingsClientContext['configForms']['get']>
  private readonly listeners = new Set<() => void>()
  private readonly disposers: Array<() => void> = []
  private state: DiagnosticsCardState = {
    configPhase: 'loading',
    writable: false,
    saved: { ...DEFAULT_CONFIG },
    draft: draftOf(DEFAULT_CONFIG),
    configBusy: null,
    configFeedback: null,
    refreshBusy: false,
    diagnosticsPhase: 'loading',
    snapshot: null,
    diagnosticsError: null,
    probe: { busy: false, report: null, error: null },
  }
  private disposed = false
  private refreshAbort: AbortController | null = null
  private probeAbort: AbortController | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param ctx - browser plugin context carrying the shared configuration forms.
   */
  constructor(ctx: SettingsClientContext) {
    this.scopeForm = ctx.configForms.get(SETTINGS_NAMESPACE)
    this.disposers.push(this.scopeForm.subscribe(() => { this.syncFromScope() }))
    this.syncFromScope()
    void this.refresh()
  }

  /** @returns the current immutable snapshot. */
  getSnapshot = (): DiagnosticsCardState => this.state

  /**
   * Observe snapshot replacements.
   * @param listener - invoked after each snapshot change.
   * @returns the disposer removing the listener.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Re-read settings and diagnostics after a failed load. */
  retry = (): void => {
    this.syncFromScope()
    void this.refresh()
  }

  /** Fetch a fresh diagnostics snapshot from the Host. */
  refresh = async (): Promise<void> => {
    if (this.disposed) return
    this.refreshAbort?.abort()
    const controller = new AbortController()
    this.refreshAbort = controller
    this.setState({ refreshBusy: true })
    try {
      const reply = await fetchDiagnostics(controller.signal)
      if (this.disposed || controller.signal.aborted) return
      if (reply.ok) {
        this.setState({ diagnosticsPhase: 'ready', snapshot: reply.value, diagnosticsError: null })
      } else if (this.state.snapshot === null) {
        this.setState({ diagnosticsPhase: 'error', diagnosticsError: reply.error.message })
      } else {
        this.setState({ diagnosticsError: reply.error.message })
      }
    } catch {
      if (this.disposed || controller.signal.aborted) return
      if (this.state.snapshot === null) {
        this.setState({ diagnosticsPhase: 'error', diagnosticsError: 'Could not reach the Host plugin route.' })
      } else {
        this.setState({ diagnosticsError: 'Could not reach the Host plugin route.' })
      }
    } finally {
      if (this.refreshAbort === controller) this.refreshAbort = null
      if (!this.disposed && this.state.refreshBusy) this.setState({ refreshBusy: false })
    }
  }

  /** Stage a Git Bash executable path; an empty draft clears the override. */
  setBashPath = (bashPath: string): void => {
    this.patchDraft({ bashPath, configFeedback: null })
  }

  /** Stage whether official pwsh tools are hidden while bash is available. */
  setHidePwsh = (hidePwsh: boolean): void => {
    this.patchDraft({ hidePwsh, configFeedback: null })
  }

  /** Stage the default timeout draft text. */
  setDefaultTimeoutMs = (defaultTimeoutMs: string): void => {
    this.patchDraft({ defaultTimeoutMs, configFeedback: null })
  }

  /** Stage the maximum timeout draft text. */
  setMaxTimeoutMs = (maxTimeoutMs: string): void => {
    this.patchDraft({ maxTimeoutMs, configFeedback: null })
  }

  /** Stage whether `run_in_background` is offered. */
  setEnableRunInBackground = (enableRunInBackground: boolean): void => {
    this.patchDraft({ enableRunInBackground, configFeedback: null })
  }

  /** Stage whether timed-out foreground calls become background jobs. */
  setPromoteOnTimeout = (promoteOnTimeout: boolean): void => {
    this.patchDraft({ promoteOnTimeout, configFeedback: null })
  }

  /** Drop staged configuration edits and configuration feedback. */
  discard = (): void => {
    this.setState({ draft: draftOf(this.state.saved), configFeedback: null })
  }

  /** Persist the staged configuration changes to the Host settings document. */
  save = async (): Promise<void> => {
    if (this.state.configBusy !== null || this.disposed) return
    if (!this.state.writable) {
      this.setState({ configFeedback: { tone: 'error', key: 'readOnly' } })
      return
    }
    if (!isConfigDirty(this.state)) return
    const plan = planSave(this.state.saved, this.state.draft)
    if ('error' in plan) {
      this.setState({ configFeedback: plan.error })
      return
    }
    if (plan.ops.length === 0) {
      // The draft only spelled an empty/default value differently; settle it without a write.
      this.setState({ draft: plan.draft, configFeedback: null })
      return
    }
    this.setState({ configBusy: 'saving', configFeedback: null })
    try {
      const accepted = await this.scopeForm.mutate(plan.ops)
      if (this.disposed) return
      if (!accepted) {
        this.syncFromScope()
        this.setState({ configFeedback: { tone: 'error', key: 'saveFailed' } })
        return
      }
      this.setState({
        saved: plan.values,
        draft: plan.draft,
        configFeedback: { tone: 'success', key: 'saved' },
      })
      // The Host restarts the plugin fiber after committing volatile fields, so the
      // rebuilt tool and masks appear in the next snapshot; refresh after that settles.
      this.scheduleRefresh(400)
    } catch {
      if (this.disposed) return
      this.syncFromScope()
      this.setState({ configFeedback: { tone: 'error', key: 'saveFailed' } })
    } finally {
      if (!this.disposed) this.setState({ configBusy: null })
    }
  }

  /** Run the plain probe on the Host. */
  runProbe = async (): Promise<void> => {
    if (this.state.probe.busy || this.disposed) return
    const controller = new AbortController()
    this.probeAbort = controller
    this.setState({ probe: { busy: true, report: this.state.probe.report, error: null } })
    try {
      const reply = await postProbe({ mode: 'plain' }, controller.signal)
      if (this.disposed || controller.signal.aborted) return
      if (reply.ok) {
        this.setState({ probe: { busy: false, report: reply.value, error: null } })
      } else {
        this.setState({ probe: { busy: false, report: null, error: { key: 'probeRouteFailed', detail: reply.error.message } } })
      }
    } catch {
      if (!controller.signal.aborted && !this.disposed) {
        this.setState({ probe: { busy: false, report: null, error: { key: 'probeRouteFailed' } } })
      }
    } finally {
      if (this.probeAbort === controller) this.probeAbort = null
      if (!this.disposed && this.state.probe.busy) {
        this.setState({ probe: { ...this.state.probe, busy: false } })
      }
    }
  }

  /** Release subscriptions, timers, and abort in-flight requests. */
  dispose(): void {
    this.disposed = true
    this.refreshAbort?.abort()
    this.probeAbort?.abort()
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
    for (const dispose of this.disposers.splice(0)) dispose()
    this.listeners.clear()
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      void this.refresh()
    }, delayMs)
  }

  private patchDraft(patch: Partial<ConfigDraft> & { configFeedback?: Feedback | null }): void {
    const { configFeedback, ...draftPatch } = patch
    this.setState({
      draft: { ...this.state.draft, ...draftPatch },
      configFeedback: configFeedback === undefined ? this.state.configFeedback : configFeedback,
    })
  }

  private setState(patch: Partial<DiagnosticsCardState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    for (const listener of Array.from(this.listeners)) {
      if (this.disposed) break
      listener()
    }
  }

  private syncFromScope(): void {
    if (this.disposed) return
    const snapshot = this.scopeForm.getSnapshot()
    if (snapshot.status !== 'ready') {
      this.setState({ configPhase: snapshot.status, writable: snapshot.writable })
      return
    }
    const saved = decodeConfig(snapshot)
    const clean = !isConfigDirty(this.state)
    this.setState({
      configPhase: 'ready',
      writable: snapshot.writable,
      saved,
      ...(clean ? { draft: draftOf(saved) } : {}),
    })
  }
}