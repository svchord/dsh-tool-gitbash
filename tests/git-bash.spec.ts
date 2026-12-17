import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  executableNames,
  fromPath,
  gitBashWellKnown,
  isSpawnableFile,
  isWslBashLauncher,
  resolveGitBash,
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
})
