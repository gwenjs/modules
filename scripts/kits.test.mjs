import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dirs = []
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-kits-'))
  dirs.push(dir)
  return dir
}

const RANGE = '^1.0.0-alpha.0'
const plugin = (name, extra = {}) => ({
  name,
  displayName: name,
  description: `The ${name} package`,
  npm: `@gwenjs/${name}`,
  repo: `gwenjs/${name}`,
  website: '',
  category: 'Other',
  type: 'official',
  deprecated: false,
  compatibility: { gwen: RANGE },
  ...extra,
})
const kit = (brings, extra = {}) => plugin('platformer-2d', { kind: 'kit', brings, ...extra })
const plugins = [plugin('input'), plugin('camera2d')]

/** The real script and the real schema, next to a registry.json of the test. */
function repoWith(modules) {
  const dir = tempDir()
  mkdirSync(join(dir, 'scripts'))
  for (const file of ['scripts/validate.mjs', 'scripts/contract.mjs', 'schema.json']) copyFileSync(join(root, file), join(dir, file))
  writeFileSync(join(dir, 'registry.json'), JSON.stringify({ version: '1', generatedAt: '2026-12-01T00:00:00.000Z', modules }))
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
  return dir
}

const npmCache = tempDir()
/** `pnpm validate`, with an npm that reads no config and no cache of this machine. */
async function validate(modules, args = []) {
  const inherited = Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key))
  const env = {
    ...Object.fromEntries(inherited),
    npm_config_userconfig: '/nonexistent/user.npmrc',
    npm_config_globalconfig: '/nonexistent/global.npmrc',
    npm_config_cache: npmCache,
  }
  try {
    const { stdout } = await run(process.execPath, ['scripts/validate.mjs', ...args], { cwd: repoWith(modules), env })
    return { code: 0, out: stdout }
  } catch (error) {
    return { code: error.code, out: error.stderr }
  }
}

describe('pnpm validate with a kit', () => {
  it('accepts a kit that brings two entries', async () => {
    const result = await validate([...plugins, kit(['@gwenjs/input', '@gwenjs/camera2d'])])
    assert.equal(result.code, 0, result.out)
    assert.match(result.out, /registry\.json is valid — 3 modules/)
  })

  it('reads an entry without kind as a plugin, the same as kind "plugin"', async () => {
    const written = await validate([plugin('input', { kind: 'plugin' })])
    assert.equal(written.code, 0, written.out)
    // A plugin brings nothing: without a kind, `brings` is refused as it is with "plugin".
    const absent = await validate([...plugins, plugin('sprite', { brings: ['@gwenjs/input'] })])
    assert.equal(absent.code, 1)
    assert.match(absent.out, /\/modules\/2: must have required property 'kind'/)
    const asPlugin = await validate([...plugins, plugin('sprite', { kind: 'plugin', brings: ['@gwenjs/input'] })])
    assert.equal(asPlugin.code, 1)
    assert.match(asPlugin.out, /\/modules\/2\/kind: must be equal to constant/)
  })

  it('refuses a kind that is neither plugin nor kit', async () => {
    const result = await validate([plugin('input', { kind: 'bundle' })])
    assert.equal(result.code, 1)
    assert.match(result.out, /\/modules\/0\/kind: must be equal to one of the allowed values/)
  })

  it('refuses a kit with no brings, an empty one, and a name written twice', async () => {
    for (const [brings, expected] of [
      [undefined, /\/modules\/2: must have required property 'brings'/],
      [[], /\/modules\/2\/brings: must NOT have fewer than 1 items/],
      [['@gwenjs/input', '@gwenjs/input'], /\/modules\/2\/brings: must NOT have duplicate items/],
    ]) {
      const result = await validate([...plugins, kit(brings)])
      assert.equal(result.code, 1, `brings ${JSON.stringify(brings)}`)
      assert.match(result.out, expected)
    }
  })

  it('exits 1 and names the plugin when a kit brings one that is not in the registry', async () => {
    const result = await validate([...plugins, kit(['@gwenjs/input', '@gwenjs/camera9d'])])
    assert.equal(result.code, 1)
    assert.ok(
      result.out.includes(
        'platformer-2d: REGISTRY:BRINGS_UNKNOWN platformer-2d brings @gwenjs/camera9d, which is not the npm package of another entry of registry.json',
      ),
      result.out,
    )
    assert.ok(!result.out.includes('brings @gwenjs/input,'), result.out)
  })

  it('exits 1 when a kit brings itself', async () => {
    const result = await validate([...plugins, kit(['@gwenjs/input', '@gwenjs/platformer-2d'])])
    assert.equal(result.code, 1)
    assert.match(result.out, /REGISTRY:BRINGS_UNKNOWN platformer-2d brings @gwenjs\/platformer-2d/)
  })
})

/** npm asks a registry of this machine: no network. The packages are the ones of `peersOf`. */
describe('pnpm validate --registry with a kit', () => {
  async function againstRegistry(modules, peersOf) {
    const server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '').slice(1))
      const peers = { '@gwenjs/core': RANGE, ...peersOf[name] }
      // camera2d is an optional peer, as in the real kit: `brings` lists it too.
      const meta = peers['@gwenjs/camera2d'] ? { peerDependenciesMeta: { '@gwenjs/camera2d': { optional: true } } } : {}
      const manifest = { name, version: '1.0.0', peerDependencies: peers, ...meta }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name, 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': manifest } }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      return await validate(modules, ['--registry', `http://127.0.0.1:${server.address().port}/`])
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }
  const framework = { '@gwenjs/kit': RANGE, '@gwenjs/schema': RANGE }

  it('exits 1 with both lists when brings differs from the peers of the published kit', async () => {
    const result = await againstRegistry([...plugins, plugin('audio'), kit(['@gwenjs/input', '@gwenjs/audio'])], {
      '@gwenjs/platformer-2d': { ...framework, '@gwenjs/input': '^0.2.0', '@gwenjs/camera2d': '^0.2.0' },
    })
    assert.equal(result.code, 1)
    assert.ok(
      result.out.includes(
        'platformer-2d: REGISTRY:BRINGS_MISMATCH @gwenjs/platformer-2d@latest peers on the plugins [@gwenjs/camera2d, @gwenjs/input], registry.json brings [@gwenjs/audio, @gwenjs/input]',
      ),
      result.out,
    )
  })

  it('accepts the peers in any order, the optional ones too, without the framework ones, and compares no plugin', async () => {
    const result = await againstRegistry([...plugins, kit(['@gwenjs/input', '@gwenjs/camera2d'])], {
      '@gwenjs/platformer-2d': { ...framework, '@gwenjs/camera2d': '^0.2.0', '@gwenjs/input': '^0.2.0' },
      '@gwenjs/camera2d': { '@gwenjs/input': '^0.2.0' },
    })
    // The packages of this registry have no ./module: the check did run, and says that only.
    assert.match(result.out, /platformer-2d: REGISTRY:MODULE_ENTRY_MISSING/)
    assert.doesNotMatch(result.out, /BRINGS_MISMATCH|PEER_UNKNOWN/)
  })

  it('exits 1 and names a @gwenjs peer that is neither an entry nor a base package', async () => {
    const result = await againstRegistry([...plugins, kit(['@gwenjs/input'])], {
      '@gwenjs/platformer-2d': { ...framework, '@gwenjs/input': '^0.2.0', '@gwenjs/ghost': '^0.1.0', 'acme-fx': '^1.0.0' },
    })
    assert.equal(result.code, 1)
    assert.ok(
      result.out.includes(
        'platformer-2d: REGISTRY:PEER_UNKNOWN @gwenjs/platformer-2d@latest peers on @gwenjs/ghost, which has no entry and is not a base package (@gwenjs/core, @gwenjs/kit, @gwenjs/schema)',
      ),
      result.out,
    )
    // Known limit, in the guide: a package of another author may be a library, so it is not reported.
    assert.doesNotMatch(result.out, /acme-fx|BRINGS_MISMATCH/)
  })
})

describe('kits in the guides and in the CI', () => {
  it('documents kind, brings and their errors in each guide, French included', () => {
    for (const file of ['.github/CONTRIBUTING.md', 'docs/contributing.md', 'docs/fr/contributing.md']) {
      const text = readFileSync(join(root, file), 'utf8')
      for (const word of ['"kind": "kit"', '"brings": [', 'REGISTRY:BRINGS_UNKNOWN', 'REGISTRY:BRINGS_MISMATCH', 'REGISTRY:PEER_UNKNOWN']) {
        assert.ok(text.includes(word), `${file} names ${word}`)
      }
    }
  })

  it('runs the browser suite and the published CLI in the CI, and neither in pnpm test', () => {
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    assert.equal(scripts.test, 'node --test scripts/*.test.mjs')
    for (const name of ['test:site', 'test:published']) {
      assert.ok(scripts[name], `package.json has ${name}`)
      assert.match(workflow, new RegExp(`run: pnpm ${name}\\n`))
    }
  })
})
