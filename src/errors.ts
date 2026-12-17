/**
 * Local equivalents of the host error classes the official bash tool relies on.
 * The plugin deliberately has no runtime imports from `@deepseek-ai/*`, so the
 * shapes and messages are reproduced here to keep model-facing behavior and
 * error codes in parity with the official tool.
 */

export class ToolArgsError extends Error {
  readonly code = 'INVALID_ARGS'
  readonly violations: string[]

  constructor(violations: unknown) {
    const list = Array.isArray(violations) ? violations.map(String) : [String(violations)]
    super(`invalid arguments: ${list.join('; ')}`)
    this.name = 'ToolArgsError'
    this.violations = list
  }
}

export class ToolContextUnavailableError extends Error {
  readonly code = 'TOOL_CONTEXT_UNAVAILABLE'

  constructor(message: string) {
    super(message)
    this.name = 'ToolContextUnavailableError'
  }
}

export class SandboxEscalationError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'SandboxEscalationError'
    this.code = code
  }
}

export class SandboxUnavailableError extends Error {
  readonly code = 'SANDBOX_UNAVAILABLE'

  constructor(mode: string, detail?: string) {
    const base = `sandbox mode "${mode}" is requested but no sandbox backend is usable on this host; refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing kernel (Linux), ensure sandbox-exec is usable (macOS), or ensure the ACL restricted-token runner can start (Windows) — otherwise switch the consumer to danger-full-access.`
    super(detail ? `${base} Runner failure: ${detail}` : base)
    this.name = 'SandboxUnavailableError'
  }
}

export class SubprocessError extends Error {
  readonly code: string

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SubprocessError'
    this.code = code
  }
}

export type CodedError = Error & { code: string }

export function toolAbortedError(): CodedError {
  const error = new Error('tool call aborted') as CodedError
  error.name = 'AbortError'
  error.code = 'TOOL_ABORTED'
  return error
}

/** Mirror `@deepseek-ai/dsh-subprocess`'s spawn failure classification. */
export function subprocessSpawnFailure(error: unknown, program: string): unknown {
  if (!(error instanceof Error)) return error
  if (error.name === 'SubprocessError' || error.name === 'SandboxUnavailableError' || error.name === 'ToolArgsError' || error.name === 'SandboxEscalationError') return error
  const errno = (error as NodeJS.ErrnoException).code
  if (typeof errno !== 'string') return error
  const detail = error.message
  if (errno === 'ENOENT') {
    return new SubprocessError(
      `cannot start ${JSON.stringify(program)}: the program or the working directory does not exist (${detail})`,
      'SUBPROCESS_SPAWN_NOT_FOUND',
      { cause: error },
    )
  }
  return new SubprocessError(`cannot start ${JSON.stringify(program)}: ${detail}`, 'SUBPROCESS_SPAWN_FAILED', { cause: error })
}