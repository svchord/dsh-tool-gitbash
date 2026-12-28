import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const dshVersion = process.env.DSH_VERSION || '0.4.0-rc.1'
const tmp = mkdtempSync(join(tmpdir(), `${pkg.name}-smoke-`))
const dshHome = join(tmp, 'home')
mkdirSync(dshHome, { recursive: true })
const env = { ...process.env, DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1' }

function run(command, args, options = {}) {
  if (process.platform === 'win32') {
    const quote = (arg) => (/[\s&|<>^()]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg)
    const line = [command, ...args].map(quote).join(' ')
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
      cwd: options.cwd ?? root,
      env,
      encoding: 'utf8',
      timeout: options.timeout ?? 240_000,
    })
  }
  return spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env,
    encoding: 'utf8',
    timeout: options.timeout ?? 240_000,
  })
}

function runDsh(args, options = {}) {
  if (process.env.DSH_BIN) return run(process.env.DSH_BIN, args, options)
  const probe = run('dsh', ['--version'], { ...options, timeout: 15_000 })
  if (probe.status === 0) return run('dsh', args, options)
  return run('npx', ['--yes', `@deepseek-ai/dsh@${dshVersion}`, ...args], options)
}

function fail(message, result) {
  console.error(`smoke-dsh: ${message}`)
  if (result) {
    if (result.stdout) console.error(result.stdout.slice(-4000))
    if (result.stderr) console.error(result.stderr.slice(-4000))
  }
  const error = new Error(message)
  error.smokeFailure = true
  throw error
}

try {
  if (!existsSync(join(root, 'lib/index.js'))) fail('lib/index.js is missing; run the build before smoke-dsh')

  const packArgs = ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp]
  const pack = run('npm', packArgs)
  if (pack.status !== 0) fail(`npm pack failed: ${pack.stderr || pack.stdout || pack.error}`)
  const packOutput = (pack.stdout || '').trim()
  // npm 10 emits an array; npm 11+ emits an object keyed by package name.
  const packJsonStart = Math.min(...[packOutput.indexOf('['), packOutput.indexOf('{')].filter((index) => index >= 0))
  if (packJsonStart < 0 || Number.isNaN(packJsonStart)) fail(`npm pack produced no JSON output: ${packOutput.slice(-2000)}`)
  const packParsed = JSON.parse(packOutput.slice(packJsonStart))
  const packInfo = Array.isArray(packParsed) ? packParsed[0] : Object.values(packParsed)[0]
  const packed = join(tmp, packInfo.filename)

  const install = runDsh(['plugin', '--profile', 'smoke', 'add', packed])
  if (install.status !== 0) fail('dsh plugin add failed', install)

  const profileDir = join(dshHome, 'profiles', 'smoke')
  const profilePkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  if (!profilePkg.dependencies?.[pkg.name]) fail('profile package.json does not include the packed plugin')
  if (!profilePkg.dsh?.profile?.bundles?.includes(pkg.name)) fail('profile does not select the plugin bundle')
  if (!existsSync(join(profileDir, 'node_modules', pkg.name, 'package.json'))) fail('installed plugin package is missing')

  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const patchId = patch.match(/^\s*-\s*id:\s*([^\s#]+)/m)?.[1]
  if (!patchId) fail('could not find a plugin id in cordis.patch.yml')

  const dump = runDsh(['--profile', 'smoke', '--dump-config'])
  if (dump.status !== 0) fail('dsh --dump-config failed', dump)
  if (!dump.stdout.includes(`id: ${patchId}`) || !dump.stdout.includes(`name: ${pkg.name}`)) {
    fail(`dsh --dump-config did not include plugin ${patchId} (${pkg.name})`, dump)
  }

  const schema = runDsh(['--profile', 'smoke', '--dump-config-schema'])
  const raw = (schema.stdout || '').replaceAll(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) fail('dsh --dump-config-schema produced no JSON', schema)
  const schemaData = JSON.parse(raw.slice(start, end + 1))
  const entries = schemaData['x-cordis']?.entries ?? schemaData.entries ?? schemaData.payload?.entries ?? schemaData.result?.entries ?? []
  const entry = Array.isArray(entries) ? entries.find((item) => item.id === patchId) : undefined
  if (!entry) fail(`dsh --dump-config-schema did not list plugin ${patchId}`, schema)
  if (entry.status !== 'schema') fail(`plugin ${patchId} schema status is ${JSON.stringify(entry.status)}`, schema)

  console.log(`smoke-dsh: OK (${pkg.name} installed into an isolated DSH profile and composed)`)
} catch (error) {
  if (!error?.smokeFailure) console.error(`smoke-dsh: ${error?.stack || error}`)
  process.exitCode = 1
} finally {
  rmSync(tmp, { recursive: true, force: true })
}