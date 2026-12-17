/**
 * dsh-tool-gitbash — host bundle entry.
 *
 * Registers a Windows `bash` tool backed by the machine's own Git Bash and,
 * while it is available for an agent, hides the official pwsh shell tools.
 * The tool mirrors the official bash tool's capabilities (background jobs,
 * timeout promotion, sandbox escalation approval).
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { createBashTool } from './bash-tool.ts'
import {
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  PLUGIN_NAME,
} from './constants.ts'
import { resolveGitBash } from './git-bash.ts'
import { mountSessionBash } from './session-manager.ts'

export const name = PLUGIN_NAME
export const inject = ['tools']

/** Configuration for the Git Bash tool plugin. */
export interface Config {
  /** Explicit Git Bash executable. Omit to scan PATH and well-known Git for Windows locations. */
  bashPath?: string
  /** Hide the official pwsh shell tools while Git Bash bash is available for an agent (default: true). */
  hidePwsh?: boolean
  /** Default per-command timeout in milliseconds. */
  defaultTimeoutMs?: number
  /** Upper bound for per-call timeout overrides in milliseconds. */
  maxTimeoutMs?: number
  /** Expose `run_in_background` while a job registry is composed (default: true). */
  enableRunInBackground?: boolean
  /** Keep a foreground command that reaches its timeout running as a background job (default: true). */
  promoteOnTimeout?: boolean
}

/** Runtime configuration schema for the Git Bash tool plugin. */
export const Config: z<Config> = z.object({
  bashPath: z.string().description('Explicit Git Bash executable path.'),
  hidePwsh: z.boolean().default(true).description('Hide the official pwsh shell tools while Git Bash bash is available.'),
  defaultTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TIMEOUT_MS).description('Default timeout in milliseconds.'),
  maxTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_MAX_TIMEOUT_MS).description('Maximum timeout in milliseconds.'),
  enableRunInBackground: z.boolean().default(true).description('Expose run_in_background while a job registry is composed.'),
  promoteOnTimeout: z.boolean().default(true).description('Keep timed-out foreground commands running as background jobs.'),
})

export function apply(ctx: Context, config: Config = {}): void {
  const bash = resolveGitBash({ bashPath: config.bashPath })
  if (bash.available !== true) {
    ctx.logger.warn('dsh-tool-gitbash: no Git Bash tool published — ' + bash.detail)
    return
  }
  try {
    const tool = createBashTool(ctx, { bash, config })
    mountSessionBash(ctx, { config, definitionFor: (capabilities: any) => tool.definitionFor(capabilities) })
    ctx.logger.info('dsh-tool-gitbash: Git Bash resolved (' + bash.source + '): ' + bash.file)
  } catch (error) {
    ctx.logger.warn('dsh-tool-gitbash: failed to mount the session bash tool: ' + (error instanceof Error ? error.message : String(error)))
  }
}