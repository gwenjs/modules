import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mod = await import('./validate.mjs')
const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'))

// One isolated npm for every test: no inherited npm_config_*, no user or global .npmrc (two
// DIFFERENT nonexistent paths: npm refuses the same one twice), a cache that is not ~/.npm.
const cacheDir = mkdtempSync(join(tmpdir(), 'registry-test-cache-'))
after(() => rmSync(cacheDir, { recursive: true, force: true }))
const isolatedEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_/i.test(k))),
  npm_config_userconfig: '/nonexistent/user.npmrc',
  npm_config_globalconfig: '/nonexistent/global.npmrc',
  npm_config_cache: cacheDir,
  ...extra,
})

/** A URL on which nothing listens: the port was free a moment ago. */
async function deadUrl() {
  const closed = createServer()
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve))
  const dead = `http://127.0.0.1:${closed.address().port}/`
  await new Promise((resolve) => closed.close(resolve))
  return dead
}

/** The guard comes first: on a validate.mjs without the check this is the assertion that fails. */
function api() {
  assert.equal(typeof mod.checkEntry, 'function', 'validate.mjs exports checkEntry')
  assert.equal(typeof mod.checkResolution, 'function', 'validate.mjs exports checkResolution')
  return mod
}

const REGISTRY_URL = 'http://127.0.0.1:4873/'
const context = { tag: 'integration', registryUrl: REGISTRY_URL }
const monorepoEntry = {
  name: 'physics2d',
  npm: '@gwenjs/physics2d',
  repo: 'gwenjs/gwen',
  compatibility: { gwen: '^1.0.0-alpha.0' },
}
const satelliteEntry = {
  name: 'input',
  npm: '@gwenjs/input',
  repo: 'gwenjs/input',
  compatibility: { gwen: '^1.0.0-alpha.0' },
}
const goodModule = (npm) => ({ isModule: true, name: npm })
const withModuleEntry = { exports: { './module': { import: './dist/module.js' } } }
const codes = (errors) => errors.map((e) => e.code)

describe('registry.json', () => {
  const byName = Object.fromEntries(registry.modules.map((m) => [m.name, m]))

  it('lists the seven official plugins with their npm names and categories', () => {
    const rows = Object.values(byName).map((m) => `${m.name} ${m.npm} ${m.category}`)
    assert.deepEqual(rows.sort(), [
      'camera2d @gwenjs/camera2d Rendering',
      'camera3d @gwenjs/camera3d Rendering',
      'input @gwenjs/input Input',
      'physics2d @gwenjs/physics2d Physics',
      'physics3d @gwenjs/physics3d Physics',
      'renderer-html @gwenjs/renderer-html Rendering',
      'renderer-three @gwenjs/renderer-three Rendering',
    ])
  })

  it('points every plugin at the repository that publishes it', () => {
    const repos = Object.fromEntries(Object.values(byName).map((m) => [m.name, m.repo]))
    assert.deepEqual(repos, {
      physics2d: 'gwenjs/gwen',
      physics3d: 'gwenjs/gwen',
      input: 'gwenjs/input',
      'renderer-html': 'gwenjs/renderer-html',
      camera2d: 'gwenjs/camera2D',
      camera3d: 'gwenjs/camera3D',
      'renderer-three': 'gwenjs/renderer-three',
    })
  })

  it('declares ^1.0.0-alpha.0 as compatibility.gwen on every entry', () => {
    assert.equal(registry.modules.length, 7)
    for (const m of registry.modules) assert.equal(m.compatibility.gwen, '^1.0.0-alpha.0', m.name)
  })
})

describe('the renderer-three entry', () => {
  const entry = registry.modules.find((m) => m.name === 'renderer-three')
  const peers = { '@gwenjs/core': '^1.0.0-alpha.0', '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' }
  const found = () => {
    assert.ok(entry, 'registry.json has a renderer-three entry')
    return entry
  }

  it('declares the fields of the ticket', () => {
    assert.deepEqual(found(), {
      name: 'renderer-three',
      displayName: 'Three.js Renderer',
      description: 'Three.js surface renderer: one WebGL canvas per engine, useThree poses from transform:2d and transform:3d',
      npm: '@gwenjs/renderer-three',
      repo: 'gwenjs/renderer-three',
      website: 'https://github.com/gwenjs/renderer-three',
      category: 'Rendering',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
    })
  })

  it('is checked through the peer range of the package, like every other satellite', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers }
    assert.deepEqual(checkEntry(found(), manifest, goodModule('@gwenjs/renderer-three'), context), [])
  })

  it('is reported as REGISTRY:COMPAT_RANGE_MISMATCH when the package peers on another core range', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { ...peers, '@gwenjs/core': '^0.2.2' } }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/renderer-three'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/renderer-three@integration peer @gwenjs\/core is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('is reported as REGISTRY:MODULE_NAME_MISMATCH when meta.name is not the npm name', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers }
    const errors = checkEntry(found(), manifest, { isModule: true, name: 'renderer-three' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is renderer-three, expected @gwenjs\/renderer-three/)
  })
})

describe('checkEntry', () => {
  it('an entry without ./module is reported with the module-entry code', () => {
    const { checkEntry } = api()
    const errors = checkEntry(satelliteEntry, { peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }, undefined, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_ENTRY_MISSING'])
    assert.match(errors[0].message, /@gwenjs\/input@integration has no exports\["\.\/module"\]/)
  })

  it('a default export that is not a module definition is reported with the module-entry code', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }
    const errors = checkEntry(satelliteEntry, manifest, { isModule: false, name: undefined }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_ENTRY_MISSING'])
  })

  it('a monorepo entry with ^1.0.0-alpha.3 passes', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, dependencies: { '@gwenjs/core': '^1.0.0-alpha.3' } }
    assert.deepEqual(checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context), [])
  })

  it('a monorepo entry stamped by the stack harness passes', () => {
    const { checkEntry } = api()
    const range = '^1.0.0-integration.20261201082923.gd69acf0'
    const manifest = { ...withModuleEntry, dependencies: { '@gwenjs/core': range } }
    assert.deepEqual(checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context), [])
  })

  it('a monorepo entry with ^0.2.2 is reported as REGISTRY:COMPAT_RANGE_MISMATCH', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, dependencies: { '@gwenjs/core': '^0.2.2' } }
    const errors = checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /\^0\.2\.2/)
  })

  it('a monorepo entry that does not depend on @gwenjs/core is reported as REGISTRY:COMPAT_RANGE_MISMATCH', () => {
    const { checkEntry } = api()
    const errors = checkEntry(monorepoEntry, { ...withModuleEntry }, goodModule(monorepoEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
  })

  it('a satellite whose peer range equals compatibility.gwen passes', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }
    assert.deepEqual(checkEntry(satelliteEntry, manifest, goodModule(satelliteEntry.npm), context), [])
  })

  it('a satellite whose peer range differs is reported as REGISTRY:COMPAT_RANGE_MISMATCH', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^0.2.2' } }
    const errors = checkEntry(satelliteEntry, manifest, goodModule(satelliteEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /peer @gwenjs\/core is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('a community entry is compared with its own compatibility.gwen', () => {
    const { checkEntry } = api()
    const entry = { ...satelliteEntry, type: 'community', compatibility: { gwen: '^1.0.0-beta.1' } }
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-beta.1' } }
    assert.deepEqual(checkEntry(entry, manifest, goodModule(entry.npm), context), [])
  })

  it('a meta.name that is not the npm name is reported as REGISTRY:MODULE_NAME_MISMATCH', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }
    const errors = checkEntry(satelliteEntry, manifest, { isModule: true, name: 'input' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is input, expected @gwenjs\/input/)
  })

  it('an unknown package is reported as REGISTRY:PACKAGE_NOT_FOUND naming the registry URL', () => {
    const { checkEntry } = api()
    const errors = checkEntry(satelliteEntry, undefined, undefined, context)
    assert.deepEqual(codes(errors), ['REGISTRY:PACKAGE_NOT_FOUND'])
    assert.equal(errors[0].message, `@gwenjs/input@integration is not on ${REGISTRY_URL}`)
  })
})

describe('checkResolution', () => {
  it('reports each error under the name of its entry and asks for the tag it was given', async () => {
    const { checkResolution } = api()
    const asked = []
    const resolver = {
      async manifest(spec) {
        asked.push(spec)
        if (spec.startsWith('@gwenjs/input@')) return undefined
        return { ...withModuleEntry, dependencies: { '@gwenjs/core': '^0.2.2' } }
      },
      async loadModules(entries, tag) {
        asked.push(`load ${entries.map((e) => e.npm).join(',')} ${tag}`)
        return { '@gwenjs/physics2d': goodModule('@gwenjs/physics2d') }
      },
    }
    const reg = { modules: [monorepoEntry, satelliteEntry] }
    const errors = await checkResolution(reg, { ...context, resolver })
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), [
      'physics2d REGISTRY:COMPAT_RANGE_MISMATCH',
      'input REGISTRY:PACKAGE_NOT_FOUND',
    ])
    assert.deepEqual(asked, [
      '@gwenjs/physics2d@integration',
      '@gwenjs/input@integration',
      'load @gwenjs/physics2d integration',
    ])
  })

  it('a registry that cannot be reached is reported as REGISTRY:PACKAGE_NOT_FOUND with the npm code', async () => {
    const { checkResolution } = api()
    const resolver = {
      manifest: async () => {
        throw new Error('ECONNREFUSED')
      },
      loadModules: async () => ({}),
    }
    const errors = await checkResolution({ modules: [satelliteEntry] }, { ...context, resolver })
    assert.equal(errors[0].code, 'REGISTRY:PACKAGE_NOT_FOUND')
    assert.equal(errors[0].message, `@gwenjs/input@integration is not on ${REGISTRY_URL} (npm ECONNREFUSED)`)
  })
})

describe('createNpmResolver', () => {
  const dirs = []
  let server
  let url
  const tarballs = new Map()

  /** A real tarball made by `npm pack`, so the install and the import run for real. */
  async function pack(name, moduleSource, extra = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'registry-test-pkg-'))
    dirs.push(dir)
    const manifest = { name, version: '1.0.0', type: 'module', exports: { './module': './module.js' }, ...extra }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    writeFileSync(join(dir, 'module.js'), moduleSource)
    mkdirSync(join(dir, 'out'))
    await run('npm', ['pack', '--pack-destination', join(dir, 'out')], { cwd: dir, env: isolatedEnv() })
    tarballs.set(name, { manifest, bytes: readFileSync(join(dir, 'out', `${name.replace('@', '').replace('/', '-')}-1.0.0.tgz`)) })
  }

  before(async () => {
    // The peer has no match on the stack (a satellite asks @gwenjs/math ^0.1.1 there), and the
    // module imports the kit, as the real ones do.
    const good = (name) => `import kit from '@gwenjs/kit/module'\nexport default { meta: { name: '${name}' }, setup: kit.setup }`
    await pack('@gwenjs/kit', 'export default { setup() {} }')
    await pack('@gwenjs/input', good('@gwenjs/input'), { peerDependencies: { '@gwenjs/math': '^0.1.1' } })
    await pack('@gwenjs/camera2d', 'export default { meta: { name: "@gwenjs/camera2d" } }')
    await pack('@gwenjs/camera3d', 'throw new Error("camera3d exploded at import")')
    server = createServer((req, res) => {
      const path = decodeURIComponent(req.url ?? '').slice(1)
      const tarball = [...tarballs].find(([name]) => path === `${name}/-/1.0.0.tgz`)
      if (tarball) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(tarball[1].bytes)
        return
      }
      const found = tarballs.get(path)
      if (!found) {
        res.writeHead(404).end('{}')
        return
      }
      const dist = { tarball: `${url}${path}/-/1.0.0.tgz` }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name: path, 'dist-tags': { integration: '1.0.0' }, versions: { '1.0.0': { ...found.manifest, dist } } }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${server.address().port}/`
  })
  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve))
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  it('installs the tag and imports the default export of ./module of every entry', async () => {
    assert.equal(typeof mod.createNpmResolver, 'function', 'validate.mjs exports createNpmResolver')
    const resolverCache = mkdtempSync(join(tmpdir(), 'registry-test-npmcache-'))
    dirs.push(resolverCache)
    const resolver = mod.createNpmResolver({ registry: url, env: isolatedEnv({ npm_config_cache: resolverCache }) })
    const entries = ['input', 'camera2d', 'camera3d'].map((n) => ({ name: n, npm: `@gwenjs/${n}` }))
    const scratch = mkdtempSync(join(tmpdir(), 'registry-test-tmp-'))
    dirs.push(scratch)
    const previous = process.env.TMPDIR
    process.env.TMPDIR = scratch
    let loaded
    try {
      loaded = await resolver.loadModules(entries, 'integration')
    } finally {
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
    }
    assert.deepEqual(
      readdirSync(scratch).filter((n) => n.startsWith('gwen-registry-check-')),
      [],
      'the temp install is removed',
    )
    assert.ok(existsSync(join(resolverCache, '_cacache')), 'npm ran with the env the resolver was given')
    assert.deepEqual(loaded['@gwenjs/input'], { isModule: true, name: '@gwenjs/input' })
    assert.deepEqual(loaded['@gwenjs/camera2d'], { isModule: false, name: '@gwenjs/camera2d' })
    assert.deepEqual(loaded['@gwenjs/camera3d'], { error: 'camera3d exploded at import' })
  })
})

describe('parseArgs', () => {
  it('reads --tag and --registry and rejects anything else', () => {
    assert.equal(typeof mod.parseArgs, 'function', 'validate.mjs exports parseArgs')
    assert.deepEqual(mod.parseArgs([]), {})
    assert.deepEqual(mod.parseArgs(['--tag', 'integration', '--registry', REGISTRY_URL]), {
      tag: 'integration',
      registry: REGISTRY_URL,
    })
    assert.throws(() => mod.parseArgs(['--tag']), /REGISTRY:INVALID_ARG: --tag/)
    assert.throws(() => mod.parseArgs(['--next', 'x']), /REGISTRY:INVALID_ARG: --next/)
    assert.throws(() => mod.parseArgs(['--tag', '--registry', 'x']), /REGISTRY:INVALID_ARG: --tag/)
  })
})

describe('pnpm validate against a registry', () => {
  const requests = []
  let server
  let url
  /** `latest` has a ./module entry, `integration` has none: only the tag decides the verdict. */
  const packument = (name) => ({
    name,
    'dist-tags': { latest: '2.0.0', integration: '1.0.0' },
    versions: {
      '1.0.0': { name, version: '1.0.0', peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } },
      '2.0.0': { name, version: '2.0.0', exports: { './module': './dist/module.js' } },
    },
  })

  before(async () => {
    server = createServer((req, res) => {
      requests.push(req.url)
      const name = decodeURIComponent((req.url ?? '').slice(1))
      if (!name.startsWith('@gwenjs/') || name === '@gwenjs/physics3d') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{"error":"not found"}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(packument(name)))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${server.address().port}/`
  })
  after(() => (server ? new Promise((resolve) => server.close(resolve)) : undefined))

  const cli = async (args, env = {}) => {
    try {
      const { stdout, stderr } = await run(process.execPath, ['scripts/validate.mjs', ...args], { cwd: root, env: isolatedEnv(env) })
      return { code: 0, stdout, stderr }
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr }
    }
  }

  it('resolves through npm_config_registry when set and queries nothing otherwise', async () => {
    requests.length = 0
    const quiet = await cli([], { npm_config_registry: url })
    assert.equal(quiet.code, 0)
    assert.deepEqual(requests, [], 'a plain validate never queries a registry')
    const resolved = await cli(['--tag', 'integration'], { npm_config_registry: url })
    assert.ok(requests.includes('/@gwenjs%2finput'), `the registry saw ${JSON.stringify(requests)}`)
    assert.match(resolved.stderr, new RegExp(`on ${url.replaceAll('.', '\\.')} \\(tag integration\\)`))
  })

  it('--registry wins over a scoped @gwenjs:registry from the npm config', async () => {
    requests.length = 0
    const dead = await deadUrl()
    const result = await cli(['--tag', 'integration', '--registry', url], {
      'npm_config_@gwenjs:registry': dead,
      npm_config_fetch_retries: '0',
    })
    assert.ok(requests.includes('/@gwenjs%2finput'), `the registry saw ${JSON.stringify(requests)}`)
    assert.match(result.stderr, new RegExp(`on ${url.replaceAll('.', '\\.')} \\(tag integration\\)`))
    assert.doesNotMatch(result.stderr, /ECONNREFUSED/)
  })

  it('a scoped @gwenjs:registry in the npm config is the registry when --registry is not given', async () => {
    requests.length = 0
    const dead = await deadUrl()
    const result = await cli(['--tag', 'integration'], {
      npm_config_registry: dead,
      'npm_config_@gwenjs:registry': url,
      npm_config_fetch_retries: '0',
    })
    assert.ok(requests.includes('/@gwenjs%2finput'), `the registry saw ${JSON.stringify(requests)}`)
    assert.match(result.stderr, new RegExp(`on ${url.replaceAll('.', '\\.')} \\(tag integration\\)`))
    assert.ok(!result.stderr.includes(dead), result.stderr)
  })

  it('the integration tag is used when --tag integration is passed', async () => {
    const result = await cli(['--tag', 'integration', '--registry', url])
    assert.equal(result.code, 1)
    assert.match(result.stderr, /input: REGISTRY:MODULE_ENTRY_MISSING @gwenjs\/input@integration has no exports\["\.\/module"\]/)
    assert.doesNotMatch(result.stderr, /@gwenjs\/input@latest/)
  })

  it('an entry without ./module exits 1 with the module-entry code', async () => {
    const result = await cli(['--tag', 'integration', '--registry', url])
    assert.equal(result.code, 1)
    assert.match(result.stderr, /camera2d: REGISTRY:MODULE_ENTRY_MISSING/)
  })

  it('a registry that refuses the connection exits 1 and says which npm error it was', async () => {
    const dead = await deadUrl()
    const result = await cli(['--tag', 'integration', '--registry', dead], { npm_config_fetch_retries: '0' })
    assert.equal(result.code, 1)
    assert.ok(
      result.stderr.includes(`input: REGISTRY:PACKAGE_NOT_FOUND @gwenjs/input@integration is not on ${dead} (npm ECONNREFUSED)`),
      result.stderr,
    )
  })

  it('an unknown package exits 1 with REGISTRY:PACKAGE_NOT_FOUND naming the registry', async () => {
    const result = await cli(['--tag', 'integration', '--registry', url])
    assert.equal(result.code, 1)
    assert.ok(
      result.stderr.includes(`physics3d: REGISTRY:PACKAGE_NOT_FOUND @gwenjs/physics3d@integration is not on ${url}`),
      result.stderr,
    )
  })
})

describe('repository wiring', () => {
  it('runs the tests in CI for pull requests to integration/hooks', () => {
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    assert.equal(pkg.scripts.test, 'node --test scripts/*.test.mjs')
    assert.match(workflow, /pull_request:\n(?!    branches)/, 'pull_request has no branch filter')
    assert.match(workflow, /branches: \[main, integration\/hooks\]/)
    assert.match(workflow, /run: pnpm test/)
  })
})
