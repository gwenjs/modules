import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'registry-pending-'))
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
const kit = (brings) => plugin('platformer-2d', { kind: 'kit', brings })
const npmCache = tempDir()

/** `pnpm validate` on the real script and schema, with these two files. */
async function validate({ registry, pending, args = [] }) {
  const dir = tempDir()
  mkdirSync(join(dir, 'scripts'))
  for (const file of ['scripts/validate.mjs', 'scripts/contract.mjs', 'schema.json']) copyFileSync(join(root, file), join(dir, file))
  const header = { version: '1', generatedAt: '2026-12-01T00:00:00.000Z' }
  writeFileSync(join(dir, 'registry.json'), JSON.stringify({ ...header, modules: registry }))
  if (pending) writeFileSync(join(dir, 'pending.json'), pending === 'null' ? pending : JSON.stringify(pending))
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
  const inherited = Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key))
  const env = {
    ...Object.fromEntries(inherited),
    npm_config_userconfig: '/nonexistent/user.npmrc',
    npm_config_globalconfig: '/nonexistent/global.npmrc',
    npm_config_cache: npmCache,
    npm_config_fetch_retries: '0',
  }
  try {
    const { stdout, stderr } = await run(process.execPath, ['scripts/validate.mjs', ...args], { cwd: dir, env })
    return { code: 0, out: stdout + stderr }
  } catch (error) {
    return { code: error.code, out: error.stdout + error.stderr }
  }
}

describe('pending.json', () => {
  const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))

  it('holds the platformer kit with the plugins it brings, and registry.json does not show it', () => {
    assert.ok(existsSync(join(root, 'pending.json')), 'there is a pending.json')
    const { modules } = read('pending.json')
    assert.deepEqual(modules.find((m) => m.name === 'platformer-2d'), {
      name: 'platformer-2d',
      displayName: 'Platformer 2D',
      description: 'Kit for 2D platformers: a hero that runs and jumps, levels, enemies, coins and doors',
      npm: '@gwenjs/platformer-2d',
      repo: 'gwenjs/platformer-2d',
      website: 'https://github.com/gwenjs/platformer-2d',
      category: 'Other',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: RANGE },
      kind: 'kit',
      brings: ['@gwenjs/physics2d', '@gwenjs/camera2d', '@gwenjs/input', '@gwenjs/renderer-html'],
      hookNamespace: 'platformer',
    })
    // The site and the CLI read registry.json only.
    const shown = read('registry.json').modules.map((m) => m.npm)
    assert.deepEqual(modules.filter((m) => shown.includes(m.npm)), [])
    assert.ok(modules.some((m) => m.name === 'sprite'))
  })
})

describe('pnpm validate with a pending.json', () => {
  it('accepts a pending kit that brings a public plugin and a pending one', async () => {
    const pending = { modules: [plugin('sprite'), kit(['@gwenjs/input', '@gwenjs/sprite'])] }
    const result = await validate({ registry: [plugin('input')], pending })
    assert.equal(result.code, 0, result.out)
    assert.match(result.out, /pending\.json is valid — 2 modules/)
  })

  it('refuses a pending entry with a wrong field, a taken name or an unknown plugin, and names the file', async () => {
    for (const [modules, expected] of [
      [[plugin('sprite', { category: 'Sprites' })], /pending\.json failed schema validation:[^]*\/modules\/0\/category/],
      [[plugin('input')], /Duplicate module names in registry\.json with pending\.json: input/],
      [null, /pending\.json failed schema validation:[^]*must have required property 'modules'/],
      [[kit(['@gwenjs/camera9d'])], /error\(s\) in registry\.json with pending\.json:[^]*REGISTRY:BRINGS_UNKNOWN platformer-2d brings @gwenjs\/camera9d/],
    ]) {
      const result = await validate({ registry: [plugin('input')], pending: modules ? { modules } : 'null' })
      assert.equal(result.code, 1, result.out)
      assert.match(result.out, expected)
    }
  })

  it('refuses presets in pending.json: nothing would read them', async () => {
    const result = await validate({ registry: [plugin('input')], pending: { modules: [], presets: [{ name: 'x', modules: ['@gwenjs/input'] }] } })
    assert.equal(result.code, 1, result.out)
    assert.match(result.out, /pending\.json holds modules only: a preset goes in registry\.json/)
  })

  it('says nothing of a pending.json that is not there', async () => {
    const result = await validate({ registry: [plugin('input')] })
    assert.equal(result.code, 0, result.out)
    assert.doesNotMatch(result.out, /pending\.json/)
  })

  it('refuses a public kit that brings a pending plugin: the site would name a package that npm does not have', async () => {
    const result = await validate({ registry: [kit(['@gwenjs/sprite'])], pending: { modules: [plugin('sprite')] } })
    assert.equal(result.code, 1, result.out)
    assert.match(result.out, /error\(s\) in registry\.json:[^]*REGISTRY:BRINGS_UNKNOWN platformer-2d brings @gwenjs\/sprite/)
  })
})

/** npm asks a registry of this machine: no network. It has the packages of `peersOf`, and no other. */
describe('pnpm validate against a registry with a pending.json', () => {
  async function against(peersOf, tag, pending, registry = [plugin('input')]) {
    const server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '').slice(1))
      if (peersOf[name] === 'down') return void res.writeHead(500).end()
      if (!peersOf[name]) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      const manifest = { name, version: '1.0.0', peerDependencies: { '@gwenjs/core': RANGE, ...peersOf[name] } }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name, 'dist-tags': { [tag]: '1.0.0' }, versions: { '1.0.0': manifest } }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}/`
    try {
      const args = ['--tag', tag, '--registry', url]
      return { url, ...(await validate({ registry, pending: { modules: pending }, args })) }
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }
  const published = { '@gwenjs/input': {}, '@gwenjs/platformer-2d': { '@gwenjs/input': '^0.2.0' } }

  it('compares a pending kit with its package at any tag but latest, and names its file', async () => {
    const pending = [plugin('sprite'), kit(['@gwenjs/input', '@gwenjs/sprite'])]
    const results = await Promise.all(['integration', 'next'].map((tag) => against(published, tag, pending)))
    for (const { code, out } of results) {
      assert.equal(code, 1)
      assert.match(
        out,
        /platformer-2d \(pending\.json\): REGISTRY:BRINGS_MISMATCH .* peers on the plugins \[@gwenjs\/input\], pending\.json brings \[@gwenjs\/input, @gwenjs\/sprite\]/,
      )
      assert.match(out, /sprite \(pending\.json\): REGISTRY:PACKAGE_NOT_FOUND/)
      assert.match(out, /• input: REGISTRY:MODULE_ENTRY_MISSING/)
      assert.doesNotMatch(out, /⚠/, 'the stack is not npm: nothing to move')
    }
  })

  it('names pending.json in each error that compares a pending entry with its package', async () => {
    const fx = plugin('fx', { type: 'community', extends: ['input'], provides: ['fx'], hookNamespace: 'fx', version: '^9.0.0' })
    const { out } = await against({ '@gwenjs/input': {}, '@gwenjs/fx': { '@gwenjs/core': '^0.2.2' } }, 'integration', [fx])
    const lines = out.split('\n').filter((line) => line.includes('• fx (pending.json)') && !line.includes('MODULE_ENTRY_MISSING'))
    assert.deepEqual(lines.map((line) => /REGISTRY:(\w+)/.exec(line)?.[1]).sort(), [
      'COMPAT_RANGE_MISMATCH',
      'CONTRACT_MISMATCH',
      'CONTRACT_MISMATCH',
      'EXTENDS_MISMATCH',
      'VERSION_MISMATCH',
    ])
    for (const line of lines) assert.match(line, /, (which does not satisfy )?pending\.json (says|version) /)
  })

  it('at latest, warns for the pending entry that is out, and asks nothing of the other one', async () => {
    const { url, out } = await against(published, 'latest', [plugin('sprite'), kit(['@gwenjs/input'])])
    assert.ok(
      out.includes(`⚠ pending.json: @gwenjs/platformer-2d@latest is on ${url}: move the entry platformer-2d to registry.json`),
      out,
    )
    assert.doesNotMatch(out, /sprite/)
    // A warning only: the errors are the ones of registry.json.
    assert.match(out, /1 resolution error\(s\)[^]*• input: REGISTRY:MODULE_ENTRY_MISSING/)
  })

  it('at latest, exits 0 when the pending entries are the only thing to say', async () => {
    const { url, code, out } = await against({ '@gwenjs/sprite': {}, '@gwenjs/audio': 'down' }, 'latest', [plugin('sprite'), plugin('audio')], [])
    assert.equal(code, 0, out)
    assert.match(out, /⚠ pending\.json: @gwenjs\/sprite@latest is on /)
    // No answer is not "not published": it says so, or the warning would be lost in silence.
    assert.ok(out.includes(`⚠ pending.json: cannot tell if @gwenjs/audio@latest is on ${url} (npm E500)`), out)
  })
})

describe('pending.json in the guides', () => {
  it('says where an entry waits for npm, French included', () => {
    for (const file of ['CONTRIBUTING.md', 'docs/contributing.md', 'docs/fr/contributing.md']) {
      assert.match(readFileSync(join(root, file), 'utf8'), /`pending\.json`/, file)
    }
  })
})
