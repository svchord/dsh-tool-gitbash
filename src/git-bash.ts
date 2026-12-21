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
    path.win32.join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'),
    path.win32.join(programFiles, 'Git', 'bin', 'bash.exe'),
    path.win32.join(programFilesX86, 'Git', 'usr', 'bin', 'bash.exe'),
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

/**
 * Strip one matching pair of single or double quotes and surrounding
 * whitespace from a configured path value.
 */
export function stripMatchingQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length < 2) return trimmed
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) return trimmed.slice(1, -1).trim()
  return trimmed
}

/** Whether `directory` is an existing directory; any error answers false. */
export function isDirectory(directory: unknown): boolean {
  if (typeof directory !== 'string' || directory === '') return false
  try {
    return fs.statSync(directory).isDirectory()
  } catch {
    return false
  }
}

export interface GitBashProfile {
  /** Git for Windows install root, e.g. `C:\Program Files\Git`. */
  root: string
  /** MSYSTEM of the selected runtime: UCRT64 (Git 2.56+), MINGW64, or MINGW32. */
  msystem: string
}

/**
 * Git for Windows ships two `bash.exe` files: `<root>\bin\bash.exe` is a
 * launcher that resets `MSYSTEM` and PATH from the installation (Git 2.56 uses
 * UCRT64), while `<root>\usr\bin\bash.exe` honors the environment composed for
 * it. Normalize the launcher path to the runtime when the runtime exists.
 */
export function canonicalizeGitBashPath(file: string, isSpawnable: (file: string) => boolean = isSpawnableFile): string {
  const normalized = path.win32.normalize(file)
  const key = normalized.toLowerCase()
  if (key.endsWith('\\usr\\bin\\bash.exe')) return normalized
  if (!key.endsWith('\\bin\\bash.exe')) return normalized
  const root = path.win32.dirname(path.win32.dirname(normalized))
  const runtime = path.win32.join(root, 'usr', 'bin', 'bash.exe')
  return isSpawnable(runtime) ? runtime : normalized
}

/**
 * Install root of a `<root>\usr\bin\bash.exe` or `<root>\bin\bash.exe` layout;
 * undefined for shims (`scoop\shims\bash.exe`) and unknown layouts.
 */
export function gitInstallRoot(file: string): string | undefined {
  const normalized = path.win32.normalize(file)
  const key = normalized.toLowerCase()
  if (key.endsWith('\\usr\\bin\\bash.exe')) {
    return path.win32.dirname(path.win32.dirname(path.win32.dirname(normalized)))
  }
  if (key.endsWith('\\bin\\bash.exe')) return path.win32.dirname(path.win32.dirname(normalized))
  return undefined
}

const MSYSTEM_ENVIRONMENTS: readonly { readonly dir: string; readonly msystem: string }[] = Object.freeze([
  { dir: 'ucrt64', msystem: 'UCRT64' },
  { dir: 'mingw64', msystem: 'MINGW64' },
  { dir: 'mingw32', msystem: 'MINGW32' },
])

/** MSYSTEM of the runtime shipped under a Git for Windows root, if one is present. */
export function detectGitMsystem(root: string, isDir: (dir: string) => boolean = isDirectory): string | undefined {
  for (const environment of MSYSTEM_ENVIRONMENTS) {
    if (isDir(path.win32.join(root, environment.dir, 'bin'))) return environment.msystem
  }
  return undefined
}

/** Profile of a Git for Windows runtime, or undefined when the install root or runtime is unknown. */
export function gitBashProfile(file: string, isDir: (dir: string) => boolean = isDirectory): GitBashProfile | undefined {
  const root = gitInstallRoot(file)
  if (root === undefined) return undefined
  const msystem = detectGitMsystem(root, isDir)
  return msystem === undefined ? undefined : { root, msystem }
}

function pathKey(entry: string): string {
  return path.win32.normalize(entry).replace(/[\\]+$/, '').toLowerCase()
}

function underRoot(entry: string, root: string): boolean {
  const key = pathKey(entry)
  const base = pathKey(root)
  return key === base || key.startsWith(`${base}\\`)
}

/**
 * PATH entries belonging to another bash installation: MSYS2, Cygwin, or a
 * different Git for Windows root. Mixing Git's `usr\bin` with MSYS2 silently
 * swaps DLLs and tools, so the selected profile must own the whole bash PATH.
 */
const FOREIGN_BASH_FAMILY = /[\\/](?:msys64|msys32|cygwin|cygwin64|cygwin32)(?:[\\/]|$)|[\\/]git[\\/](?:cmd|bin|usr[\\/]bin|ucrt64[\\/]bin|mingw64[\\/]bin|mingw32[\\/]bin|clang64[\\/]bin|clangarm64[\\/]bin)(?:[\\/]|$)/i

/** True when a PATH entry belongs to a bash family other than the selected root. */
export function isForeignBashPath(entry: string, root: string): boolean {
  if (underRoot(entry, root)) return false
  return FOREIGN_BASH_FAMILY.test(entry.replaceAll('/', '\\'))
}

/** Directories the selected Git Bash runtime needs in front of the inherited PATH. */
export function gitBashPathEntries(profile: GitBashProfile, isDir: (dir: string) => boolean = isDirectory): string[] {
  const entries: string[] = []
  const environmentBin = path.win32.join(profile.root, profile.msystem.toLowerCase(), 'bin')
  if (isDir(environmentBin)) entries.push(environmentBin)
  entries.push(path.win32.join(profile.root, 'usr', 'bin'))
  const cmd = path.win32.join(profile.root, 'cmd')
  if (isDir(cmd)) entries.push(cmd)
  return entries
}

/**
 * Compose the child PATH for a Git for Windows profile: the profile's own
 * runtime directories first, then the inherited entries minus anything under
 * the selected root (already ordered above) or belonging to another bash
 * family. Deduplicated case-insensitively; quotes around entries are stripped.
 */
export function composeGitBashPath(
  profile: GitBashProfile,
  inheritedPath: string | undefined,
  isDir: (dir: string) => boolean = isDirectory,
): string {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (entry: string): void => {
    const key = pathKey(entry)
    if (seen.has(key)) return
    seen.add(key)
    out.push(entry)
  }
  for (const entry of gitBashPathEntries(profile, isDir)) add(entry)
  for (const raw of (inheritedPath ?? '').split(path.win32.delimiter)) {
    const entry = stripMatchingQuotes(raw)
    if (entry === '' || !path.win32.isAbsolute(entry)) continue
    if (underRoot(entry, profile.root) || isForeignBashPath(entry, profile.root)) continue
    add(entry)
  }
  return out.join(path.win32.delimiter)
}

/** Environment variables consulted, in order, when `config.bashPath` is unset. */
export const BASH_PATH_ENV_VARS: readonly string[] = Object.freeze(['DSH_GIT_BASH_PATH', 'GIT_BASH'])

export interface ResolveGitBashOptions {
  bashPath?: string
  env?: EnvLike
  platform?: string
  isSpawnable?: (file: string) => boolean
  isDirectory?: (dir: string) => boolean
}

export type ResolveGitBashResult =
  | {
    available: true
    source: 'config' | 'env' | 'path' | 'well-known'
    file: string
    /** The user-supplied path before normalizing `bin\bash.exe` to `usr\bin\bash.exe`, when it changed. */
    requestedFile?: string
    profile?: GitBashProfile
    detail: string
  }
  | { available: false; source: 'config' | 'env' | 'unsupported' | 'missing'; detail: string }

/**
 * Resolve the Git Bash executable.
 *
 * Order: explicit `bashPath` → `DSH_GIT_BASH_PATH` / `GIT_BASH` → PATH scan
 * (`bash.exe`, `bash`, skipping WSL launchers) → the well-known Git for Windows
 * locations. Every candidate must be an absolute spawnable file and must not
 * be the WSL launcher. A `<root>\bin\bash.exe` launcher is normalized to
 * `<root>\usr\bin\bash.exe` when the runtime exists, and the result carries the
 * install profile (root + MSYSTEM) used to compose the child environment.
 * Never throws.
 */
export function resolveGitBash({
  bashPath,
  env = process.env,
  platform = process.platform,
  isSpawnable = isSpawnableFile,
  isDirectory: isDir = isDirectory,
}: ResolveGitBashOptions = {}): ResolveGitBashResult {
  if (platform !== 'win32') {
    return { available: false, source: 'unsupported', detail: `dsh-tool-gitbash only supports Windows (Git for Windows); platform is ${platform}.` }
  }
  const accept = (input: string, source: 'config' | 'env' | 'path' | 'well-known', prefix: string): ResolveGitBashResult => {
    const normalized = path.win32.normalize(input)
    const file = canonicalizeGitBashPath(normalized, isSpawnable)
    const profile = gitBashProfile(file, isDir)
    const normalizedNote = file !== normalized ? ` (normalized from ${normalized})` : ''
    return {
      available: true,
      source,
      file,
      ...(file !== normalized ? { requestedFile: normalized } : {}),
      ...(profile !== undefined ? { profile } : {}),
      detail: `${prefix}: ${file}${normalizedNote}`,
    }
  }
  const explicit = (rawValue: string, source: 'config' | 'env', label: string): ResolveGitBashResult => {
    const raw = stripMatchingQuotes(rawValue)
    if (!path.win32.isAbsolute(raw)) {
      return { available: false, source, detail: `${label} must be an absolute path: ${raw}` }
    }
    const file = path.win32.normalize(raw)
    if (isWslBashLauncher(file, env, platform)) {
      return { available: false, source, detail: `${label} points at the WSL launcher (${file}), not Git Bash.` }
    }
    if (!isSpawnable(file)) {
      return { available: false, source, detail: `${label} is not an executable file: ${file}` }
    }
    return accept(file, source, source === 'config' ? 'using config.bashPath' : `using ${label}`)
  }
  if (typeof bashPath === 'string' && stripMatchingQuotes(bashPath) !== '') {
    return explicit(bashPath, 'config', 'config.bashPath')
  }
  if (typeof bashPath === 'string') {
    // Whitespace-only config falls through to the environment variables and discovery.
  }
  for (const variable of BASH_PATH_ENV_VARS) {
    const value = env[variable]
    if (typeof value !== 'string' || stripMatchingQuotes(value) === '') continue
    return explicit(value, 'env', variable)
  }
  const names = executableNames(platform)
  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  const found = fromPath({ names, pathValue, env, platform, isSpawnable })
  if (found !== undefined) {
    return accept(found, 'path', 'found Bash on PATH')
  }
  for (const candidate of gitBashWellKnown({ env, platform })) {
    if (!isSpawnable(candidate)) continue
    if (isWslBashLauncher(candidate, env, platform)) continue
    return accept(candidate, 'well-known', 'found Git Bash')
  }
  return {
    available: false,
    source: 'missing',
    detail: 'no Git Bash was found on PATH or in the well-known Git for Windows locations (install Git for Windows, set DSH_GIT_BASH_PATH / GIT_BASH, or set config.bashPath).',
  }
}