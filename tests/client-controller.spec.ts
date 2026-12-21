import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DIAGNOSTICS_ROUTE,
  PROBE_ROUTE,
  type DiagnosticsSnapshot,
  type ProbeReport,
} from '../src/diagnostics-types.ts'
import {
  DEFAULT_CONFIG,
  DiagnosticsController,
  isConfigDirty,
  planSave,
  type ConfigDraft,
} from '../src/client/controller.ts'
import type { ConfigSnapshot } from '../src/client/context.ts'

function draftOf(values: Partial<typeof DEFAULT_CONFIG> = {}): ConfigDraft {
  const merged = { ...DEFAULT_CONFIG, ...values }
  return {
    bashPath: merged.bashPath,
    hidePwsh: merged.hidePwsh,
    defaultTimeoutMs: String(merged.defaultTimeoutMs),
    maxTimeoutMs: String(merged.maxTimeoutMs),
    enableRunInBackground: merged.enableRunInBackground,
    promoteOnTimeout: merged.promoteOnTimeout,
  }
}

const SNAPSHOT: DiagnosticsSnapshot = {
  platform: 'win32',
  config: {
    bashPath: '',
    hidePwsh: true,
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 600_000,
    enableRunInBackground: true,
    promoteOnTimeout: true,
  },
  environment: { DSH_GIT_BASH_PATH: null, GIT_BASH: null },
  resolved: {
    available: true,
    source: 'well-known',
    file: 'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    requestedFile: null,
    detail: 'found Git Bash: C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    profile: { root: 'C:\\Program Files\\Git', msystem: 'UCRT64', pathEntries: ['C:\\Program Files\\Git\\usr\\bin'] },
  },
  capabilities: {
    jobs: true,
    sandbox: true,
    sandboxConfine: true,
    sandboxPolicy: true,
    approval: true,
    shellEnv: true,
    systemPrompt: true,
    subprocess: true,
    workingDirectory: true,
    agents: true,
  },
  runtime: { mounted: true, error: null, hidePwsh: true, ready: true, agents: [] },
}

function probeReport(overrides: Partial<ProbeReport> = {}): ProbeReport {
  return {
    ok: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 42,
    stdout: 'uname=MINGW64_NT\nbash=5.3\nmsystem=UCRT64\npwd=C:/work\n',
    stderr: '',
    uname: 'MINGW64_NT',
    bashVersion: '5.3',
    msystem: 'UCRT64',
    pwd: 'C:/work',
    error: null,
    ...overrides,
  }
}

class FakeConfigForm {
  mutateCalls: unknown[][] = []
  accept = true
  mutateError: Error | null = null
  private snapshot: ConfigSnapshot = { status: 'loading', value: undefined, base: undefined, user: {}, revision: 0, writable: true }
  private readonly listeners = new Set<() => void>()

  getSnapshot = (): ConfigSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  mutate = async (ops: Array<{ op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }>): Promise<boolean> => {
    this.mutateCalls.push(ops)
    if (this.mutateError !== null) throw this.mutateError
    if (!this.accept) return false
    const next: Record<string, unknown> = { ...(this.snapshot.value as Record<string, unknown> | undefined) }
    for (const op of ops) {
      const key = op.path[0]!
      if (op.op === 'set') next[key] = op.value
      else delete next[key]
    }
    this.snapshot = { ...this.snapshot, value: next, revision: this.snapshot.revision + 1 }
    this.emit()
    return true
  }

  resolve(value: Record<string, unknown>, writable = true): void {
    this.snapshot = { status: 'ready', value, base: { ...DEFAULT_CONFIG }, user: value, revision: this.snapshot.revision + 1, writable }
    this.emit()
  }

  setWritable(writable: boolean): void {
    this.snapshot = { ...this.snapshot, writable }
    this.emit()
  }

  unavailable(): void {
    this.snapshot = { ...this.snapshot, status: 'unavailable' }
    this.emit()
  }

  emit(): void {
    for (const listener of Array.from(this.listeners)) listener()
  }
}

function setup() {
  const form = new FakeConfigForm()
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === `.${DIAGNOSTICS_ROUTE}`) {
      expect(init?.method).toBe('GET')
      return Response.json({ ok: true, value: SNAPSHOT })
    }
    if (url === `.${PROBE_ROUTE}`) {
      return Response.json({ ok: true, value: probeReport() })
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const controller = new DiagnosticsController({
    configForms: { get: () => form } as unknown as Parameters<typeof DiagnosticsController>[0]['configForms'],
  })
  return { form, fetchMock, controller }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('planSave', () => {
  it('plans nothing for an unchanged draft', () => {
    const saved = { ...DEFAULT_CONFIG }
    const plan = planSave(saved, draftOf())
    expect('error' in plan).toBe(false)
    if (!('error' in plan)) {
      expect(plan.ops).toEqual([])
      expect(plan.values).toEqual(saved)
    }
  })

  it('writes changed toggles and timeouts and clears empty fields with unset', () => {
    const saved = { ...DEFAULT_CONFIG, bashPath: 'C:\\Git\\bin\\bash.exe', defaultTimeoutMs: 30_000, maxTimeoutMs: 90_000 }
    const plan = planSave(saved, {
      bashPath: '  ',
      hidePwsh: false,
      defaultTimeoutMs: '',
      maxTimeoutMs: '120000',
      enableRunInBackground: false,
      promoteOnTimeout: false,
    })
    expect('error' in plan).toBe(false)
    if (!('error' in plan)) {
      expect(plan.ops).toEqual([
        { op: 'unset', path: ['bashPath'] },
        { op: 'set', path: ['hidePwsh'], value: false },
        { op: 'set', path: ['enableRunInBackground'], value: false },
        { op: 'set', path: ['promoteOnTimeout'], value: false },
        { op: 'unset', path: ['defaultTimeoutMs'] },
        { op: 'set', path: ['maxTimeoutMs'], value: 120_000 },
      ])
      expect(plan.values).toEqual({
        bashPath: '',
        hidePwsh: false,
        defaultTimeoutMs: 120_000,
        maxTimeoutMs: 120_000,
        enableRunInBackground: false,
        promoteOnTimeout: false,
      })
      expect(plan.draft).toEqual({
        bashPath: '',
        hidePwsh: false,
        defaultTimeoutMs: '120000',
        maxTimeoutMs: '120000',
        enableRunInBackground: false,
        promoteOnTimeout: false,
      })
    }
  })

  it('rejects relative bash paths, non-integer timeouts, and reversed bounds', () => {
    const saved = { ...DEFAULT_CONFIG }
    const relative = planSave(saved, { ...draftOf(), bashPath: 'Git\\bin\\bash.exe' })
    expect('error' in relative && relative.error.key).toBe('invalidBashPath')

    const negative = planSave(saved, { ...draftOf(), defaultTimeoutMs: '-1' })
    expect('error' in negative && negative.error.key).toBe('invalidTimeout')

    const fractional = planSave(saved, { ...draftOf(), maxTimeoutMs: '1.5' })
    expect('error' in fractional && fractional.error.key).toBe('invalidTimeout')

    const tooLarge = planSave(saved, { ...draftOf(), maxTimeoutMs: '2147483648' })
    expect('error' in tooLarge && tooLarge.error.key).toBe('invalidTimeout')

    const reversed = planSave(saved, { ...draftOf(), defaultTimeoutMs: '700000', maxTimeoutMs: '600000' })
    expect('error' in reversed && reversed.error.key).toBe('maxBelowDefault')
  })
})

describe('DiagnosticsController', () => {
  it('follows the settings namespace and loads diagnostics from the Host route', async () => {
    const { form, controller, fetchMock } = setup()
    try {
      expect(controller.getSnapshot().configPhase).toBe('loading')
      form.resolve({ hidePwsh: true })
      expect(controller.getSnapshot().configPhase).toBe('ready')
      expect(controller.getSnapshot().writable).toBe(true)
      await flush()
      const state = controller.getSnapshot()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(state.diagnosticsPhase).toBe('ready')
      expect(state.snapshot?.resolved.file).toBe('C:\\Program Files\\Git\\usr\\bin\\bash.exe')
      expect(isConfigDirty(state)).toBe(false)
    } finally {
      controller.dispose()
    }
  })

  it('stages draft edits, saves them through configForms.mutate, and reports success', async () => {
    const { form, controller } = setup()
    try {
      form.resolve({ hidePwsh: true })
      await flush()
      controller.setHidePwsh(false)
      controller.setBashPath('  C:\\Program Files\\Git\\bin\\bash.exe ')
      expect(isConfigDirty(controller.getSnapshot())).toBe(true)

      await controller.save()
      expect(form.mutateCalls).toHaveLength(1)
      expect(form.mutateCalls[0]).toEqual([
        { op: 'set', path: ['bashPath'], value: 'C:\\Program Files\\Git\\bin\\bash.exe' },
        { op: 'set', path: ['hidePwsh'], value: false },
      ])
      const state = controller.getSnapshot()
      expect(state.configFeedback).toEqual({ tone: 'success', key: 'saved' })
      expect(state.saved).toMatchObject({ bashPath: 'C:\\Program Files\\Git\\bin\\bash.exe', hidePwsh: false })
      expect(state.draft).toMatchObject({ bashPath: 'C:\\Program Files\\Git\\bin\\bash.exe', hidePwsh: false })
      expect(state.configBusy).toBeNull()
      expect(isConfigDirty(state)).toBe(false)
    } finally {
      controller.dispose()
    }
  })

  it('blocks invalid drafts before calling the namespace and reports rejection or write errors', async () => {
    const { form, controller } = setup()
    try {
      form.resolve({ hidePwsh: true })
      await flush()
      controller.setDefaultTimeoutMs('0')
      await controller.save()
      expect(controller.getSnapshot().configFeedback).toEqual({ tone: 'error', key: 'invalidTimeout' })
      expect(form.mutateCalls).toHaveLength(0)

      controller.setDefaultTimeoutMs('30000')
      form.accept = false
      await controller.save()
      expect(controller.getSnapshot().configFeedback).toEqual({ tone: 'error', key: 'saveFailed' })
      expect(controller.getSnapshot().saved.defaultTimeoutMs).toBe(DEFAULT_CONFIG.defaultTimeoutMs)

      form.accept = true
      form.mutateError = new Error('network down')
      await controller.save()
      expect(controller.getSnapshot().configFeedback).toEqual({ tone: 'error', key: 'saveFailed' })
      expect(controller.getSnapshot().configBusy).toBeNull()

      form.mutateError = null
      controller.setHidePwsh(false)
      form.setWritable(false)
      await controller.save()
      expect(controller.getSnapshot().configFeedback).toEqual({ tone: 'error', key: 'readOnly' })

      controller.discard()
      expect(controller.getSnapshot().draft.hidePwsh).toBe(true)
      expect(controller.getSnapshot().configFeedback).toBeNull()
    } finally {
      controller.dispose()
    }
  })

  it('surfaces unavailable configuration namespaces', async () => {
    const { form, controller } = setup()
    try {
      form.unavailable()
      expect(controller.getSnapshot().configPhase).toBe('unavailable')
    } finally {
      controller.dispose()
    }
  })

  it('runs the plain probe through the Host route', async () => {
    const { controller, fetchMock } = setup()
    try {
      await flush()
      await controller.runProbe()
      expect(controller.getSnapshot().probe.busy).toBe(false)
      expect(controller.getSnapshot().probe.report).toMatchObject({ ok: true, bashVersion: '5.3' })
      const plainCall = fetchMock.mock.calls[1]!
      expect(plainCall[0]).toBe(`.${PROBE_ROUTE}`)
      expect(JSON.parse(String(plainCall[1]?.body))).toEqual({ mode: 'plain' })
    } finally {
      controller.dispose()
    }
  })

  it('keeps the previous snapshot when a refresh fails later and reports route errors', async () => {
    const { controller, fetchMock } = setup()
    try {
      await flush()
      fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }))
      await controller.refresh()
      expect(controller.getSnapshot().diagnosticsPhase).toBe('ready')
      expect(controller.getSnapshot().diagnosticsError).toBe('Host route answered 500.')

      fetchMock.mockImplementationOnce(async () => Response.json({ ok: false, error: { code: 'failed', message: 'boom' } }))
      await controller.refresh()
      expect(controller.getSnapshot().diagnosticsError).toBe('boom')
    } finally {
      controller.dispose()
    }
  })
})