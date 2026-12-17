/**
 * Shared constants for the dsh-tool-gitbash plugin.
 */

export const PLUGIN_NAME = 'dsh-tool-gitbash'
export const BASH_TOOL_NAME = 'bash'

/**
 * Official host shell tools this plugin hides while its Git Bash `bash` tool is
 * available for the same agent. `bash` itself is intentionally absent: the
 * plugin's own tool has that name and shadows any inherited definition in the
 * same scope, while a deny on `bash` would also mask the plugin's own tool from
 * a descendant scope that inherits it.
 *
 * Shipped names: the Windows pwsh tools register as `pwsh` (both the normal and
 * the persistent tool), and some compositions may offer `pwsh_persistent` or
 * `bash_persistent`. A deny for a name that is not registered is harmless.
 */
export const HIDDEN_SHELL_TOOLS: readonly string[] = Object.freeze(['pwsh', 'pwsh_persistent', 'bash_persistent'])
export const HIDDEN_SHELL_SECTIONS: readonly string[] = Object.freeze(HIDDEN_SHELL_TOOLS.map(name => `tool:${name}`))

export const SANDBOX_MODES: readonly string[] = Object.freeze(['read-only', 'workspace-write', 'danger-full-access'])

export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_TIMEOUT_MS = 600_000
export const MAX_TIMEOUT_LIMIT = 2_147_483_647
export const GRACE_MS = 3_000
export const MAX_OUTPUT_BYTES = 64_000
export const MAX_SPILL_BYTES = 64 * 1024 * 1024

export const TOOL_ARGS: readonly string[] = Object.freeze([
  'description',
  'command',
  'timeoutMs',
  'workdir',
  'run_in_background',
  'sandbox_permissions',
  'justification',
])

/** Model-facing environment overrides; explicit DSH_* values win over these. */
export const ENV_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({
  NO_COLOR: '1',
  TERM: 'dumb',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  LC_MESSAGES: 'C',
})