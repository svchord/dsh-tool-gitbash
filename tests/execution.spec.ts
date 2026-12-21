import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { classifyRunnerFailure, isRunnerSpawnFailure, matchesSignature as matchesDenial } from '@deepseek-ai/dsh-sandbox'
import {
  adaptElectronRunner,
  collectStream,
  gitBashProfileEnv,
  normalizeExitOutcome,
  sameAuthority,
  shellEnvOverrides,
} from '../src/execution.ts'

describe('execution helpers', () => {
  it('shellEnvOverrides returns only terminal overrides plus explicit shell env', () => {
    const env = shellEnvOverrides({ PATH: 'C:\\Windows', SECRET_KEY: 'x' }, { DSH_SESSION_ID: 's1' })
    assert.equal(env.NO_COLOR, '1')
    assert.equal(env.TERM, 'dumb')
    assert.equal(env.PAGER, 'cat')
    assert.equal(env.GIT_PAGER, 'cat')
    assert.equal(env.LC_MESSAGES, 'C')
    assert.equal(env.DSH_SESSION_ID, 's1')
    assert.equal(env.PATH, undefined)
    assert.equal(env.SECRET_KEY, undefined)
  })

  it('shellEnvOverrides neutralizes ambient LC_ALL and carries encoding to LC_CTYPE', () => {
    const env = shellEnvOverrides({ LC_ALL: 'zh_CN.UTF-8' }, {})
    assert.equal(env.LC_ALL, '')
    assert.equal(env.LC_CTYPE, 'zh_CN.UTF-8')

    const explicitCtype = shellEnvOverrides({ LC_ALL: 'zh_CN.UTF-8', LC_CTYPE: 'en_US.UTF-8' }, {})
    assert.equal(explicitCtype.LC_ALL, '')
    assert.equal(explicitCtype.LC_CTYPE, undefined)

    const explicit = shellEnvOverrides({}, { LC_ALL: 'ja_JP.UTF-8' })
    assert.equal(explicit.LC_ALL, '')
    assert.equal(explicit.LC_CTYPE, 'ja_JP.UTF-8')
  })

  it('shellEnvOverrides tombstones inherited PWD/OLDPWD unless explicitly provided', () => {
    const env = shellEnvOverrides({ PWD: 'C:\\Windows', OLDPWD: 'C:\\' }, {})
    assert.equal('PWD' in env, true)
    assert.equal(env.PWD, undefined)
    assert.equal('OLDPWD' in env, true)
    assert.equal(env.OLDPWD, undefined)

    const explicit = shellEnvOverrides({ PWD: 'C:\\Windows' }, { PWD: '/explicit', OLDPWD: '/old' })
    assert.equal(explicit.PWD, '/explicit')
    assert.equal(explicit.OLDPWD, '/old')
  })

  it('gitBashProfileEnv sets MSYSTEM and an isolated PATH only for a known profile', () => {
    const root = 'C:\\Program Files\\Git'
    const profile = { root, msystem: 'UCRT64' }
    const dirs = new Set([`${root}\\ucrt64\\bin`, `${root}\\usr\\bin`, `${root}\\cmd`])
    const env = gitBashProfileEnv(profile, `C:\\Windows\\System32;C:\\msys64\\usr\\bin;${root}\\cmd`, d => dirs.has(d))
    assert.equal(env.MSYSTEM, 'UCRT64')
    assert.equal(env.PATH, [`${root}\\ucrt64\\bin`, `${root}\\usr\\bin`, `${root}\\cmd`, 'C:\\Windows\\System32'].join(';'))
    assert.deepEqual(gitBashProfileEnv(undefined, 'C:\\Windows\\System32', () => false), {})
  })

  it('normalizeExitOutcome decodes the MSYS signalNumber << 8 exit encoding on win32', () => {
    assert.deepEqual(normalizeExitOutcome(3840, null, 'win32'), { exitCode: null, signal: 'SIGTERM' })
    assert.deepEqual(normalizeExitOutcome(2304, null, 'win32'), { exitCode: null, signal: 'SIGKILL' })
    assert.deepEqual(normalizeExitOutcome(143, null, 'win32'), { exitCode: 143, signal: null })
    assert.deepEqual(normalizeExitOutcome(3, null, 'win32'), { exitCode: 3, signal: null })
    assert.deepEqual(normalizeExitOutcome(0, null, 'win32'), { exitCode: 0, signal: null })
    assert.deepEqual(normalizeExitOutcome(null, null, 'win32'), { exitCode: null, signal: null })
    assert.deepEqual(normalizeExitOutcome(3840, 'SIGTERM', 'win32'), { exitCode: 3840, signal: 'SIGTERM' })
    assert.deepEqual(normalizeExitOutcome(3840, null, 'linux'), { exitCode: 3840, signal: null })
  })

  it('adaptElectronRunner enables ELECTRON_RUN_AS_NODE when Electron is the runner program', () => {
    const processObject = { versions: { electron: '39.0.0' }, platform: 'win32', execPath: 'C:\\DSH\\DeepSeek Harness.exe' }
    const adapted = adaptElectronRunner(
      ['c:\\dsh\\deepseek harness.exe', '--confine', 'x'],
      { PATH: 'x', electron_run_as_node: '0', Electron_Run_As_Node: '0' },
      { processObject },
    )
    assert.deepEqual(adapted.argv, ['c:\\dsh\\deepseek harness.exe', '--confine', 'x'])
    assert.deepEqual(Object.keys(adapted.env).filter(key => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'), ['ELECTRON_RUN_AS_NODE'])
    assert.equal(adapted.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(adapted.env.PATH, 'x')
  })

  it('adaptElectronRunner leaves non-Electron or non-matching runners untouched', () => {
    const argv = ['C:\\Program Files\\Git\\bin\\bash.exe', '-c', 'echo hi']
    const env = { PATH: 'x' }
    const plain = adaptElectronRunner(argv, env, { processObject: { versions: {}, platform: 'win32', execPath: 'node.exe' } })
    assert.equal(plain.env, env)
    const core = adaptElectronRunner(argv, env, { processObject: { versions: { electron: '1' }, platform: 'win32', execPath: 'C:\\app.exe' } })
    assert.equal(core.env, env)
    assert.deepEqual(core.argv, argv)
  })

  it('collectStream preserves text, truncation and spillPath', () => {
    assert.deepEqual(collectStream({ readFrom: () => ({ text: 'hi', lossy: true, spillPath: 'C:\\spill.txt' }) }), {
      text: 'hi',
      truncated: true,
      spillPath: 'C:\\spill.txt',
    })
    assert.deepEqual(collectStream(undefined), { text: '', truncated: false })
  })

  it('sameAuthority compares mode, workspaceRoot and additionalWritableRoots', () => {
    const left = { mode: 'read-only', workspaceRoot: 'D:\\Code', additionalWritableRoots: ['D:\\Tmp'] }
    assert.equal(sameAuthority(left, { ...left }), true)
    assert.equal(sameAuthority(left, { ...left, mode: 'workspace-write' }), false)
    assert.equal(sameAuthority(left, { ...left, workspaceRoot: 'D:\\Other' }), false)
    assert.equal(sameAuthority(left, { ...left, additionalWritableRoots: [] }), false)
    assert.equal(sameAuthority(null, left), false)
  })

  it('classifyRunnerFailure honours allowedExitCodes, informationalLines and fatalSignatures', () => {
    const rules = [{
      allowedExitCodes: [1, 127],
      informationalLines: ['info: sandbox ready'],
      fatalSignatures: ['Fatal error: Win32 error 5'],
    }]
    assert.equal(classifyRunnerFailure(0, 'fatal error: win32 error 5', rules), undefined)
    assert.equal(classifyRunnerFailure(2, 'fatal error: win32 error 5', rules), undefined)
    assert.equal(classifyRunnerFailure(1, 'INFO: sandbox ready\nsome other diagnostic', rules), undefined)
    assert.deepEqual(classifyRunnerFailure(1, 'hello\nfatal error: win32 error 5', rules), { detail: 'fatal error: win32 error 5' })
    assert.equal(classifyRunnerFailure(null, 'fatal error: win32 error 5', rules), undefined)
  })

  it('matchesDenial requires a non-zero exit code and a matching signature', () => {
    assert.equal(matchesDenial(1, 'bash: /x: Permission denied', ['permission denied']), true)
    assert.equal(matchesDenial(0, 'Permission denied', ['permission denied']), false)
    assert.equal(matchesDenial(1, 'other error', ['permission denied']), false)
    assert.equal(matchesDenial(null, 'permission denied', ['permission denied']), false)
  })

  it('isRunnerSpawnFailure recognises ENOENT/EACCES for the runner when cwd is usable', () => {
    const workdir = tmpdir()
    const runner = 'C:\\DSH\\DeepSeek Harness.exe'
    assert.equal(isRunnerSpawnFailure({ code: 'ENOENT', syscall: 'spawn ' + runner, path: runner }, runner, workdir), true)
    assert.equal(isRunnerSpawnFailure({ code: 'EACCES', syscall: 'spawn ' + runner }, runner, workdir), true)
    assert.equal(isRunnerSpawnFailure({ code: 'ENOENT', syscall: 'spawn ' + runner, path: runner }, runner, 'C:\\definitely\\missing\\dir'), false)
    assert.equal(isRunnerSpawnFailure({ code: 'ENOENT', syscall: 'spawn ' + runner, path: 'C:\\other.exe' }, runner, workdir), false)
    assert.equal(isRunnerSpawnFailure({ code: 'EPERM', syscall: 'spawn ' + runner }, runner, workdir), false)
  })
})
