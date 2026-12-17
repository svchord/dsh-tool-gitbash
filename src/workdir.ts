/**
 * Workdir resolution for one session bash call.
 *
 * A relative workdir is anchored at the session workspace, never at the helper
 * process's own cwd. On a Windows-flavoured session (the workspace itself is a
 * drive-absolute or UNC path), POSIX-style absolute workdirs follow bash's own
 * spelling (`/d/repo` → `D:\repo`); a drive-less POSIX absolute (`/`, `/tmp/x`)
 * is refused because Windows would read it against the host process's current
 * drive. Drive-relative paths (`C:child`) are anchored only when the drive
 * matches the session workspace; otherwise they are refused.
 */
import path from 'node:path'

export class WorkdirError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkdirError'
  }
}

export interface WorkdirOptions {
  cwd?: string | undefined
}

function windowsFlavoured(cwd: unknown): cwd is string {
  return typeof cwd === 'string' && (/^[A-Za-z]:[\\/]/.test(cwd) || (cwd[0] === '\\' && cwd[1] === '\\'))
}

/**
 * @param raw - the `workdir` argument (may be omitted, "", or whitespace).
 * @param options - `cwd` is the authoritative absolute session workspace.
 * @returns the absolute workdir, or the session directory when omitted.
 */
export function sessionWorkdir(raw: unknown, { cwd }: WorkdirOptions = {}): string | undefined {
  const explicit = typeof raw === 'string' && raw.trim() === '' ? undefined : raw
  if (explicit === undefined || explicit === null) return cwd
  if (typeof explicit !== 'string') throw new WorkdirError('invalid workdir: expected a string')
  const win = windowsFlavoured(cwd)
  const p = win ? path.win32 : path.posix
  let candidate = explicit
  if (win && candidate.startsWith('/') && !candidate.startsWith('//')) {
    const driveForm = /^\/([A-Za-z])(?:\/(.*))?$/.exec(candidate)
    if (driveForm === null) {
      throw new WorkdirError('invalid workdir: ' + JSON.stringify(candidate)
        + ' starts with "/" but carries no usable drive letter; Windows would read it against the host process\'s current drive. '
        + 'Write it as "D:/path" or "/d/path", or cd to it inside the command.')
    }
    candidate = `${driveForm[1]!.toUpperCase()}:\\${(driveForm[2] ?? '').replaceAll('/', '\\')}`
  }
  const driveRooted = win && path.win32.parse(candidate).root === '\\'
  if (p.isAbsolute(candidate) && !driveRooted) return candidate
  if (typeof cwd !== 'string' || !p.isAbsolute(cwd) || (win && path.win32.parse(cwd).root === '\\')) {
    throw new WorkdirError('invalid workdir: resolving the relative path ' + JSON.stringify(candidate)
      + ' needs an absolute session workspace, but the session reported ' + JSON.stringify(cwd ?? null)
      + '; pass an absolute workdir instead.')
  }
  const drive = win ? /^([A-Za-z]):/.exec(candidate) : null
  if (drive !== null) {
    const sessionDrive = /^([A-Za-z]):/.exec(cwd)
    if (sessionDrive === null || sessionDrive[1]!.toLowerCase() !== drive[1]!.toLowerCase()) {
      throw new WorkdirError('invalid workdir: the drive-relative path ' + JSON.stringify(candidate)
        + ` names drive ${drive[1]!.toUpperCase()}:, but the session workspace is on `
        + `${sessionDrive === null ? 'no drive' : `${sessionDrive[1]!.toUpperCase()}:`}; `
        + 'write it as an absolute path instead of relying on another drive\'s current directory.')
    }
    return p.resolve(cwd, candidate.slice(2))
  }
  return p.resolve(cwd, candidate)
}