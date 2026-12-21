/**
 * Bundle settings card for the Git Bash plugin, rendered on the plugin bundle
 * page (`plugins.bundle.config`, `view: 'page'`). Three sections: a compact
 * status summary (resolved Git Bash with its source and MSYSTEM, plus the
 * per-agent runtime state; the full diagnostics JSON is one copy away), the
 * live plugin configuration form (frequent switches first, path and timeouts
 * folded under "Path & timeouts"), and the plain probe. DSH's Windows ACL
 * sandbox cannot run MSYS2/Git Bash, so no confined probe is offered. Host
 * capabilities stay in the diagnostics JSON; the card only surfaces a
 * plain-language hint when a missing capability disables a control.
 */
import { useId, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  IconCheckCircleFillRegular,
  IconCordisPluginOutlineRegular,
  IconLoadingOutlineRegular,
  IconRefreshOutlineRegular,
  IconWarningTriangleOutlineRegular,
  Input,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-locale/client'
import type {
  BashSource,
  DiagnosticsSnapshot,
  ProbeReport,
} from '../diagnostics-types.ts'
import {
  DEFAULT_CONFIG,
  isConfigDirty,
  type DiagnosticsController,
  type DiagnosticsCardState,
  type Feedback,
} from './controller.ts'
import type { MessageKey } from './locales.ts'

/** Props the plugin page passes to the registered settings card. */
export interface DiagnosticsCardProps {
  /** Locale reader bound to the `gitBash` dictionary namespace. */
  t: Translate
  /** Injected controller shared by every render of the card. */
  controller: DiagnosticsController
  /** Slot view; `plugins.bundle.config` renders only `page`. */
  view?: string
}

const SOURCE_KEYS: Record<BashSource, MessageKey> = {
  config: 'sourceConfig',
  env: 'sourceEnv',
  path: 'sourcePath',
  'well-known': 'sourceWellKnown',
  missing: 'sourceMissing',
  unsupported: 'sourceUnsupported',
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText !== undefined) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the selection-based copy path used when clipboard permission is unavailable.
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    textarea.remove()
    return copied
  } catch {
    return false
  }
}

function CopyButton({ text, t, labelKey = 'copyDiagnostic' }: { text: string; t: Translate; labelKey?: MessageKey }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const label = state === 'copied' ? t('copied') : state === 'failed' ? t('copyFailed') : t(labelKey)
  return (
    <button
      type="button"
      className="gbd-copy-button"
      onClick={() => { void copyText(text).then(ok => { setState(ok ? 'copied' : 'failed') }) }}
    >
      {label}
    </button>
  )
}

function FeedbackNote({ feedback, t }: { feedback: Feedback | null; t: Translate }) {
  if (feedback === null) return null
  const detail = feedback.tone === 'error' ? feedback.detail?.trim() ?? '' : ''
  return (
    <div
      className="gbd-feedback"
      data-tone={feedback.tone}
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      aria-live={feedback.tone === 'error' ? 'assertive' : 'polite'}
    >
      <span className="gbd-feedback-icon" aria-hidden="true">
        {feedback.tone === 'success'
          ? <IconCheckCircleFillRegular size={16} />
          : <IconWarningTriangleOutlineRegular size={16} />}
      </span>
      <div className="gbd-feedback-body">
        <span className="gbd-feedback-text">{t(feedback.key)}</span>
        {detail !== '' ? (
          <div className="gbd-diagnostic">
            <div className="gbd-diagnostic-header">
              <span className="gbd-diagnostic-title">{t('diagnostic')}</span>
              <CopyButton text={detail} t={t} />
            </div>
            <pre className="gbd-diagnostic-log" tabIndex={0}>{detail}</pre>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="gbd-fact-label">{label}</dt>
      <dd className="gbd-fact-value">{children}</dd>
    </>
  )
}

function DiagnosticsBody({ snapshot, t }: { snapshot: DiagnosticsSnapshot; t: Translate }) {
  const { resolved, runtime } = snapshot
  const profile = resolved.profile
  const total = runtime.agents.length
  const active = runtime.agents.filter(agent => agent.published).length
  const masked = runtime.agents.filter(agent => agent.masked).length
  const issues = runtime.agents.filter(agent => !agent.published || agent.warning !== null)
  const showRuntime = !runtime.mounted || !runtime.ready || resolved.available
  return (
    <dl className="gbd-facts">
      {resolved.available
        ? (
          <>
            <Fact label={t('factPath')}>
              {resolved.file !== null ? <span className="gbd-path gbd-mono">{resolved.file}</span> : null}
              {resolved.requestedFile !== null
                ? <span className="gbd-hint">{t('normalizedFrom', { path: resolved.requestedFile })}</span>
                : null}
            </Fact>
            <Fact label={t('factSource')}>{t(SOURCE_KEYS[resolved.source])}</Fact>
            <Fact label={t('msystemLabel')}>
              {profile !== null
                ? <span className="gbd-mono">{profile.msystem}</span>
                : <span className="gbd-hint">{t('msystemNone')}</span>}
            </Fact>
            {profile !== null
              ? <Fact label={t('factRoot')}><span className="gbd-mono">{profile.root}</span></Fact>
              : null}
          </>
        )
        : (
          <>
            <Fact label={t('factSource')}>{t(SOURCE_KEYS[resolved.source])}</Fact>
            <Fact label={t('factReason')}>{resolved.detail}</Fact>
          </>
        )}
      {showRuntime
        ? (
          <Fact label={t('factRuntime')}>
            {!runtime.mounted
              ? (
                <span className="gbd-hint gbd-text-danger" role="alert">
                  {t('runtimeFailed')}{runtime.error !== null ? `: ${runtime.error}` : ''}
                </span>
              )
              : !runtime.ready
                ? <span className="gbd-hint gbd-text-warn" role="note">{t('runtimeNotReadyHint')}</span>
                : total === 0
                  ? <span className="gbd-hint">{t('runtimeNoAgents')}</span>
                  : (
                    <>
                      <span className={issues.length > 0 ? 'gbd-text-warn' : undefined}>
                        {t(active === total ? 'runtimeScopeAll' : 'runtimeScopePartial', { count: total, active, total })}
                        {masked > 0 ? ` · ${t('runtimeMasked')}` : ''}
                      </span>
                      {issues.length > 0
                        ? (
                          <ul className="gbd-problem-list">
                            {issues.map((agent, index) => (
                              <li key={`${agent.id}-${String(index)}`} className="gbd-problem">
                                <span className="gbd-mono gbd-problem-id">{agent.id}</span>
                                {!agent.published ? <Tag tone="warning">{t('agentUnpublished')}</Tag> : null}
                                {agent.warning !== null
                                  ? <span className="gbd-hint gbd-hint-warn">{agent.warning}</span>
                                  : null}
                              </li>
                            ))}
                          </ul>
                        )
                        : null}
                    </>
                  )}
          </Fact>
        )
        : null}
    </dl>
  )
}

function ProbeResult({ report, t }: { report: ProbeReport; t: Translate }) {
  const statusTags: string[] = []
  if (report.exitCode !== null) statusTags.push(t('probeExitCode', { code: report.exitCode }))
  if (report.signal !== null) statusTags.push(t('probeSignal', { signal: report.signal }))
  if (report.timedOut) statusTags.push(t('probeTimedOut', { ms: report.durationMs }))
  const factRows: Array<{ label: MessageKey; value: string | null; mono?: boolean }> = [
    { label: 'probeUname', value: report.uname, mono: true },
    { label: 'probeBashVersion', value: report.bashVersion, mono: true },
    { label: 'probeMsystem', value: report.msystem, mono: true },
    { label: 'probePwd', value: report.pwd, mono: true },
  ]
  return (
    <div className="gbd-report" data-ok={report.ok ? 'true' : 'false'}>
      <div className="gbd-report-head" data-ok={report.ok ? 'true' : 'false'}>
        <span aria-hidden="true">
          {report.ok
            ? <IconCheckCircleFillRegular size={15} />
            : <IconWarningTriangleOutlineRegular size={15} />}
        </span>
        <span>{report.ok ? t('probeOk', { ms: report.durationMs }) : t('probeFailed', { ms: report.durationMs })}</span>
        {statusTags.map(tag => <Tag key={tag} tone={report.ok ? 'neutral' : 'danger'}>{tag}</Tag>)}
        <span className="gbd-spacer" />
        <CopyButton text={JSON.stringify(report, null, 2)} t={t} />
      </div>
      <dl className="gbd-report-facts">
        {factRows.map(({ label, value, mono }) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{t(label)}</dt>
            <dd className={mono ? 'gbd-mono' : undefined}>{value ?? '—'}</dd>
          </div>
        ))}
      </dl>
      {report.error !== null
        ? (
          <div className="gbd-feedback" data-tone="error" role="alert">
            <span className="gbd-feedback-icon" aria-hidden="true"><IconWarningTriangleOutlineRegular size={16} /></span>
            <div className="gbd-feedback-body">
              <span className="gbd-feedback-text">{t('probeError')}: {report.error}</span>
            </div>
          </div>
        )
        : null}
      {report.stdout.trim() !== ''
        ? (
          <div className="gbd-report-output">
            <div className="gbd-diagnostic-header">
              <span className="gbd-report-output-title">{t('probeStdout')}</span>
              <CopyButton text={report.stdout} t={t} />
            </div>
            <pre className="gbd-diagnostic-log" tabIndex={0}>{report.stdout}</pre>
          </div>
        )
        : null}
      {report.stderr.trim() !== ''
        ? (
          <div className="gbd-report-output">
            <div className="gbd-diagnostic-header">
              <span className="gbd-report-output-title">{t('probeStderr')}</span>
              <CopyButton text={report.stderr} t={t} />
            </div>
            <pre className="gbd-diagnostic-log" tabIndex={0}>{report.stderr}</pre>
          </div>
        )
        : null}
    </div>
  )
}

function ConfigSection({
  state,
  controller,
  t,
}: {
  state: DiagnosticsCardState
  controller: DiagnosticsController
  t: Translate
}) {
  const ids = {
    bashPath: useId(),
    bashPathHint: useId(),
    defaultTimeoutMs: useId(),
    maxTimeoutMs: useId(),
    timeoutHint: useId(),
  }
  const { draft, configFeedback } = state
  const editable = state.writable && state.configBusy === null && state.configPhase === 'ready'
  const dirty = isConfigDirty(state)
  const feedbackKey = configFeedback?.tone === 'error' ? configFeedback.key : null
  const bashPathInvalid = feedbackKey === 'invalidBashPath'
  const timeoutInvalid = feedbackKey === 'invalidTimeout' || feedbackKey === 'maxBelowDefault'
  const jobsMissing = state.snapshot !== null && !state.snapshot.capabilities.jobs

  if (state.configPhase === 'unavailable') {
    return (
      <form className="gbd-form" onSubmit={(event) => { event.preventDefault() }}>
        <div className="gbd-feedback" data-tone="error" role="status">
          <span className="gbd-feedback-icon" aria-hidden="true"><IconWarningTriangleOutlineRegular size={16} /></span>
          <div className="gbd-feedback-body">
            <span className="gbd-feedback-text">{t('configUnavailable')}</span>
          </div>
        </div>
      </form>
    )
  }

  return (
    <form
      className="gbd-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (dirty && editable) void controller.save()
      }}
    >
      <div className="gbd-toggle-row">
        <div className="gbd-toggle-text">
          <span className="gbd-label">{t('hidePwsh')}</span>
          <p className="gbd-hint">{t('hidePwshHint')}</p>
        </div>
        <Switch
          checked={draft.hidePwsh}
          disabled={!editable}
          label={t('hidePwsh')}
          onChange={(next) => { controller.setHidePwsh(next) }}
        />
      </div>

      <div className="gbd-toggle-row">
        <div className="gbd-toggle-text">
          <span className="gbd-label">{t('enableRunInBackground')}</span>
          <p className="gbd-hint">{t('enableRunInBackgroundHint')}</p>
          {jobsMissing ? <p className="gbd-hint gbd-hint-warn" role="note">{t('jobsUnavailableHint')}</p> : null}
        </div>
        <Switch
          checked={draft.enableRunInBackground}
          disabled={!editable}
          label={t('enableRunInBackground')}
          onChange={(next) => { controller.setEnableRunInBackground(next) }}
        />
      </div>

      <div className="gbd-toggle-row">
        <div className="gbd-toggle-text">
          <span className="gbd-label">{t('promoteOnTimeout')}</span>
          <p className="gbd-hint">{t('promoteOnTimeoutHint')}</p>
        </div>
        <Switch
          checked={draft.promoteOnTimeout}
          disabled={!editable}
          label={t('promoteOnTimeout')}
          onChange={(next) => { controller.setPromoteOnTimeout(next) }}
        />
      </div>

      <details className="gbd-advanced">
        <summary className="gbd-advanced-summary">{t('advancedLabel')}</summary>
        <div className="gbd-advanced-body">
          <div className="gbd-field">
            <label className="gbd-label" htmlFor={ids.bashPath}>{t('bashPath')}</label>
            <Input
              id={ids.bashPath}
              className={`gbd-input gbd-mono${bashPathInvalid ? ' gbd-invalid' : ''}`}
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder="C:\\Program Files\\Git\\usr\\bin\\bash.exe"
              value={draft.bashPath}
              disabled={!editable}
              aria-invalid={bashPathInvalid ? true : undefined}
              aria-describedby={ids.bashPathHint}
              onChange={(event) => { controller.setBashPath(event.target.value) }}
            />
            <p className="gbd-hint" id={ids.bashPathHint}>{t('bashPathHint')}</p>
          </div>

          <div className="gbd-grid">
            <div className="gbd-field">
              <label className="gbd-label" htmlFor={ids.defaultTimeoutMs}>{t('defaultTimeoutMs')}</label>
              <Input
                id={ids.defaultTimeoutMs}
                className={`gbd-input gbd-mono${timeoutInvalid ? ' gbd-invalid' : ''}`}
                type="text"
                inputMode="numeric"
                spellCheck={false}
                autoComplete="off"
                placeholder={String(DEFAULT_CONFIG.defaultTimeoutMs)}
                value={draft.defaultTimeoutMs}
                disabled={!editable}
                aria-invalid={timeoutInvalid ? true : undefined}
                aria-describedby={ids.timeoutHint}
                onChange={(event) => { controller.setDefaultTimeoutMs(event.target.value) }}
              />
            </div>
            <div className="gbd-field">
              <label className="gbd-label" htmlFor={ids.maxTimeoutMs}>{t('maxTimeoutMs')}</label>
              <Input
                id={ids.maxTimeoutMs}
                className={`gbd-input gbd-mono${timeoutInvalid ? ' gbd-invalid' : ''}`}
                type="text"
                inputMode="numeric"
                spellCheck={false}
                autoComplete="off"
                placeholder={String(DEFAULT_CONFIG.maxTimeoutMs)}
                value={draft.maxTimeoutMs}
                disabled={!editable}
                aria-invalid={timeoutInvalid ? true : undefined}
                aria-describedby={ids.timeoutHint}
                onChange={(event) => { controller.setMaxTimeoutMs(event.target.value) }}
              />
            </div>
          </div>
          <p className="gbd-hint" id={ids.timeoutHint}>
            {t('timeoutHint', { value: DEFAULT_CONFIG.defaultTimeoutMs })}
          </p>
        </div>
      </details>

      <FeedbackNote feedback={configFeedback} t={t} />

      {!state.writable && state.configPhase === 'ready'
        ? <p className="gbd-note" role="note">{t('readOnly')}</p>
        : null}

      <div className="gbd-actions">
        <Button
          variant="ghost"
          size="md"
          disabled={!editable || !dirty}
          onClick={controller.discard}
        >
          {t('discard')}
        </Button>
        <span className="gbd-spacer" />
        <Button
          variant="primary"
          size="md"
          type="submit"
          disabled={!editable || !dirty}
        >
          {state.configBusy === 'saving' ? t('saving') : t('save')}
        </Button>
      </div>
    </form>
  )
}

function ProbeSection({
  state,
  controller,
  t,
}: {
  state: DiagnosticsCardState
  controller: DiagnosticsController
  t: Translate
}) {
  const snapshot = state.snapshot
  const available = snapshot?.resolved.available === true
  const busy = state.probe.busy
  const capabilities = snapshot?.capabilities
  const hostSubprocess = capabilities?.subprocess === true
  return (
    <section className="gbd-section gbd-panel" aria-label={t('sectionProbe')}>
      <h4 className="gbd-section-title">{t('sectionProbe')}</h4>
      <div className="gbd-probe-bar">
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !available || !hostSubprocess}
          onClick={() => { void controller.runProbe() }}
        >
          {busy ? t('probing') : t('probePlain')}
        </Button>
      </div>
      {snapshot !== null && available && !hostSubprocess
        ? <p className="gbd-hint gbd-hint-warn" role="note">{t('probeHostUnavailableHint')}</p>
        : null}
      {state.probe.error !== null
        ? (
          <div className="gbd-feedback" data-tone="error" role="alert">
            <span className="gbd-feedback-icon" aria-hidden="true"><IconWarningTriangleOutlineRegular size={16} /></span>
            <div className="gbd-feedback-body">
              <span className="gbd-feedback-text">{t(state.probe.error.key)}</span>
              {state.probe.error.detail !== undefined
                ? <span className="gbd-hint">{state.probe.error.detail}</span>
                : null}
            </div>
          </div>
        )
        : null}
      {state.probe.report !== null ? <ProbeResult report={state.probe.report} t={t} /> : null}
    </section>
  )
}

/**
 * Render the Git Bash bundle settings card.
 * @param props - locale reader and injected controller.
 * @returns the settings card, or its loading/unavailable state.
 */
export function DiagnosticsCard({ t, controller }: DiagnosticsCardProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const titleId = useId()
  const { snapshot } = state
  const refreshing = state.refreshBusy

  return (
    <div className="gbd-root">
      <section className="gbd-card" aria-labelledby={titleId}>
        <header className="gbd-header">
          <span className="gbd-mark" aria-hidden="true"><IconCordisPluginOutlineRegular size={20} /></span>
          <div className="gbd-heading">
            <h3 id={titleId} className="gbd-title">{t('title')}</h3>
            <p className="gbd-subtitle">{t('subtitle')}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            icon={<IconRefreshOutlineRegular size={13} />}
            disabled={refreshing}
            onClick={() => { void controller.refresh() }}
          >
            {refreshing ? t('refreshing') : t('refresh')}
          </Button>
        </header>

        <section className="gbd-section" aria-label={t('sectionStatus')}>
          <div className="gbd-section-head">
            <h4 className="gbd-section-title">{t('sectionStatus')}</h4>
            {snapshot !== null
              ? (
                <Tag tone={snapshot.resolved.available ? 'success' : 'danger'}>
                  {t(snapshot.resolved.available ? 'statusReady' : 'statusUnavailable')}
                </Tag>
              )
              : null}
            <span className="gbd-spacer" />
            {snapshot !== null
              ? <CopyButton text={JSON.stringify(snapshot, null, 2)} t={t} labelKey="copySnapshot" />
              : null}
          </div>
          {state.diagnosticsPhase === 'loading'
            ? (
              <div className="gbd-state-card" role="status" aria-live="polite">
                <IconLoadingOutlineRegular size={18} className="gbd-spin" />
                <div className="gbd-state-body">
                  <p className="gbd-state-title">{t('loading')}</p>
                </div>
              </div>
            )
            : state.diagnosticsPhase === 'error' || snapshot === null
              ? (
                <div className="gbd-state-card" role="alert">
                  <span aria-hidden="true"><IconWarningTriangleOutlineRegular size={18} /></span>
                  <div className="gbd-state-body">
                    <p className="gbd-state-title">{t('unavailable')}</p>
                    <p className="gbd-hint">{state.diagnosticsError ?? t('unavailableHint')}</p>
                  </div>
                  <Button variant="outline" size="sm" onClick={controller.retry}>{t('retry')}</Button>
                </div>
              )
              : (
                <>
                  {state.diagnosticsError !== null
                    ? (
                      <div className="gbd-feedback" data-tone="error" role="status">
                        <span className="gbd-feedback-icon" aria-hidden="true"><IconWarningTriangleOutlineRegular size={16} /></span>
                        <div className="gbd-feedback-body">
                          <span className="gbd-feedback-text">{state.diagnosticsError}</span>
                        </div>
                      </div>
                    )
                    : null}
                  <DiagnosticsBody snapshot={snapshot} t={t} />
                </>
              )}
        </section>

        <section className="gbd-section gbd-panel" aria-label={t('sectionConfig')}>
          <h4 className="gbd-section-title">{t('sectionConfig')}</h4>
          <ConfigSection state={state} controller={controller} t={t} />
        </section>

        <ProbeSection state={state} controller={controller} t={t} />
      </section>
    </div>
  )
}