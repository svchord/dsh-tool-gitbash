/**
 * Per-agent Git Bash tool publication and official pwsh hiding.
 *
 * Each agent gets a child plugin on `agent.ctx` whose `ctx.inject(['tools'])`
 * scope registers the `bash` definition into the agent's own layer (so it
 * shadows any inherited host `bash` and never mutates the shared registry) and
 * installs a scoped `tools.restrict({ deny: HIDDEN_SHELL_TOOLS })` mask over
 * inherited official shell tools. Publication is re-evaluated whenever session
 * authority can change; the mask follows publication one-for-one.
 *
 * Hiding is three-layered:
 *   1. tools.restrict() removes the official tools from the model's schema;
 *   2. tools.guard() refuses a stale call to a hidden tool by name;
 *   3. system-prompt/assemble removes the static `tool:pwsh` guidance sections
 *      that would otherwise still be rendered from the host's prompt plugin.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-sandbox'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { ConfigValues } from './config.ts'
import { HIDDEN_SHELL_SECTIONS, HIDDEN_SHELL_TOOLS } from './constants.ts'
import { errorMessage } from './execution.ts'

interface SessionEntry {
  agent: any
  fiber: any
  ctx: any
  disposeTool: (() => void) | undefined
  published: boolean
  variantKey: string | undefined
  maskDispose: (() => void) | undefined
  masked: boolean
  lastWarning: string | undefined
}

interface RetirementRecord {
  timer: NodeJS.Immediate | undefined
  retire: () => void
}

function getTools(ctx: any): any {
  if (ctx === null || typeof ctx !== 'object') return undefined
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
    if (viaGet !== undefined) return viaGet
  } catch {
    // fall through to the property access
  }
  try {
    return ctx.tools
  } catch {
    return undefined
  }
}

function eventAgent(payload: any): any {
  if (payload === null || typeof payload !== 'object') return undefined
  return payload.agent ?? undefined
}

function agentLabel(agent: any): string {
  try {
    return String(agent?.id ?? '(unknown)')
  } catch {
    return '(unknown)'
  }
}

export interface MountSessionBashOptions {
  config: ConfigValues
  definitionFor?: (capabilities: any) => any
  definition?: any
}

/** Publication state of the bash tool and pwsh mask for one attached agent. */
export interface SessionBashAgentSnapshot {
  id: string
  published: boolean
  masked: boolean
  warning: string | null
}

/** Read-only view of the session manager rendered by the bundle settings card. */
export interface SessionBashSnapshot {
  ready: boolean
  hidePwsh: boolean
  agents: SessionBashAgentSnapshot[]
}

/** Live handle returned by {@link mountSessionBash}. */
export interface SessionBashHandle {
  /** Capture the current per-agent publication state; never throws. */
  snapshot(): SessionBashSnapshot
}

export function mountSessionBash(ctx: Context, { config, definitionFor, definition }: MountSessionBashOptions): SessionBashHandle {
  const makeDefinition = typeof definitionFor === 'function' ? definitionFor : () => definition
  const warn = (message: string): void => {
    try {
      ctx.logger.warn('dsh-tool-gitbash: ' + message)
    } catch {
      // logging must never fail the plugin
    }
  }
  const hidePwsh = config.hidePwsh !== false
  const entries = new Map<any, SessionEntry>()
  const retiring = new Set<RetirementRecord>()
  let stopped = false
  let ready = false
  let scheduled: NodeJS.Immediate | undefined
  let pending: Promise<void> | undefined
  let settle: (() => void) | undefined

  function forgetScope(entry: SessionEntry): void {
    entry.ctx = undefined
    entry.disposeTool = undefined
    entry.published = false
    entry.variantKey = undefined
    entry.maskDispose = undefined
    entry.masked = false
  }

  function safeService(name: string): any {
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }

  function usableJobs(jobs: any): boolean {
    return jobs !== undefined && jobs !== null
      && typeof jobs.start === 'function'
      && typeof jobs.wait === 'function'
      && typeof jobs.read === 'function'
      && typeof jobs.kill === 'function'
      && typeof jobs.remove === 'function'
  }

  function currentCapabilities() {
    const backgroundEnabled = config.enableRunInBackground !== false
    const jobsService = backgroundEnabled ? safeService('jobs') : undefined
    const jobs = usableJobs(jobsService) ? jobsService : undefined
    const sandbox = safeService('sandbox')
    const escalation = typeof sandbox?.confine === 'function'
    return {
      jobs,
      escalation,
      key: `jobs:${jobs !== undefined ? 1 : 0}|escalation:${escalation ? 1 : 0}`,
    }
  }

  function safePolicy(session: any): any {
    try {
      return ctx.get('sandboxPolicy')?.resolve?.({ session })
    } catch {
      return undefined
    }
  }

  function allowed(agent: any): boolean {
    if (stopped || !ready || agent === null || typeof agent !== 'object') return false
    const session = agent.session
    if (session === null || typeof session !== 'object') return false
    const policy = safePolicy(session)
    if (policy === null || typeof policy !== 'object' || !SANDBOX_MODES.includes(policy.mode)) return false
    if (policy.mode === 'danger-full-access') return true
    let sandbox: any
    try {
      sandbox = ctx.get('sandbox')
    } catch {
      sandbox = undefined
    }
    return typeof sandbox?.confine === 'function'
  }

  function warnOnce(entry: SessionEntry, message: string): void {
    if (entry.lastWarning === message) return
    entry.lastWarning = message
    warn(message)
  }

  function installMask(entry: SessionEntry): void {
    if (!hidePwsh) return
    if (entry.maskDispose !== undefined) {
      entry.masked = true
      return
    }
    const tools = getTools(entry.ctx)
    if (tools === undefined || typeof tools.restrict !== 'function') {
      warnOnce(entry, 'tools.restrict() is unavailable; official pwsh tools were not hidden for agent ' + agentLabel(entry.agent))
      return
    }
    try {
      entry.maskDispose = tools.restrict({ deny: [...HIDDEN_SHELL_TOOLS] })
      entry.masked = true
    } catch (error) {
      entry.maskDispose = undefined
      entry.masked = false
      warnOnce(entry, 'could not hide the official pwsh tools for agent ' + agentLabel(entry.agent) + ': ' + errorMessage(error))
    }
  }

  function removeMask(entry: SessionEntry): void {
    const dispose = entry.maskDispose
    entry.maskDispose = undefined
    entry.masked = false
    if (typeof dispose === 'function') {
      try {
        dispose()
      } catch {
        // the scope may already be gone
      }
    }
  }

  function disposePublishedTool(entry: SessionEntry): void {
    const dispose = entry.disposeTool
    entry.disposeTool = undefined
    entry.published = false
    entry.variantKey = undefined
    if (typeof dispose === 'function') {
      try {
        dispose()
      } catch {
        // the scope may already be gone
      }
    }
  }

  function reconcileEntry(entry: SessionEntry, capabilities: ReturnType<typeof currentCapabilities>): void {
    const toolsCtx = entry.ctx
    if (toolsCtx === undefined) return
    const publishable = allowed(entry.agent)
    if (publishable) {
      if (entry.published && entry.variantKey !== capabilities.key) disposePublishedTool(entry)
      if (!entry.published) {
        const tools = getTools(toolsCtx)
        if (tools === undefined || typeof tools.register !== 'function') {
          warnOnce(entry, 'the tools service is unavailable for agent ' + agentLabel(entry.agent))
        } else {
          try {
            const toolDefinition = makeDefinition(capabilities)
            entry.disposeTool = tools.register(toolDefinition)
            entry.published = true
            entry.variantKey = capabilities.key
            entry.lastWarning = undefined
          } catch (error) {
            entry.disposeTool = undefined
            entry.published = false
            entry.variantKey = undefined
            warnOnce(entry, 'could not publish the bash tool for agent ' + agentLabel(entry.agent) + ': ' + errorMessage(error))
          }
        }
      }
    } else if (entry.published) {
      disposePublishedTool(entry)
    }
    if (hidePwsh && publishable && entry.published) installMask(entry)
    else removeMask(entry)
  }

  function reconcile(): void {
    if (stopped || !ready) return
    let agentsService: any
    try {
      agentsService = ctx.get('agents')
    } catch {
      agentsService = undefined
    }
    if (typeof agentsService?.list === 'function') {
      let list: any[] = []
      try {
        list = agentsService.list() ?? []
      } catch {
        list = []
      }
      for (const agent of [...list]) attach(agent)
    }
    const capabilities = currentCapabilities()
    for (const entry of [...entries.values()]) reconcileEntry(entry, capabilities)
  }

  function scheduleReconcile(): Promise<void> {
    if (stopped) return Promise.resolve()
    if (scheduled !== undefined) return pending ?? Promise.resolve()
    pending = new Promise<void>(resolve => {
      settle = resolve
    })
    scheduled = setImmediate(() => {
      scheduled = undefined
      const pass = pending
      const done = settle
      settle = undefined
      try {
        if (!stopped) reconcile()
      } catch (error) {
        warn('reconcile failed: ' + errorMessage(error))
      } finally {
        if (pending === pass) {
          pending = undefined
          settle = undefined
        }
        done?.()
      }
    })
    return pending
  }

  function attach(agent: any): SessionEntry | undefined {
    if (stopped || agent === null || typeof agent !== 'object') return undefined
    const existing = entries.get(agent)
    if (existing !== undefined) return existing
    const agentCtx = agent.ctx
    if (agentCtx === null || typeof agentCtx !== 'object' || typeof agentCtx.plugin !== 'function') return undefined
    const entry: SessionEntry = {
      agent,
      fiber: undefined,
      ctx: undefined,
      disposeTool: undefined,
      published: false,
      variantKey: undefined,
      maskDispose: undefined,
      masked: false,
      lastWarning: undefined,
    }
    entries.set(agent, entry)
    try {
      entry.fiber = agentCtx.plugin((child: any) => {
        child.inject(['tools'], (toolsCtx: any) => {
          // Cordis withdraws the previous injection's layer even when the
          // preset and policy stay the same.
          if (entry.ctx !== undefined && entry.ctx !== toolsCtx) forgetScope(entry)
          entry.lastWarning = undefined
          const activate = () => {
            entry.ctx = toolsCtx
            entry.lastWarning = undefined
            scheduleReconcile()
            return () => {
              if (entry.ctx === toolsCtx) {
                forgetScope(entry)
                scheduleReconcile()
              }
            }
          }
          if (typeof toolsCtx.effect === 'function') {
            toolsCtx.effect(activate, 'dsh-tool-gitbash: agent tool scope')
          } else {
            activate()
          }
        })
      })
    } catch (error) {
      entries.delete(agent)
      warn('could not attach agent ' + agentLabel(agent) + ': ' + errorMessage(error))
      return undefined
    }
    return entry
  }

  function detach(agent: any): void {
    if (agent === null || agent === undefined) return
    const entry = entries.get(agent)
    if (entry === undefined) return
    entries.delete(agent)
    const disposeTool = entry.disposeTool
    const maskDispose = entry.maskDispose
    const fiber = entry.fiber
    forgetScope(entry)
    const record: RetirementRecord = { timer: undefined, retire: () => {} }
    record.retire = () => {
      try {
        if (typeof maskDispose === 'function') maskDispose()
      } catch {
        // ignore teardown failures
      }
      try {
        if (typeof disposeTool === 'function') disposeTool()
      } catch {
        // ignore teardown failures
      }
      try {
        const result = fiber?.dispose?.()
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') result.catch(() => {})
      } catch {
        // ignore teardown failures
      }
    }
    // Leave the current append window before disposing registrations.
    record.timer = setImmediate(() => {
      retiring.delete(record)
      record.retire()
    })
    retiring.add(record)
    scheduleReconcile()
  }

  // ---- hiding layers -------------------------------------------------------

  function hiddenToolRefusal(exec: any): string | undefined {
    if (!hidePwsh || stopped) return undefined
    const name = exec?.name
    if (typeof name !== 'string' || !HIDDEN_SHELL_TOOLS.includes(name)) return undefined
    const entry = entries.get(exec.agent)
    if (entry === undefined || entry.masked !== true || entry.published !== true) return undefined
    return `The ${name} tool is hidden by dsh-tool-gitbash because the Git Bash bash tool is available for this session. Use the bash tool instead.`
  }

  try {
    const rootTools = getTools(ctx)
    if (typeof rootTools?.guard === 'function') {
      ctx.effect(() => rootTools.guard(hiddenToolRefusal), 'dsh-tool-gitbash: hidden official shell guard')
    }
  } catch (error) {
    warn('could not install the hidden shell guard: ' + errorMessage(error))
  }

  ctx.on('system-prompt/assemble', async (_assembly: any, context: any, next: any) => {
    const result = await next()
    if (!hidePwsh || stopped) return result
    const agent = context?.scope
    if (agent === undefined || agent === null) return result
    const entry = entries.get(agent)
    if (entry === undefined || entry.masked !== true || entry.published !== true) return result
    const sections = Array.isArray(result?.sections) ? result.sections : undefined
    if (sections === undefined) return result
    const hidden = new Set(HIDDEN_SHELL_SECTIONS)
    if (!sections.some((section: any) => hidden.has(section?.name))) return result
    return { ...result, sections: sections.filter((section: any) => !hidden.has(section?.name)) }
  })

  // ---- lifecycle -----------------------------------------------------------

  ctx.on('agent/created', async (payload: any) => {
    const agent = eventAgent(payload)
    const entry = attach(agent)
    if (entry === undefined) return
    try {
      await entry.fiber
    } catch (error) {
      warn('agent tool scope failed for agent ' + agentLabel(agent) + ': ' + errorMessage(error))
    }
    await scheduleReconcile()
  })

  ctx.on('agent/disposed', (payload: any) => {
    detach(eventAgent(payload))
  })

  ctx.on('session/event', (_session: any, event: any) => {
    const type = event?.type
    if (type === 'sandbox/mode' || type === 'agent-preset/selected' || type === 'turn/start') scheduleReconcile()
  })

  ctx.on('tools/change', () => {
    scheduleReconcile()
  })

  ctx.inject(['sandboxPolicy', 'subprocess'], (authorityCtx: any) => {
    ready = true
    scheduleReconcile()
    authorityCtx.effect(() => () => {
      ready = false
      scheduleReconcile()
    }, 'dsh-tool-gitbash: authority and subprocess services')
  })

  ctx.inject(['sandbox'], (sandboxCtx: any) => {
    scheduleReconcile()
    if (typeof sandboxCtx.effect === 'function') {
      sandboxCtx.effect(() => () => {
        scheduleReconcile()
      }, 'dsh-tool-gitbash: sandbox observer')
    }
  })

  if (config.enableRunInBackground !== false) {
    ctx.inject(['jobs'], (jobsCtx: any) => {
      scheduleReconcile()
      if (typeof jobsCtx.effect === 'function') {
        jobsCtx.effect(() => () => {
          scheduleReconcile()
        }, 'dsh-tool-gitbash: jobs observer')
      }
    })
  }

  ctx.inject(['agents'], (agentsCtx: any) => {
    let list: any[] = []
    try {
      list = agentsCtx.get?.('agents')?.list?.() ?? []
    } catch {
      list = []
    }
    for (const agent of [...list]) attach(agent)
    scheduleReconcile()
  })

  try {
    for (const agent of [...(ctx.get('agents')?.list?.() ?? [])]) attach(agent)
  } catch {
    // the agents service may not be loaded yet; the inject above observes it
  }

  ctx.effect(() => () => {
    stopped = true
    if (scheduled !== undefined) clearImmediate(scheduled)
    scheduled = undefined
    const done = settle
    settle = undefined
    pending = undefined
    done?.()
    for (const entry of [...entries.values()]) {
      try {
        if (typeof entry.maskDispose === 'function') entry.maskDispose()
      } catch {
        // ignore teardown failures
      }
      try {
        if (typeof entry.disposeTool === 'function') entry.disposeTool()
      } catch {
        // ignore teardown failures
      }
      try {
        const result = entry.fiber?.dispose?.()
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') result.catch(() => {})
      } catch {
        // ignore teardown failures
      }
      forgetScope(entry)
    }
    entries.clear()
    for (const record of [...retiring]) {
      retiring.delete(record)
      if (record.timer !== undefined) clearImmediate(record.timer)
      try {
        record.retire()
      } catch {
        // ignore teardown failures
      }
    }
  }, 'dsh-tool-gitbash: session bash layers')

  return {
    snapshot(): SessionBashSnapshot {
      const agents: SessionBashAgentSnapshot[] = []
      for (const entry of entries.values()) {
        agents.push({
          id: agentLabel(entry.agent),
          published: entry.published,
          masked: entry.masked,
          warning: entry.lastWarning ?? null,
        })
      }
      return { ready, hidePwsh, agents }
    },
  }
}