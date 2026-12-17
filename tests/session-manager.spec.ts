import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { HIDDEN_SHELL_TOOLS } from '../src/constants.ts'
import { mountSessionBash } from '../src/session-manager.ts'

const DEFINITION = {
  name: 'bash',
  description: 'fake bash definition for lifecycle tests',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({}),
}

const waitImmediate = () => new Promise(resolve => setImmediate(resolve))
async function settle(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) await waitImmediate()
}

function createFakeWorld({
  hidePwsh = true,
  policy = { mode: 'danger-full-access', workspaceRoot: 'D:\\Code' },
  sandboxAvailable = true,
  agents = [],
} = {}) {
  const state = { policy, agents: [...agents], sandbox: sandboxAvailable ? { confine: async argv => ({ argv: [...argv] }) } : {} }
  const warnings = []
  const listeners = new Map()
  const rootCleanups = []
  const guards = []
  const rootTools = {
    guard(fn) {
      guards.push(fn)
      return () => {
        const index = guards.indexOf(fn)
        if (index >= 0) guards.splice(index, 1)
      }
    },
  }
  const services = {
    tools: rootTools,
    subprocess: {},
    sandboxPolicy: { resolve: () => (state.policy === null ? undefined : { ...state.policy, additionalWritableRoots: [...(state.policy.additionalWritableRoots ?? [])] }) },
    agents: { list: () => [...state.agents] },
    shellEnv: { collect: () => ({}) },
  }
  Object.defineProperty(services, 'sandbox', { get: () => state.sandbox, enumerable: true })
  const rootCtx = {
    logger: { warn: message => warnings.push(message), info: () => {} },
    get(name) {
      return services[name]
    },
    on(event, fn) {
      const set = listeners.get(event) ?? new Set()
      set.add(fn)
      listeners.set(event, set)
      return () => set.delete(fn)
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') rootCleanups.push(cleanup)
      return () => {}
    },
    inject(deps, cb) {
      if (deps.every(dep => services[dep] !== undefined)) cb(rootCtx)
      return () => {}
    },
  }
  const world = {
    rootCtx,
    state,
    services,
    warnings,
    listeners,
    guards,
    rootCleanups,
    emit(event, ...args) {
      const results = []
      for (const fn of [...(listeners.get(event) ?? [])]) results.push(fn(...args))
      return Promise.all(results)
    },
    assemble(scope, sections) {
      const listenersForEvent = [...(listeners.get('system-prompt/assemble') ?? [])]
      const next = async () => ({ sections: sections.map(section => ({ ...section })), meta: { kept: true } })
      let chain = next
      for (const fn of listenersForEvent) {
        const downstream = chain
        chain = () => fn(undefined, { scope }, downstream)
      }
      return chain()
    },
    unload() {
      for (const cleanup of [...rootCleanups].reverse()) cleanup()
    },
  }
  return world
}

function makeAgent(world, id = 'a1', { toolsAvailable = true, restrictThrows = false, registerThrows = false } = {}) {
  const record = { registered: [], restrictions: [], disposed: false }
  const scopedTools = toolsAvailable ? {
    register(def) {
      if (registerThrows) throw new Error('register refused')
      record.registered.push(def)
      return () => {
        record.registered = record.registered.filter(entry => entry !== def)
      }
    },
    restrict(filter) {
      if (restrictThrows) throw new Error('restrict refused')
      record.restrictions.push(filter)
      return () => {
        record.restrictions = record.restrictions.filter(entry => entry !== filter)
      }
    },
  } : undefined
  const scopeCleanups = []
  const childCtx = {
    get(name) {
      if (name === 'tools') return scopedTools
      return world.rootCtx.get(name)
    },
    on() {
      return () => {}
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') scopeCleanups.push(cleanup)
      return () => {}
    },
    inject(deps, cb) {
      cb(childCtx)
      return () => {}
    },
  }
  const agent = {
    id,
    session: { id: 'session-' + id, header: { cwd: 'D:\\Code' } },
    ctx: {
      plugin(callback) {
        const child = {
          inject(deps, cb) {
            cb(childCtx)
            return () => {}
          },
        }
        callback(child)
        return {
          dispose() {
            for (const cleanup of scopeCleanups.splice(0)) {
              try {
                cleanup()
              } catch {
                // ignore
              }
            }
            record.disposed = true
          },
        }
      },
    },
  }
  return { agent, record, childCtx }
}

describe('session bash manager', () => {
  it('publishes bash per agent, hides official pwsh shells, and follows sandbox availability', async () => {
    const world = createFakeWorld()
    mountSessionBash(world.rootCtx, { config: { hidePwsh: true }, definition: DEFINITION })
    const { agent, record } = makeAgent(world)
    world.state.agents.push(agent)
    await world.emit('agent/created', { agent })
    await settle()

    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0], DEFINITION)
    assert.equal(record.restrictions.length, 1)
    assert.deepEqual(record.restrictions[0], { deny: [...HIDDEN_SHELL_TOOLS] })
    assert.equal(record.restrictions[0].deny.includes('bash'), false)
    assert.equal(world.guards.length, 1)

    // Guard layer refuses stale official-shell calls only while the mask is active for that agent.
    assert.match(world.guards[0]({ name: 'pwsh', agent }), /hidden by dsh-tool-gitbash/)
    assert.equal(world.guards[0]({ name: 'bash', agent }), undefined)
    assert.equal(world.guards[0]({ name: 'pwsh', agent: {} }), undefined)

    // Assemble layer strips the static pwsh guidance sections for the masked agent.
    const sections = [
      { name: 'tool:pwsh', text: 'pwsh guidance' },
      { name: 'tool:pwsh_persistent', text: 'persistent guidance' },
      { name: 'tool:bash_persistent', text: 'persistent bash guidance' },
      { name: 'tool:bash', text: 'git bash guidance' },
      { name: 'other', text: 'stay' },
    ]
    const assembled = await world.assemble(agent, sections)
    assert.deepEqual(assembled.sections.map(section => section.name), ['tool:bash', 'other'])
    assert.deepEqual(assembled.meta, { kept: true })
    const untouched = await world.assemble({}, sections)
    assert.deepEqual(untouched.sections.map(section => section.name), sections.map(section => section.name))

    // Restricted mode still publishes when the host confinement provider is present.
    world.state.policy = { mode: 'read-only', workspaceRoot: 'D:\\Code' }
    await world.emit('session/event', {}, { type: 'sandbox/mode' })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.restrictions.length, 1)
    assert.match(world.guards[0]({ name: 'pwsh', agent }), /hidden/)

    // Without confinement, the tool is withdrawn and the official pwsh tools are restored.
    world.state.sandbox = {}
    await world.emit('session/event', {}, { type: 'sandbox/mode' })
    await settle()
    assert.equal(record.registered.length, 0)
    assert.equal(record.restrictions.length, 0)
    assert.equal(world.guards[0]({ name: 'pwsh', agent }), undefined)
    const restored = await world.assemble(agent, sections)
    assert.deepEqual(restored.sections.map(section => section.name), sections.map(section => section.name))

    // Restoring both republishes and re-masks on the next turn boundary.
    world.state.sandbox = { confine: async argv => ({ argv: [...argv] }) }
    world.state.policy = { mode: 'danger-full-access', workspaceRoot: 'D:\\Code' }
    await world.emit('session/event', {}, { type: 'turn/start' })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.restrictions.length, 1)
    assert.match(world.guards[0]({ name: 'pwsh', agent }), /hidden/)

    // Agent disposal disposes its registrations and fiber.
    world.state.agents = []
    await world.emit('agent/disposed', { agent })
    await settle(5)
    assert.equal(record.registered.length, 0)
    assert.equal(record.restrictions.length, 0)
    assert.equal(record.disposed, true)
    assert.equal(world.guards[0]({ name: 'pwsh', agent }), undefined)

    world.unload()
    assert.equal(world.guards.length, 0)
  })

  it('publishes for agents already present at mount and waits for policy availability', async () => {
    const world = createFakeWorld({ policy: null })
    const boundInitial = makeAgent(world, 'initial')
    world.state.agents.push(boundInitial.agent)
    mountSessionBash(world.rootCtx, { config: { hidePwsh: true }, definition: DEFINITION })
    await settle()
    assert.equal(boundInitial.record.registered.length, 0)
    assert.equal(boundInitial.record.restrictions.length, 0)
    assert.equal(world.guards[0]({ name: 'pwsh', agent: boundInitial.agent }), undefined)

    world.state.policy = { mode: 'danger-full-access', workspaceRoot: 'D:\\Code' }
    await world.emit('session/event', {}, { type: 'turn/start' })
    await settle()
    assert.equal(boundInitial.record.registered.length, 1)
    assert.equal(boundInitial.record.restrictions.length, 1)
    world.unload()
    assert.equal(boundInitial.record.registered.length, 0)
  })

  it('hidePwsh: false publishes bash without masking official shells', async () => {
    const world = createFakeWorld({ hidePwsh: false })
    mountSessionBash(world.rootCtx, { config: { hidePwsh: false }, definition: DEFINITION })
    const { agent, record } = makeAgent(world)
    world.state.agents.push(agent)
    await world.emit('agent/created', { agent })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.restrictions.length, 0)
    assert.equal(world.guards[0]({ name: 'pwsh', agent }), undefined)
    const sections = [{ name: 'tool:pwsh', text: 'pwsh guidance' }, { name: 'tool:bash', text: 'guidance' }]
    const assembled = await world.assemble(agent, sections)
    assert.deepEqual(assembled.sections.map(section => section.name), ['tool:pwsh', 'tool:bash'])
    world.unload()
  })

  it('mask and publication failures fail open without crashing reconcile', async () => {
    const world = createFakeWorld()
    mountSessionBash(world.rootCtx, { config: { hidePwsh: true }, definition: DEFINITION })
    const maskBroken = makeAgent(world, 'mask-broken', { restrictThrows: true })
    const publishBroken = makeAgent(world, 'publish-broken', { registerThrows: true })
    const noTools = makeAgent(world, 'no-tools', { toolsAvailable: false })
    world.state.agents.push(maskBroken.agent, publishBroken.agent, noTools.agent)
    await world.emit('agent/created', { agent: maskBroken.agent })
    await world.emit('agent/created', { agent: publishBroken.agent })
    await world.emit('agent/created', { agent: noTools.agent })
    await settle(4)

    assert.equal(maskBroken.record.registered.length, 1)
    assert.equal(maskBroken.record.restrictions.length, 0)
    assert.equal(world.guards[0]({ name: 'pwsh', agent: maskBroken.agent }), undefined)
    assert.ok(world.warnings.some(message => message.includes('could not hide the official pwsh tools')))

    assert.equal(publishBroken.record.registered.length, 0)
    assert.equal(publishBroken.record.restrictions.length, 0)
    assert.equal(world.guards[0]({ name: 'pwsh', agent: publishBroken.agent }), undefined)
    assert.ok(world.warnings.some(message => message.includes('could not publish the bash tool')))

    assert.equal(noTools.record.restrictions.length, 0)
    assert.ok(world.warnings.some(message => message.includes('the tools service is unavailable')))

    world.unload()
  })

  it('re-registers the definition variant when jobs or confinement availability changes', async () => {
    const world = createFakeWorld()
    const seen = []
    const definitionFor = (capabilities) => {
      seen.push(capabilities)
      return { ...DEFINITION, description: 'variant ' + capabilities.key, capabilities }
    }
    mountSessionBash(world.rootCtx, { config: { hidePwsh: true, enableRunInBackground: true }, definitionFor })
    const { agent, record } = makeAgent(world, 'variant-agent')
    world.state.agents.push(agent)
    await world.emit('agent/created', { agent })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0].description, 'variant jobs:0|escalation:1')
    assert.equal(record.restrictions.length, 1)

    const jobs = { start() {}, wait() {}, read() {}, kill() {}, remove() {} }
    world.services.jobs = jobs
    await world.emit('session/event', {}, { type: 'turn/start' })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0].description, 'variant jobs:1|escalation:1')
    assert.equal(record.registered[0].capabilities.jobs, jobs)
    assert.equal(record.registered[0].capabilities.escalation, true)
    assert.equal(record.restrictions.length, 1)

    // Losing the sandbox provider drops escalation while full-access publishing stays allowed.
    world.state.sandbox = {}
    await world.emit('session/event', {}, { type: 'turn/start' })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0].description, 'variant jobs:1|escalation:0')
    assert.equal(record.restrictions.length, 1)

    delete world.services.jobs
    await world.emit('session/event', {}, { type: 'turn/start' })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0].description, 'variant jobs:0|escalation:0')
    assert.equal(record.restrictions.length, 1)
    assert.ok(seen.length >= 4)

    world.unload()
    assert.equal(record.registered.length, 0)
  })

  it('enableRunInBackground: false keeps a foreground-only variant even when jobs exist', async () => {
    const world = createFakeWorld()
    const jobs = { start() {}, wait() {}, read() {}, kill() {}, remove() {} }
    world.services.jobs = jobs
    mountSessionBash(world.rootCtx, {
      config: { hidePwsh: true, enableRunInBackground: false },
      definitionFor: capabilities => ({ ...DEFINITION, description: capabilities.key, capabilities }),
    })
    const { agent, record } = makeAgent(world, 'fg-agent')
    world.state.agents.push(agent)
    await world.emit('agent/created', { agent })
    await settle()
    assert.equal(record.registered.length, 1)
    assert.equal(record.registered[0].capabilities.jobs, undefined)
    assert.equal(record.registered[0].description, 'jobs:0|escalation:1')
    world.unload()
  })
})
