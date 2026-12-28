import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function fail(message) {
  console.error(`check-pack: ${message}`)
  process.exit(1)
}

function walk(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full.slice(root.length + 1).replaceAll('\\', '/'))
  }
  return out
}

if (!existsSync(join(root, 'lib/index.js'))) fail('lib/index.js is missing; run the build before check-pack')

let result
if (process.platform === 'win32') {
  const quote = (arg) => (/[\s&|<>^()]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg)
  result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', ['npm', 'pack', '--dry-run', '--ignore-scripts', '--json'].map(quote).join(' ')], { cwd: root, encoding: 'utf8' })
} else {
  result = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: root, encoding: 'utf8' })
}
if (result.status !== 0) fail(`npm pack --dry-run failed: ${result.stderr || result.stdout || result.error}`)
const output = result.stdout
if (!output) fail('npm pack --dry-run produced no output')
const trimmed = output.trim()
// npm 10 emits an array; npm 11+ emits an object keyed by package name.
const jsonStart = Math.min(...[trimmed.indexOf('['), trimmed.indexOf('{')].filter((index) => index >= 0))
if (jsonStart < 0 || Number.isNaN(jsonStart)) fail('could not parse npm pack JSON output')
const parsed = JSON.parse(trimmed.slice(jsonStart))
const packInfo = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
const packed = new Set(packInfo.files.map((f) => f.path))

function collectExportTargets(value, targets) {
  if (typeof value === 'string') {
    if (value.startsWith('./') && !value.includes('*')) targets.add(value.slice(2))
    return
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) collectExportTargets(nested, targets)
  }
}

const exported = new Set()
collectExportTargets(pkg.exports, exported)
for (const target of exported) if (!packed.has(target)) fail(`export target missing from tarball: ${target}`)

for (const field of [pkg.main, pkg.types, pkg.icon, pkg.dsh?.bundle?.patch]) {
  if (typeof field === 'string') {
    const target = field.replace(/^\.\//, '')
    if (!packed.has(target)) fail(`manifest target missing from tarball: ${field}`)
  }
}

if (pkg.license !== 'MIT') fail(`license must be MIT, got ${JSON.stringify(pkg.license)}`)
if (!pkg.engines?.dsh) fail('engines.dsh is missing')
if (!pkg.repository?.url) fail('repository.url is missing')
if (!pkg.dsh?.bundle?.patch) fail('dsh.bundle.patch is missing')
if (typeof pkg.icon !== 'string') fail('icon is missing')

const locales = walk(join(root, 'locale')).filter((file) => file.endsWith('.json'))
if (locales.length !== 8) fail(`expected 8 locale files, found ${locales.length}`)
for (const locale of locales) {
  if (!packed.has(locale)) fail(`locale missing from tarball: ${locale}`)
  const data = JSON.parse(readFileSync(join(root, locale), 'utf8'))
  if (typeof data.meta?.title !== 'string' || data.meta.title.trim() === '') fail(`${locale} meta.title is missing`)
  if (typeof data.meta?.description !== 'string' || data.meta.description.trim() === '') fail(`${locale} meta.description is missing`)
  if (typeof data.meta?.detail === 'string' && !packed.has(data.meta.detail)) fail(`${locale} meta.detail missing from tarball: ${data.meta.detail}`)
}

for (const dir of ['src', 'docs']) {
  for (const file of walk(join(root, dir))) if (!packed.has(file)) fail(`source file missing from tarball: ${file}`)
}

if (pkg.dsh?.client) {
  for (const file of [
    'lib/client.js',
    'lib/client.js.map',
    'lib/types/client/index.d.ts',
    'lib/types/client/index.d.ts.map',
  ]) {
    if (!packed.has(file)) fail(`client package file missing from tarball: ${file}`)
  }
  if (typeof pkg.dsh.client.platform !== 'string' || pkg.dsh.client.platform === '') fail('dsh.client.platform is missing')
  if (!pkg.exports?.['./client']) fail('client package is missing the ./client export')
}

const forbidden = [...packed].filter((file) =>
  file.startsWith('tests/')
  || file.startsWith('.github/')
  || file.startsWith('scripts/')
  || file.startsWith('node_modules/')
  || file.startsWith('.husky/')
  || file === 'pnpm-lock.yaml'
  || file === 'pnpm-workspace.yaml'
  || file.startsWith('tsconfig')
  || file === 'tsdown.config.ts'
  || file === 'vitest.config.ts',
)
if (forbidden.length > 0) fail(`unexpected development files in tarball:\n  ${forbidden.join('\n  ')}`)

console.log(`check-pack: OK (${packed.size} packed files verified)`)