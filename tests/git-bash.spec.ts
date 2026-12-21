import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  canonicalizeGitBashPath,
  composeGitBashPath,
  detectGitMsystem,
  executableNames,
  fromPath,
  gitBashProfile,
  gitBashWellKnown,
  gitInstallRoot,
  isForeignBashPath,
  isSpawnableFile,
  isWslBashLauncher,
  resolveGitBash,
  stripMatchingQuotes,
} from '../src/git-bash.ts'

const ENV = {
  SystemRoot: 'C:\\Windows',
  LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  USERPROFILE: 'C:\\Users\\me',
}

describe('Git Bash resolution', () => {
  it('isWslBashLauncher rejects the WSL launcher and Store alias, case-insensitively', () => {
    assert.equal(isWslBashLauncher('C:\\Windows\\System32\\bash.exe', ENV, 'win32'), true)
    assert.equal(isWslBashLauncher('c:/windows/system32/BASH.EXE', ENV, 'win32'), true)
    assert.equal(isWslBashLauncher('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe', ENV, 'win32'), true)
    assert.equal(isWslBashLauncher('C:\\Program Files\\Git\\bin\\bash.exe', ENV, 'win32'), false)
    assert.equal(isWslBashLauncher('C:\\Windows\\System32\\bash.exe', ENV, 'linux'), false)
  })

  it('fromPath skips WSL launchers, relative entries, and accepts quoted directories', () => {
    const files = new Set([
      'C:\\Windows\\System32\\bash.exe',
      'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe',
      'C:\\Program Files\\Git\\bin\\bash.exe',
    ])
    const isSpawnable = file => files.has(file)
    const result = fromPath({
      names: executableNames('win32'),
      pathValue: 'relative\\dir;"C:\\Windows\\System32";"C:\\Program Files\\Git\\bin"',
      env: ENV,
      platform: 'win32',
      isSpawnable,
    })
    assert.equal(result, 'C:\\Program Files\\Git\\bin\\bash.exe')
  })

  it('resolveGitBash prefers explicit config.bashPath', () => {
    const isSpawnable = file => file === 'D:\\Tools\\Git\\bin\\bash.exe'
    const result = resolveGitBash({ bashPath: '  D:\\Tools\\Git\\bin\\bash.exe  ', env: ENV, platform: 'win32', isSpawnable })
    assert.equal(result.available, true)
    assert.equal(result.source, 'config')
    assert.equal(result.file, 'D:\\Tools\\Git\\bin\\bash.exe')
  })

  it('resolveGitBash rejects relative or WSL config.bashPath and missing files', () => {
    const isSpawnable = () => true
    const relative = resolveGitBash({ bashPath: 'Git\\bin\\bash.exe', env: ENV, platform: 'win32', isSpawnable })
    assert.equal(relative.available, false)
    assert.equal(relative.source, 'config')

    const wsl = resolveGitBash({ bashPath: 'C:\\Windows\\System32\\bash.exe', env: ENV, platform: 'win32', isSpawnable })
    assert.equal(wsl.available, false)
    assert.match(wsl.detail, /WSL/)

    const missing = resolveGitBash({ bashPath: 'C:\\nope\\bash.exe', env: ENV, platform: 'win32', isSpawnable: () => false })
    assert.equal(missing.available, false)
    assert.match(missing.detail, /not an executable file/)
  })

  it('resolveGitBash scans PATH before well-known locations and skips WSL first', () => {
    const files = new Set([
      'C:\\Windows\\System32\\bash.exe',
      'D:\\PortableGit\\bin\\bash.exe',
      'C:\\Program Files\\Git\\bin\\bash.exe',
    ])
    const result = resolveGitBash({
      env: { ...ENV, PATH: 'C:\\Windows\\System32;D:\\PortableGit\\bin' },
      platform: 'win32',
      isSpawnable: file => files.has(file),
    })
    assert.equal(result.available, true)
    assert.equal(result.source, 'path')
    assert.equal(result.file, 'D:\\PortableGit\\bin\\bash.exe')
  })

  it('resolveGitBash falls back to well-known Git for Windows locations', () => {
    const files = new Set(['C:\\Program Files\\Git\\bin\\bash.exe'])
    const result = resolveGitBash({
      env: { ...ENV, PATH: 'C:\\Windows\\System32' },
      platform: 'win32',
      isSpawnable: file => files.has(file),
    })
    assert.equal(result.available, true)
    assert.equal(result.source, 'well-known')
    assert.equal(result.file, 'C:\\Program Files\\Git\\bin\\bash.exe')
    assert.ok(gitBashWellKnown({ env: ENV, platform: 'win32' }).includes('C:\\Program Files\\Git\\bin\\bash.exe'))
  })

  it('resolveGitBash reports unavailable on missing Git Bash and non-Windows platforms', () => {
    const missing = resolveGitBash({ env: { ...ENV, PATH: '' }, platform: 'win32', isSpawnable: () => false })
    assert.equal(missing.available, false)
    assert.equal(missing.source, 'missing')

    const unsupported = resolveGitBash({ env: ENV, platform: 'linux', isSpawnable: () => true })
    assert.equal(unsupported.available, false)
    assert.equal(unsupported.source, 'unsupported')
  })

  it('isSpawnableFile accepts files and rejects directories or missing paths', () => {
    assert.equal(isSpawnableFile(fileURLToPath(new URL('../package.json', import.meta.url))), true)
    assert.equal(isSpawnableFile(fileURLToPath(new URL('../lib', import.meta.url))), false)
    assert.equal(isSpawnableFile(fileURLToPath(new URL('../no-such-file', import.meta.url))), false)
    assert.equal(isSpawnableFile(''), false)
  })

  it('stripMatchingQuotes removes one matching quote pair and surrounding whitespace', () => {
    assert.equal(stripMatchingQuotes('  "C:\\Program Files\\Git\\bin\\bash.exe"  '), 'C:\\Program Files\\Git\\bin\\bash.exe')
    assert.equal(stripMatchingQuotes("'C:\\Git\\bash.exe'"), 'C:\\Git\\bash.exe')
    assert.equal(stripMatchingQuotes('C:\\Git\\bash.exe'), 'C:\\Git\\bash.exe')
    assert.equal(stripMatchingQuotes('""'), '')
  })

  it('canonicalizeGitBashPath normalizes the bin\\bash.exe launcher to usr\\bin\\bash.exe', () => {
    const root = 'C:\\Program Files\\Git'
    const files = new Set([`${root}\\bin\\bash.exe`, `${root}\\usr\\bin\\bash.exe`])
    assert.equal(canonicalizeGitBashPath(`${root}\\bin\\bash.exe`, file => files.has(file)), `${root}\\usr\\bin\\bash.exe`)
    assert.equal(canonicalizeGitBashPath(`${root}/bin/bash.exe`, file => files.has(file)), `${root}\\usr\\bin\\bash.exe`)
    // Runtime missing: keep the launcher the user pointed at.
    assert.equal(canonicalizeGitBashPath(`${root}\\bin\\bash.exe`, () => false), `${root}\\bin\\bash.exe`)
    // Already a runtime, or a shim outside the <root>\\bin layout: untouched.
    assert.equal(canonicalizeGitBashPath(`${root}\\usr\\bin\\bash.exe`, () => true), `${root}\\usr\\bin\\bash.exe`)
    const shim = 'C:\\Users\\me\\scoop\\shims\\bash.exe'
    assert.equal(canonicalizeGitBashPath(shim, () => true), shim)
  })

  it('gitInstallRoot and gitBashProfile derive the install root and MSYSTEM', () => {
    const root = 'C:\\Program Files\\Git'
    assert.equal(gitInstallRoot(`${root}\\usr\\bin\\bash.exe`), root)
    assert.equal(gitInstallRoot(`${root}\\bin\\bash.exe`), root)
    assert.equal(gitInstallRoot('C:\\Users\\me\\scoop\\shims\\bash.exe'), undefined)
    assert.equal(gitInstallRoot('C:\\Git\\bash.exe'), undefined)
    assert.deepEqual(gitBashProfile(`${root}\\usr\\bin\\bash.exe`, dir => dir === `${root}\\ucrt64\\bin`), { root, msystem: 'UCRT64' })
    assert.equal(gitBashProfile('C:\\Users\\me\\scoop\\shims\\bash.exe', () => true), undefined)
    assert.equal(gitBashProfile(`${root}\\usr\\bin\\bash.exe`, () => false), undefined)
  })

  it('detectGitMsystem prefers UCRT64, then MINGW64, then MINGW32', () => {
    const root = 'C:\\Program Files\\Git'
    assert.equal(detectGitMsystem(root, d => d === `${root}\\ucrt64\\bin` || d === `${root}\\mingw64\\bin`), 'UCRT64')
    assert.equal(detectGitMsystem(root, d => d === `${root}\\mingw64\\bin` || d === `${root}\\mingw32\\bin`), 'MINGW64')
    assert.equal(detectGitMsystem(root, d => d === `${root}\\mingw32\\bin`), 'MINGW32')
    assert.equal(detectGitMsystem(root, () => false), undefined)
  })

  it('composeGitBashPath prepends runtime dirs and isolates foreign bash families', () => {
    const root = 'C:\\Program Files\\Git'
    const profile = { root, msystem: 'UCRT64' }
    const dirs = new Set([`${root}\\ucrt64\\bin`, `${root}\\usr\\bin`, `${root}\\cmd`])
    const inherited = [
      `"${root}\\cmd"`,
      'C:\\Windows\\System32',
      'C:\\msys64\\usr\\bin',
      'D:\\Tools\\Git\\bin',
      `${root}\\mingw64\\bin`,
      'C:\\cygwin64\\bin',
      'c:\\windows\\system32',
      'relative\\dir',
      '',
    ].join(';')
    const path = composeGitBashPath(profile, inherited, d => dirs.has(d))
    assert.equal(path, [`${root}\\ucrt64\\bin`, `${root}\\usr\\bin`, `${root}\\cmd`, 'C:\\Windows\\System32'].join(';'))
    assert.equal(isForeignBashPath('C:\\msys64\\usr\\bin', root), true)
    assert.equal(isForeignBashPath('D:\\Tools\\Git\\bin', root), true)
    assert.equal(isForeignBashPath(`${root}\\ucrt64\\bin`, root), false)
    assert.equal(isForeignBashPath('C:\\Windows\\System32', root), false)
  })

  it('resolveGitBash normalizes a PATH-found launcher and carries the install profile', () => {
    const root = 'C:\\Program Files\\Git'
    const files = new Set([`${root}\\bin\\bash.exe`, `${root}\\usr\\bin\\bash.exe`])
    const dirs = new Set([`${root}\\ucrt64\\bin`, `${root}\\mingw64\\bin`, `${root}\\usr\\bin`, `${root}\\cmd`])
    const result = resolveGitBash({
      env: { ...ENV, PATH: `${root}\\bin;C:\\Windows\\System32` },
      platform: 'win32',
      isSpawnable: file => files.has(file),
      isDirectory: dir => dirs.has(dir),
    })
    assert.equal(result.available, true)
    assert.equal(result.source, 'path')
    assert.equal(result.file, `${root}\\usr\\bin\\bash.exe`)
    assert.equal(result.requestedFile, `${root}\\bin\\bash.exe`)
    if (result.available) assert.deepEqual(result.profile, { root, msystem: 'UCRT64' })
    assert.match(result.detail, /normalized from/)
  })

  it('resolveGitBash consults DSH_GIT_BASH_PATH then GIT_BASH below config.bashPath', () => {
    const files = new Set([
      'D:\\ConfigGit\\bin\\bash.exe',
      'D:\\ConfigGit\\usr\\bin\\bash.exe',
      'E:\\DshEnvGit\\usr\\bin\\bash.exe',
      'F:\\GitEnv\\usr\\bin\\bash.exe',
      'D:\\PathGit\\bin\\bash.exe',
    ])
    const env = {
      ...ENV,
      PATH: 'D:\\PathGit\\bin',
      DSH_GIT_BASH_PATH: '"E:\\DshEnvGit\\usr\\bin\\bash.exe"',
      GIT_BASH: 'F:\\GitEnv\\usr\\bin\\bash.exe',
    }
    const isSpawnable = file => files.has(file)

    const fromConfig = resolveGitBash({ bashPath: 'D:\\ConfigGit\\bin\\bash.exe', env, platform: 'win32', isSpawnable, isDirectory: () => false })
    assert.equal(fromConfig.available, true)
    assert.equal(fromConfig.source, 'config')
    assert.equal(fromConfig.file, 'D:\\ConfigGit\\usr\\bin\\bash.exe')

    const fromDshEnv = resolveGitBash({ env, platform: 'win32', isSpawnable, isDirectory: () => false })
    assert.equal(fromDshEnv.available, true)
    assert.equal(fromDshEnv.source, 'env')
    assert.equal(fromDshEnv.file, 'E:\\DshEnvGit\\usr\\bin\\bash.exe')
    assert.match(fromDshEnv.detail, /DSH_GIT_BASH_PATH/)

    const fromGitEnv = resolveGitBash({ env: { ...env, DSH_GIT_BASH_PATH: '  ' }, platform: 'win32', isSpawnable, isDirectory: () => false })
    assert.equal(fromGitEnv.available, true)
    assert.equal(fromGitEnv.source, 'env')
    assert.equal(fromGitEnv.file, 'F:\\GitEnv\\usr\\bin\\bash.exe')
    assert.match(fromGitEnv.detail, /GIT_BASH/)
  })

  it('resolveGitBash reports an invalid environment variable path instead of silently falling through', () => {
    const relative = resolveGitBash({
      env: { ...ENV, PATH: '', DSH_GIT_BASH_PATH: 'relative\\bash.exe' },
      platform: 'win32',
      isSpawnable: () => true,
    })
    assert.equal(relative.available, false)
    assert.equal(relative.source, 'env')
    assert.match(relative.detail, /DSH_GIT_BASH_PATH must be an absolute path/)

    const wsl = resolveGitBash({
      env: { ...ENV, PATH: '', GIT_BASH: 'C:\\Windows\\System32\\bash.exe' },
      platform: 'win32',
      isSpawnable: () => true,
    })
    assert.equal(wsl.available, false)
    assert.equal(wsl.source, 'env')
    assert.match(wsl.detail, /WSL/)

    const missing = resolveGitBash({
      env: { ...ENV, PATH: '', DSH_GIT_BASH_PATH: 'C:\\nope\\bash.exe' },
      platform: 'win32',
      isSpawnable: () => false,
    })
    assert.equal(missing.available, false)
    assert.equal(missing.source, 'env')
    assert.match(missing.detail, /not an executable file/)
  })
})
