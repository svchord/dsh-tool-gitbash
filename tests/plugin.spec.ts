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
import { MemorySessionDataService, createLiveSession, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as GitBash from '../src/index.ts'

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
  await ctx.plugin(GitBash, GitBash.Config({}))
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
  await ctx.agents.register(agent)
  return agent
}

describe('dsh-tool-gitbash plugin integration', () => {
  it('Config schema applies defaults and validates timeout bounds', () => {
    const defaults = GitBash.Config({})
    expect(defaults).toMatchObject({
      hidePwsh: true,
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 600_000,
      enableRunInBackground: true,
      promoteOnTimeout: true,
    })
    expect(GitBash.Config({ hidePwsh: false, defaultTimeoutMs: 500 }).hidePwsh).toBe(false)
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
    const text = result.content
      .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('')
    expect(text).toContain('integration-ok')
    expect(text).not.toContain('exit code')
  })
})