import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { WorkdirError, sessionWorkdir } from '../src/workdir.ts'

describe('session workdir', () => {
  it('sessionWorkdir falls back to the session workspace for omitted or blank workdir', () => {
    const cwd = 'D:\\Code\\project'
    assert.equal(sessionWorkdir(undefined, { cwd }), cwd)
    assert.equal(sessionWorkdir('', { cwd }), cwd)
    assert.equal(sessionWorkdir('   ', { cwd }), cwd)
  })

  it('sessionWorkdir resolves relative paths against the session workspace', () => {
    assert.equal(sessionWorkdir('src/app', { cwd: 'D:\\Code\\project' }), 'D:\\Code\\project\\src\\app')
    assert.equal(sessionWorkdir('.\\sub', { cwd: 'D:\\Code\\project' }), 'D:\\Code\\project\\sub')
    assert.equal(sessionWorkdir('sub/dir', { cwd: 'D:/Code/project' }), 'D:\\Code\\project\\sub\\dir')
  })

  it('sessionWorkdir maps Git Bash drive paths on Windows workspaces', () => {
    assert.equal(sessionWorkdir('/d/repo', { cwd: 'D:\\Code' }), 'D:\\repo')
    assert.equal(sessionWorkdir('/c/Users/me', { cwd: 'D:\\Code' }), 'C:\\Users\\me')
    assert.equal(sessionWorkdir('/d', { cwd: 'D:\\Code' }), 'D:\\')
  })

  it('sessionWorkdir refuses drive-less POSIX absolute paths and foreign drive-relative paths', () => {
    assert.throws(() => sessionWorkdir('/tmp/work', { cwd: 'D:\\Code' }), WorkdirError)
    assert.throws(() => sessionWorkdir('/', { cwd: 'D:\\Code' }), WorkdirError)
    assert.throws(() => sessionWorkdir('C:child', { cwd: 'D:\\Code' }), WorkdirError)
    assert.equal(sessionWorkdir('D:child', { cwd: 'D:\\Code', }), 'D:\\Code\\child')
  })

  it('sessionWorkdir keeps POSIX rules for POSIX-spelled workspaces', () => {
    assert.equal(sessionWorkdir('/opt/data', { cwd: '/home/me/ws' }), '/opt/data')
    assert.equal(sessionWorkdir('sub', { cwd: '/home/me/ws' }), '/home/me/ws/sub')
  })

  it('sessionWorkdir refuses relative paths without an absolute session workspace', () => {
    assert.throws(() => sessionWorkdir('sub', { cwd: undefined }), WorkdirError)
    assert.throws(() => sessionWorkdir('sub', { cwd: 'relative/base' }), WorkdirError)
  })
})
