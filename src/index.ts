/**
 * dsh-tool-gitbash — host bundle entry.
 *
 * Registers a Windows `bash` tool backed by the machine's own Git Bash and,
 * while it is available for an agent, hides the official pwsh shell tools.
 * The tool mirrors the official bash tool's capabilities (background jobs,
 * timeout promotion, sandbox escalation approval). The same plugin serves the
 * bundle settings card: a diagnostics snapshot, two probes, and the live
 * configuration fields.
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { createBashTool } from './bash-tool.ts'
import { configValues } from './config.ts'
import {
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  PLUGIN_NAME,
} from './constants.ts'
import type { DiagnosticsRuntime } from './diagnostics.ts'
import { errorMessage } from './execution.ts'
import { resolveGitBash } from './git-bash.ts'
import { mountSessionBash } from './session-manager.ts'
import { registerDiagnosticsRoutes } from './settings-route.ts'

export const name = PLUGIN_NAME
export const inject = ['tools']

/**
 * Configuration for the Git Bash tool plugin. Every field is volatile so the
 * bundle settings card can change it without unloading the plugin; the plugin
 * restarts its own fiber on `loader/volatile-update` to rebuild from the new
 * values.
 */
export interface Config {
  /** Explicit Git Bash executable. Empty scans DSH_GIT_BASH_PATH / GIT_BASH, PATH, then well-known Git for Windows locations. */
  bashPath: Volatile<string>
  /** Hide the official pwsh shell tools while Git Bash bash is available for an agent (default: true). */
  hidePwsh: Volatile<boolean>
  /** Default per-command timeout in milliseconds. */
  defaultTimeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides in milliseconds. */
  maxTimeoutMs: Volatile<number>
  /** Expose `run_in_background` while a job registry is composed (default: true). */
  enableRunInBackground: Volatile<boolean>
  /** Keep a foreground command that reaches its timeout running as a background job (default: true). */
  promoteOnTimeout: Volatile<boolean>
}

/** Runtime configuration schema for the Git Bash tool plugin. */
export const Config = z.object({
  bashPath: z.string().default('').description('Explicit Git Bash executable path. Empty uses DSH_GIT_BASH_PATH / GIT_BASH, PATH, and well-known Git for Windows locations.').volatile(),
  hidePwsh: z.boolean().default(true).description('Hide the official pwsh shell tools while Git Bash bash is available.').volatile(),
  defaultTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TIMEOUT_MS).description('Default timeout in milliseconds.').volatile(),
  maxTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_MAX_TIMEOUT_MS).description('Maximum timeout in milliseconds.').volatile(),
  enableRunInBackground: z.boolean().default(true).description('Expose run_in_background while a job registry is composed.').volatile(),
  promoteOnTimeout: z.boolean().default(true).description('Keep timed-out foreground commands running as background jobs.').volatile(),
})

export function apply(ctx: Context, config: Config): void {
  const values = configValues(config)
  const bash = resolveGitBash({ bashPath: values.bashPath })
  const runtime: DiagnosticsRuntime = {
    resolved: bash,
    config: values,
    mounted: false,
    error: null,
    session: undefined,
  }
  if (bash.available === true) {
    try {
      const tool = createBashTool(ctx, { bash, config: values })
      runtime.session = mountSessionBash(ctx, { config: values, definitionFor: (capabilities: any) => tool.definitionFor(capabilities) })
      runtime.mounted = true
      ctx.logger.info('dsh-tool-gitbash: Git Bash resolved (' + bash.source + '): ' + bash.file)
    } catch (error) {
      runtime.error = errorMessage(error)
      ctx.logger.warn('dsh-tool-gitbash: failed to mount the session bash tool: ' + runtime.error)
    }
  } else {
    ctx.logger.warn('dsh-tool-gitbash: no Git Bash tool published — ' + bash.detail)
  }

  // The bundle settings card replaces the auto-generated settings page for this plugin.
  ctx.inject(['settings'], (scope: any) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber), 'dsh-tool-gitbash: settings page policy')
  })

  ctx.inject(['connection'], (scope: any) => {
    scope.effect(() => registerDiagnosticsRoutes(scope.connection, ctx, runtime), 'dsh-tool-gitbash: diagnostics routes')
  })

  // Volatile fields are committed in place by the loader; a restart rebuilds the
  // tool definition, pwsh masks and route snapshot from the new values.
  ctx.on('loader/volatile-update', () => {
    void Promise.resolve(ctx.fiber.restart()).catch((error: unknown) => {
      ctx.logger.warn('dsh-tool-gitbash: could not restart after a configuration change: ' + errorMessage(error))
    })
  })
}