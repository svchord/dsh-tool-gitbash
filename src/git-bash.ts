/**
 * Git Bash discovery for Windows.
 *
 * Pure and read-only: probes config.bashPath, PATH, and the conventional Git
 * for Windows install locations; never writes PATH, profiles, or the process cwd.
 * Windows path rules (`path.win32`) are used explicitly so the resolver can be
 * exercised in tests regardless of the host platform.
 */
import fs from 'node:fs'
import path from 'node:path'

export type EnvLike = Readonly<Record<string, string | undefined>>

/**
 * Whether a candidate names something this process can spawn. `lstat` is used
 * deliberately: a symlink is a valid executable even when its target is not
 * statable, a real directory never is, and any unexpected error answers false.
 */
export function isSpawnableFile(file: unknown): boolean {
  if (typeof file !== 'string' || file === '') return false
  try {
    const stat = fs.lstatSync(file)
    return stat.isFile() || stat.isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Windows ships the WSL distribution launcher as `bash.exe`
 * (`%SystemRoot%\System32\bash.exe`) plus the Store app-execution alias
 * (`%LOCALAPPDATA%\Microsoft\WindowsApps\bash.exe`). Neither is a POSIX shell
 * over the caller's filesystem, so neither may be selected as Git Bash.
 */
export function isWslBashLauncher(file: unknown, env: EnvLike = process.env, platform: string = process.platform): boolean {
  if (platform !== 'win32' || typeof file !== 'string' || file === '') return false
  const normalize = (value: string): string => path.win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase()
  const candidate = normalize(file)
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT
  if (typeof systemRoot === 'string' && systemRoot.trim() !== ''
    && candidate === normalize(path.win32.join(systemRoot, 'System32', 'bash.exe'))) return true
  const aliasRoot = env.LOCALAPPDATA ?? env.LocalAppData
  return typeof aliasRoot === 'string' && aliasRoot.trim() !== ''
    && candidate === normalize(path.win32.join(aliasRoot, 'Microsoft', 'WindowsApps', 'bash.exe'))
}

/** Executable names probed in PATH order. */
export function executableNames(platform: string = process.platform): string[] {
  return platform === 'win32' ? ['bash.exe', 'bash'] : ['bash']
}

export interface FromPathOptions {
  names?: readonly string[]
  pathValue?: string
  env?: EnvLike
  platform?: string
  isSpawnable?: (file: string) => boolean
}

/**
 * First existing, non-WSL executable found while walking a PATH-shaped string.
 * The walk is read-only and only consults the value handed to it.
 */
export function fromPath({
  names,
  pathValue,
  env = {},
  platform = process.platform,
  isSpawnable = isSpawnableFile,
}: FromPathOptions = {}): string | undefined {
  if (typeof pathValue !== 'string' || pathValue.trim() === '') return undefined
  const probeNames = names ?? executableNames(platform)
  for (const entry of pathValue.split(path.win32.delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1')
    if (directory === '' || !path.win32.isAbsolute(directory)) continue
    for (const name of probeNames) {
      const file = path.win32.join(directory, name)
      if (!isSpawnable(file)) continue
      if (isWslBashLauncher(file, env, platform)) continue
      return file
    }
  }
  return undefined
}

export interface WellKnownOptions {
  env?: EnvLike
  platform?: string
}

/**
 * Conventional Git for Windows (and MSYS-compatible) install locations, in
 * preference order. `%SystemRoot%\System32\bash.exe` is deliberately absent:
 * that is the WSL launcher, not Git Bash.
 */
export function gitBashWellKnown({ env = {}, platform = process.platform }: WellKnownOptions = {}): string[] {
  if (platform !== 'win32') return []
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files'
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const localAppData = env.LOCALAPPDATA ?? env.LocalAppData ?? ''
  const userProfile = env.USERPROFILE ?? ''
  const candidates = [
    path.win32.join(programFiles, 'Git', 'bin', 'bash.exe'),
    path.win32.join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'),
    path.win32.join(programFilesX86, 'Git', 'bin', 'bash.exe'),
    localAppData === '' ? '' : path.win32.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'),
    userProfile === '' ? '' : path.win32.join(userProfile, 'scoop', 'shims', 'bash.exe'),
    userProfile === '' ? '' : path.win32.join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'),
    'C:\\ProgramData\\chocolatey\\bin\\bash.exe',
    'C:\\tools\\msys64\\usr\\bin\\bash.exe',
    'C:\\msys64\\usr\\bin\\bash.exe',
  ]
  return candidates.filter(file => file !== '')
}

export interface ResolveGitBashOptions {
  bashPath?: string
  env?: EnvLike
  platform?: string
  isSpawnable?: (file: string) => boolean
}

export type ResolveGitBashResult =
  | { available: true; source: 'config' | 'path' | 'well-known'; file: string; detail: string }
  | { available: false; source: 'config' | 'unsupported' | 'missing'; detail: string }

/**
 * Resolve the Git Bash executable.
 *
 * Order: explicit `bashPath` (must be a spawnable file and not the WSL
 * launcher) → PATH scan (`bash.exe`, `bash`, skipping WSL launchers) → the
 * well-known Git for Windows locations. Never throws.
 */
export function resolveGitBash({
  bashPath,
  env = process.env,
  platform = process.platform,
  isSpawnable = isSpawnableFile,
}: ResolveGitBashOptions = {}): ResolveGitBashResult {
  if (platform !== 'win32') {
    return { available: false, source: 'unsupported', detail: `dsh-tool-gitbash only supports Windows (Git for Windows); platform is ${platform}.` }
  }
  if (typeof bashPath === 'string' && bashPath.trim() !== '') {
    const raw = bashPath.trim()
    if (!path.win32.isAbsolute(raw)) {
      return { available: false, source: 'config', detail: `config.bashPath must be an absolute path: ${raw}` }
    }
    const file = path.win32.normalize(raw)
    if (isWslBashLauncher(file, env, platform)) {
      return { available: false, source: 'config', detail: `config.bashPath points at the WSL launcher (${file}), not Git Bash.` }
    }
    if (!isSpawnable(file)) {
      return { available: false, source: 'config', detail: `config.bashPath is not an executable file: ${file}` }
    }
    return { available: true, source: 'config', file, detail: `using config.bashPath: ${file}` }
  }
  const names = executableNames(platform)
  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  const found = fromPath({ names, pathValue, env, platform, isSpawnable })
  if (found !== undefined) {
    return { available: true, source: 'path', file: found, detail: `found Bash on PATH: ${found}` }
  }
  for (const candidate of gitBashWellKnown({ env, platform })) {
    if (!isSpawnable(candidate)) continue
    if (isWslBashLauncher(candidate, env, platform)) continue
    return { available: true, source: 'well-known', file: candidate, detail: `found Git Bash at ${candidate}` }
  }
  return {
    available: false,
    source: 'missing',
    detail: 'no Git Bash was found on PATH or in the well-known Git for Windows locations (install Git for Windows or set config.bashPath).',
  }
}