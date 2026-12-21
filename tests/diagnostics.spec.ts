import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import * as GitBash from '../src/index.ts'
import { configValues } from '../src/config.ts'
import { collectDiagnostics, parseProbeOutput, runProbe } from '../src/diagnostics.ts'
import type { DiagnosticsRuntime } from '../src/diagnostics.ts'
import { registerDiagnosticsRoutes } from '../src/settings-route.ts'
import {
  DIAGNOSTICS_ROUTE,
  PROBE_COMMAND,
  PROBE_ROUTE,
  type DiagnosticsReply,
  type DiagnosticsSnapshot,
  type ProbeReport,
} from '../src/diagnostics-types.ts'

const BASH_FILE = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'

function fakeContext(services: Record<string, unknown> = {}): Context {
  return { get: (name: string) => services[name] } as unknown as Context
}

function runtimeOf(overrides: Partial<DiagnosticsRuntime> = {}): DiagnosticsRuntime {
  return {
    resolved: {
      available: true,
      source: 'config',
      file: BASH_FILE,
      profile: { root: 'C:\\Program Files\\Git', msystem: 'UCRT64' },
      detail: `using config.bashPath: ${BASH_FILE}`,
    },
    config: {
      bashPath: '',
      hidePwsh: true,
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 600_000,
      enableRunInBackground: true,
      promoteOnTimeout: true,
    },
    mounted: true,
    error: null,
    session: {
      snapshot: () => ({
        ready: true,
        hidePwsh: true,
        agents: [{ id: 'agent-1', published: true, masked: false, warning: null }],
      }),
    },
    ...overrides,
  }
}

interface RegisteredRoute {
  path: string
  methods: readonly string[]
  requestBody?: string
  fetch: (request: Request) => Promise<Response> | Response
}

function fakeConnection(): {
  connection: { fetch: { register(route: RegisteredRoute): () => Promise<void> } }
  routes: Map<string, RegisteredRoute>
} {
  const routes = new Map<string, RegisteredRoute>()
  return {
    routes,
    connection: {
      fetch: {
        register(route: RegisteredRoute) {
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      },
    },
  }
}

function streamPair(stdout: string, stderr: string) {
  const reader = (text: string) => ({ readFrom: () => ({ text, lossy: false }) })
  return { stdout: reader(stdout), stderr: reader(stderr) }
}

const PROBE_STDOUT = 'uname=MINGW64_NT-10.0-26100\r\nbash=5.3.20(1)-release\r\nmsystem=UCRT64\r\npwd=C:/work\r\n'

describe('configValues', () => {
  it('resolves volatile schema references and plain config objects alike', () => {
    const live = GitBash.Config({ hidePwsh: false, maxTimeoutMs: 60_000, bashPath: BASH_FILE })
    expect(configValues(live)).toEqual({
      bashPath: BASH_FILE,
      hidePwsh: false,
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 60_000,
      enableRunInBackground: true,
      promoteOnTimeout: true,
    })
    expect(configValues({ hidePwsh: false, bashPath: 'C:\\Git\\bin\\bash.exe' })).toEqual({
      bashPath: 'C:\\Git\\bin\\bash.exe',
      hidePwsh: false,
      defaultTimeoutMs: undefined,
      maxTimeoutMs: undefined,
      enableRunInBackground: undefined,
      promoteOnTimeout: undefined,
    })
    expect(configValues()).toEqual({
      bashPath: undefined,
      hidePwsh: undefined,
      defaultTimeoutMs: undefined,
      maxTimeoutMs: undefined,
      enableRunInBackground: undefined,
      promoteOnTimeout: undefined,
    })
  })
})

describe('parseProbeOutput', () => {
  it('reads key=value lines and treats empty values as absent', () => {
    expect(parseProbeOutput(PROBE_STDOUT)).toEqual({
      uname: 'MINGW64_NT-10.0-26100',
      bashVersion: '5.3.20(1)-release',
      msystem: 'UCRT64',
      pwd: 'C:/work',
    })
    expect(parseProbeOutput('uname=MINGW64_NT\nmsystem=\nnoise\n=ignored\npwd=C:/a=b\n')).toEqual({
      uname: 'MINGW64_NT',
      bashVersion: null,
      msystem: null,
      pwd: 'C:/a=b',
    })
    expect(parseProbeOutput('')).toEqual({ uname: null, bashVersion: null, msystem: null, pwd: null })
  })
})

describe('collectDiagnostics', () => {
  it('summarizes the resolved profile, host capabilities, configuration and runtime', () => {
    const ctx = fakeContext({
      jobs: {},
      sandbox: { confine: () => undefined },
      sandboxPolicy: { resolve: () => undefined },
      approval: {},
      shellEnv: { collect: () => undefined },
      systemPrompt: {},
      subprocess: { spawn: () => undefined },
      workingDirectory: {},
      agents: { list: () => [] },
    })
    const snapshot = collectDiagnostics(ctx, runtimeOf())
    expect(snapshot.platform).toBe(process.platform)
    expect(snapshot.resolved).toMatchObject({
      available: true,
      source: 'config',
      file: BASH_FILE,
      requestedFile: null,
      profile: { root: 'C:\\Program Files\\Git', msystem: 'UCRT64' },
    })
    expect(snapshot.resolved.profile?.pathEntries).toContain('C:\\Program Files\\Git\\usr\\bin')
    expect(snapshot.capabilities).toEqual({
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
    })
    expect(snapshot.config).toEqual({
      bashPath: '',
      hidePwsh: true,
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 600_000,
      enableRunInBackground: true,
      promoteOnTimeout: true,
    })
    expect(snapshot.runtime).toEqual({
      mounted: true,
      error: null,
      hidePwsh: true,
      ready: true,
      agents: [{ id: 'agent-1', published: true, masked: false, warning: null }],
    })
  })

  it('reports partial capabilities, effective timeout bounds, and unavailable resolution', () => {
    const ctx = fakeContext({ sandbox: { confine: 'not-a-function' }, jobs: {} })
    const runtime = runtimeOf({
      resolved: { available: false, source: 'missing', detail: 'no Git Bash was found' },
      config: { bashPath: 'C:\\Git\\bin\\bash.exe', defaultTimeoutMs: 30_000, maxTimeoutMs: 10_000, hidePwsh: false },
      mounted: false,
      error: 'mount failed',
      session: undefined,
    })
    const snapshot = collectDiagnostics(ctx, runtime)
    expect(snapshot.resolved).toEqual({
      available: false,
      source: 'missing',
      file: null,
      requestedFile: null,
      detail: 'no Git Bash was found',
      profile: null,
    })
    expect(snapshot.capabilities).toMatchObject({
      jobs: true,
      sandbox: true,
      sandboxConfine: false,
      sandboxPolicy: false,
      approval: false,
      shellEnv: false,
      systemPrompt: false,
      subprocess: false,
      workingDirectory: false,
      agents: false,
    })
    expect(snapshot.config).toEqual({
      bashPath: 'C:\\Git\\bin\\bash.exe',
      hidePwsh: false,
      defaultTimeoutMs: 30_000,
      maxTimeoutMs: 30_000,
      enableRunInBackground: true,
      promoteOnTimeout: true,
    })
    expect(snapshot.runtime).toEqual({
      mounted: false,
      error: 'mount failed',
      hidePwsh: false,
      ready: false,
      agents: [],
    })
  })
})

describe('runProbe', () => {
  it('runs the plain probe with the Git profile environment and parses the report', async () => {
    const calls: any[] = []
    const ctx = fakeContext({
      subprocess: {
        spawn(options: any) {
          calls.push(options)
          return { collected: streamPair(PROBE_STDOUT, ''), done: Promise.resolve({ exitCode: 0, signal: null }) }
        },
      },
    })
    const report = await runProbe(ctx, runtimeOf())
    expect(report).toMatchObject({
      ok: true,
      exitCode: 0,
      signal: null,
      timedOut: false,
      uname: 'MINGW64_NT-10.0-26100',
      bashVersion: '5.3.20(1)-release',
      msystem: 'UCRT64',
      pwd: 'C:/work',
      error: null,
    })
    expect(report.stdout).toBe(PROBE_STDOUT)
    expect(report.durationMs).toBeGreaterThanOrEqual(0)
    expect(calls).toHaveLength(1)
    expect(calls[0].argv).toEqual([BASH_FILE, '-c', PROBE_COMMAND])
    expect(calls[0].env.MSYSTEM).toBe('UCRT64')
    expect(calls[0].env.PWD).toBeUndefined()
    expect(calls[0].env.OLDPWD).toBeUndefined()
    expect(calls[0].env.PATH.startsWith('C:\\Program Files\\Git\\')).toBe(true)
    expect(calls[0].env.PATH.split(';')).toContain('C:\\Program Files\\Git\\usr\\bin')
  })

  it('reports a failing probe with the command exit status', async () => {
    const ctx = fakeContext({
      subprocess: {
        spawn: () => ({ collected: streamPair('', 'bash: boom\r\n'), done: Promise.resolve({ exitCode: 2, signal: null }) }),
      },
    })
    const report = await runProbe(ctx, runtimeOf())
    expect(report).toMatchObject({ ok: false, exitCode: 2, signal: null, stderr: 'bash: boom\r\n', error: null })
    expect(report.uname).toBeNull()
  })

  it('reports a signal-killed probe without an exit code', async () => {
    const ctx = fakeContext({
      subprocess: {
        spawn: () => ({ collected: streamPair('', ''), done: Promise.resolve({ exitCode: null, signal: 'SIGKILL' }) }),
      },
    })
    const report = await runProbe(ctx, runtimeOf())
    expect(report).toMatchObject({ ok: false, exitCode: null, signal: 'SIGKILL' })
  })

  it('reports an unavailable resolution without spawning anything', async () => {
    let spawned = false
    const ctx = fakeContext({ subprocess: { spawn: () => { spawned = true; return undefined } } })
    const runtime = runtimeOf({
      resolved: { available: false, source: 'env', detail: 'GIT_BASH is not an executable file: C:\\nope\\bash.exe' },
    })
    const report = await runProbe(ctx, runtime)
    expect(report.ok).toBe(false)
    expect(report.error).toBe('GIT_BASH is not an executable file: C:\\nope\\bash.exe')
    expect(spawned).toBe(false)
  })

  it('fails cleanly when the host has no subprocess service', async () => {
    const report = await runProbe(fakeContext({}), runtimeOf())
    expect(report.error).toBe('the host subprocess service is unavailable')
  })
})

describe('registerDiagnosticsRoutes', () => {
  it('registers the GET diagnostics and POST probe routes and removes them on dispose', async () => {
    const { connection, routes } = fakeConnection()
    const ctx = fakeContext({ jobs: {} })
    const dispose = registerDiagnosticsRoutes(connection, ctx, runtimeOf())
    expect(routes.get(DIAGNOSTICS_ROUTE)).toMatchObject({ methods: ['GET'], requestBody: 'buffered' })
    expect(routes.get(PROBE_ROUTE)).toMatchObject({ methods: ['POST'], requestBody: 'buffered' })

    const response = await routes.get(DIAGNOSTICS_ROUTE)!.fetch(new Request(`http://host${DIAGNOSTICS_ROUTE}`))
    expect(response.headers.get('cache-control')).toBe('no-store')
    const reply = await response.json() as DiagnosticsReply<DiagnosticsSnapshot>
    expect(reply.ok).toBe(true)
    if (reply.ok) {
      expect(reply.value.resolved.file).toBe(BASH_FILE)
      expect(reply.value.capabilities.jobs).toBe(true)
      expect(reply.value.runtime.agents).toHaveLength(1)
    }

    dispose()
    await Promise.resolve()
    expect(routes.size).toBe(0)
  })

  it('validates probe requests before touching the host', async () => {
    const { connection, routes } = fakeConnection()
    const spawnCalls: any[] = []
    const ctx = fakeContext({
      subprocess: {
        spawn(options: any) {
          spawnCalls.push(options)
          return { collected: streamPair(PROBE_STDOUT, ''), done: Promise.resolve({ exitCode: 0, signal: null }) }
        },
      },
    })
    registerDiagnosticsRoutes(connection, ctx, runtimeOf())
    const route = routes.get(PROBE_ROUTE)!

    const wrongType = await route.fetch(new Request(`http://host${PROBE_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ mode: 'plain' }),
    }))
    expect(wrongType.status).toBe(415)

    const badJson = await route.fetch(new Request(`http://host${PROBE_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    }))
    expect(badJson.status).toBe(400)

    for (const body of [
      { mode: 'other' },
      { mode: 'plain', sandboxMode: 'read-only' },
      { mode: 'confine' },
      { mode: 'confine', sandboxMode: 'everything' },
      null,
    ]) {
      const response = await route.fetch(new Request(`http://host${PROBE_ROUTE}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }))
      expect(response.status).toBe(400)
    }
    expect(spawnCalls).toHaveLength(0)

    const okResponse = await route.fetch(new Request(`http://host${PROBE_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ mode: 'plain' }),
    }))
    expect(okResponse.status).toBe(200)
    const reply = await okResponse.json() as DiagnosticsReply<ProbeReport>
    expect(reply.ok).toBe(true)
    if (reply.ok) {
      expect(reply.value.ok).toBe(true)
      expect(reply.value.uname).toBe('MINGW64_NT-10.0-26100')
      expect(reply.value.bashVersion).toBe('5.3.20(1)-release')
    }
    expect(spawnCalls).toHaveLength(1)
  })
})