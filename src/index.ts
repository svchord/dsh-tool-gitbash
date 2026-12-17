/**
 * dsh-tool-gitbash — host bundle entry.
 *
 * Registers a Windows `bash` tool backed by the machine's own Git Bash and,
 * while it is available for an agent, hides the official pwsh shell tools.
 * The tool mirrors the official bash tool's capabilities (background jobs,
 * timeout promotion, sandbox escalation approval). No shell payload is
 * bundled and no niubash runtime is used.
 */
import { createBashTool } from './bash-tool.js'
import {
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_LIMIT,
  PLUGIN_NAME,
} from './constants.js'
import { resolveGitBash } from './git-bash.js'
import { mountSessionBash } from './session-manager.js'

export const name = PLUGIN_NAME

export * from './constants.js'
export * from './errors.js'
export * from './workdir.js'
export * from './git-bash.js'
export * from './execution.js'
export * from './executor.js'
export * from './bash-tool.js'
export * from './session-manager.js'

function normalizeTimeout(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return Math.min(Math.max(1, Math.floor(value)), MAX_TIMEOUT_LIMIT)
}

export interface GitBashPluginConfig {
  bashPath: string | undefined
  hidePwsh: boolean
  defaultTimeoutMs: number
  maxTimeoutMs: number
  enableRunInBackground: boolean
  promoteOnTimeout: boolean
}

export function normalizeConfig(input: unknown): GitBashPluginConfig {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {}
  const defaultTimeoutMs = normalizeTimeout(source.defaultTimeoutMs, DEFAULT_TIMEOUT_MS)
  const maxTimeoutMs = Math.max(defaultTimeoutMs, normalizeTimeout(source.maxTimeoutMs, DEFAULT_MAX_TIMEOUT_MS))
  return {
    bashPath: typeof source.bashPath === 'string' && source.bashPath.trim() !== '' ? source.bashPath.trim() : undefined,
    hidePwsh: source.hidePwsh !== false,
    defaultTimeoutMs,
    maxTimeoutMs,
    enableRunInBackground: source.enableRunInBackground !== false,
    promoteOnTimeout: source.promoteOnTimeout !== false,
  }
}

export function apply(ctx: any, input: unknown = {}): void {
  const config = normalizeConfig(input)
  const bash = resolveGitBash({ bashPath: config.bashPath })
  if (bash.available !== true) {
    ctx.logger?.warn?.('dsh-tool-gitbash: no Git Bash tool published — ' + bash.detail)
    return
  }
  ctx.inject(['tools'], (inner: any) => {
    try {
      const tool = createBashTool(inner, { bash, config })
      mountSessionBash(inner, { config, definitionFor: (capabilities: any) => tool.definitionFor(capabilities) })
      ctx.logger?.info?.('dsh-tool-gitbash: Git Bash resolved (' + bash.source + '): ' + bash.file)
    } catch (error) {
      ctx.logger?.warn?.('dsh-tool-gitbash: failed to mount the session bash tool: ' + (error instanceof Error ? error.message : String(error)))
    }
  })
}