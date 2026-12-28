import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { MemorySessionDataService, createLiveSession, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as GitBash from '../src/index.ts'
import {
  DIAGNOSTICS_ROUTE,
  PROBE_ROUTE,
  type DiagnosticsReply,
  type DiagnosticsSnapshot,
  type ProbeReport,
} from '../src/diagnostics-types.ts'

const spillDir = mkdtempSync(join(tmpdir(), 'dsh-tool-gitbash-integration-'))
afterAll(() => { rmSync(spillDir, { recursive: true, force: true }) })

async function createContext(): Promise<Context> {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, spillDir)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(BashEnvPlugin)
  await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000, graceMs: 200 })
  await ctx.plugin(SandboxPolicyService, { mode: 'danger-full-access' })
  await ctx.plugin(GitBash, {})
  return ctx
}

async function registerAgent(ctx: Context, id: SessionId): Promise<Agent> {
  const scopeFiber = ctx.plugin(() => {})
  const session = await createLiveSession(ctx, { id, meta: { cwd: spillDir } })
  const agent = {
    id,
    ctx: scopeFiber.ctx,
    inject: () => {},
    session,
  } as unknown as Agent
  await registerTestAgent(ctx, agent)
  return agent
}

function resultText(result: Awaited<ReturnType<typeof executeToolFixture>>): string {
  return result.content
    .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

describe('dsh-tool-gitbash plugin integration', () => {
  it('Config schema exposes volatile fields with defaults and validates timeout bounds', () => {
    for (const field of ['bashPath', 'hidePwsh', 'defaultTimeoutMs', 'maxTimeoutMs', 'enableRunInBackground', 'promoteOnTimeout'] as const) {
      expect(GitBash.Config.dict[field].meta.volatile).toBe(true)
    }
    const defaults = GitBash.Config({})
    expect(defaults.bashPath.get()).toBe('')
    expect(defaults.hidePwsh.get()).toBe(true)
    expect(defaults.defaultTimeoutMs.get()).toBe(120_000)
    expect(defaults.maxTimeoutMs.get()).toBe(600_000)
    expect(defaults.enableRunInBackground.get()).toBe(true)
    expect(defaults.promoteOnTimeout.get()).toBe(true)
    const custom = GitBash.Config({ hidePwsh: false, defaultTimeoutMs: 500, bashPath: 'C:\\Program Files\\Git\\usr\\bin\\bash.exe' })
    expect(custom.hidePwsh.get()).toBe(false)
    expect(custom.defaultTimeoutMs.get()).toBe(500)
    expect(custom.bashPath.get()).toBe('C:\\Program Files\\Git\\usr\\bin\\bash.exe')
    expect(() => GitBash.Config({ defaultTimeoutMs: 0 })).toThrow()
    expect(() => GitBash.Config({ maxTimeoutMs: 0 })).toThrow()
  })

  it.skipIf(process.platform !== 'win32')('registers bash on a real Context and executes through Git Bash', async () => {
    const ctx = await createContext()
    const agent = await registerAgent(ctx, brandString<SessionId>('gitbash-plugin-integration'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-1'),
      name: 'bash',
      arguments: { description: 'Print integration marker', command: 'echo integration-ok' },
      agent,
    })
    const text = resultText(result)
    expect(text).toContain('integration-ok')
    expect(text).not.toContain('exit code')
  })

  it.skipIf(process.platform !== 'win32')('renders MSYS signal exits, tombstones PWD/OLDPWD, and injects the Git profile', async () => {
    const ctx = await createContext()
    const agent = await registerAgent(ctx, brandString<SessionId>('gitbash-plugin-profile'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const savedPwd = process.env.PWD
    const savedOldPwd = process.env.OLDPWD
    process.env.PWD = spillDir
    process.env.OLDPWD = 'C:\\'
    try {
      const killed = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: brandString<ToolCallId>('call-signal'),
        name: 'bash',
        arguments: { description: 'Signal the shell', command: 'kill -TERM $$' },
        agent,
      })
      const killedText = resultText(killed)
      expect(killedText).toContain('[killed by signal: SIGTERM]')
      expect(killedText).not.toContain('[exit code:')

      const envRun = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: brandString<ToolCallId>('call-env'),
        name: 'bash',
        arguments: {
          description: 'Print POSIX environment',
          command: 'printf "PWD=%s\\nOLDPWD=%s\\nMSYSTEM=%s\\n" "$PWD" "${OLDPWD-<unset>}" "$MSYSTEM"; pwd',
        },
        agent,
      })
      const envText = resultText(envRun)
      expect(envText).toMatch(/(?:^|\n)PWD=\/[A-Za-z0-9]/)
      expect(envText).toContain('OLDPWD=<unset>')
      expect(envText).toMatch(/MSYSTEM=(?:UCRT64|MINGW64|MINGW32)/)
    } finally {
      if (savedPwd === undefined) delete process.env.PWD
      else process.env.PWD = savedPwd
      if (savedOldPwd === undefined) delete process.env.OLDPWD
      else process.env.OLDPWD = savedOldPwd
    }
  })

  it.skipIf(process.platform !== 'win32')('serves diagnostics and probes through the connection service and restarts on volatile updates', async () => {
    const ctx = await createContext()
    const routes = new Map<string, { fetch: (request: Request) => Promise<Response> | Response }>()
    let registerCalls = 0
    const connection = {
      fetch: {
        register(route: { path: string; fetch: (request: Request) => Promise<Response> | Response }) {
          registerCalls += 1
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      },
    }
    const settingsPolicies: unknown[][] = []
    ctx.provide('connection', connection)
    ctx.provide('settings', {
      configure: (...args: unknown[]) => {
        settingsPolicies.push(args)
        return () => {}
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect([...routes.keys()].sort()).toEqual([DIAGNOSTICS_ROUTE, PROBE_ROUTE].sort())
    expect(registerCalls).toBe(2)
    expect(settingsPolicies).toHaveLength(1)
    expect(settingsPolicies[0]![0]).toEqual({ auto: false })

    const diagnosticsResponse = await routes.get(DIAGNOSTICS_ROUTE)!.fetch(new Request(`http://host${DIAGNOSTICS_ROUTE}`))
    const diagnosticsReply = await diagnosticsResponse.json() as DiagnosticsReply<DiagnosticsSnapshot>
    expect(diagnosticsReply.ok).toBe(true)
    if (diagnosticsReply.ok) {
      expect(diagnosticsReply.value.resolved.available).toBe(true)
      expect(diagnosticsReply.value.resolved.file).toMatch(/[\\/]usr[\\/]bin[\\/]bash\.exe$/i)
      expect(diagnosticsReply.value.resolved.profile?.msystem).toMatch(/^(UCRT64|MINGW64|MINGW32)$/)
      expect(diagnosticsReply.value.resolved.profile?.pathEntries.length).toBeGreaterThan(0)
      expect(diagnosticsReply.value.runtime).toMatchObject({ mounted: true, error: null })
      expect(diagnosticsReply.value.capabilities).toMatchObject({ jobs: true, subprocess: true, agents: true })
      expect(diagnosticsReply.value.config.hidePwsh).toBe(true)
    }

    const probeResponse = await routes.get(PROBE_ROUTE)!.fetch(new Request(`http://host${PROBE_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'plain' }),
    }))
    const probeReply = await probeResponse.json() as DiagnosticsReply<ProbeReport>
    expect(probeReply.ok).toBe(true)
    if (probeReply.ok) {
      expect(probeReply.value.ok).toBe(true)
      expect(probeReply.value.exitCode).toBe(0)
      expect(probeReply.value.uname).toMatch(/^MINGW/)
      expect(probeReply.value.bashVersion).toMatch(/^\d+\./)
      expect(probeReply.value.msystem).toMatch(/^(UCRT64|MINGW64|MINGW32)$/)
      expect(probeReply.value.pwd).toMatch(/^[A-Za-z]:\//)
    }

    // A volatile-only commit emits `loader/volatile-update`; the plugin restarts
    // its own fiber so the routes are re-registered against fresh config values.
    ctx.emit('loader/volatile-update', [['hidePwsh']])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(registerCalls).toBe(4)
    expect([...routes.keys()].sort()).toEqual([DIAGNOSTICS_ROUTE, PROBE_ROUTE].sort())
    const afterRestart = await routes.get(DIAGNOSTICS_ROUTE)!.fetch(new Request(`http://host${DIAGNOSTICS_ROUTE}`))
    const afterRestartReply = await afterRestart.json() as DiagnosticsReply<DiagnosticsSnapshot>
    expect(afterRestartReply.ok).toBe(true)
    if (afterRestartReply.ok) expect(afterRestartReply.value.runtime.mounted).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('keeps a foreground bash job out of the roster until timeout promotion (DSH 0.4)', async () => {
    const ctx = await createContext()
    const jobs = (ctx as any).jobs
    // DSH 0.3 registries have no `attached`/`detach`; the unit suite covers that fallback.
    if (typeof jobs?.detach !== 'function') return
    const agent = await registerAgent(ctx, brandString<SessionId>('gitbash-plugin-attached'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const pending = executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-attached'),
      name: 'bash',
      arguments: { description: 'Sleep in foreground', command: 'sleep 3', timeoutMs: 400 },
      agent,
    })
    let during: any[] = []
    const deadline = Date.now() + 300
    while (Date.now() < deadline) {
      during = jobs.list(agent.id)
      if (during.length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // Registered, but attached: invisible to the roster / job_list filter.
    expect(during.length).toBeGreaterThan(0)
    expect(during.every((job: any) => job.attached === true)).toBe(true)
    expect(during.filter((job: any) => !job.attached)).toHaveLength(0)

    const result = await pending
    const text = resultText(result)
    expect(text).toMatch(/moved to background job \S+/)
    const promoted = jobs.list(agent.id).find((job: any) => !job.attached)
    expect(promoted).toBeDefined()
    expect(during[0].id).toBe(promoted.id)
    jobs.kill(promoted.id, agent.id, 'test cleanup')
    await jobs.wait(promoted.id, 1500, agent.id)
  })
})