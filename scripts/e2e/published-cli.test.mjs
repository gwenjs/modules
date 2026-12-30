// Needs the network: it installs the CLI of npm. Not part of `pnpm test`.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
/** The version on npm that knows nothing of kits. Never raise it: an older CLI is the point. */
const OLD_CLI = '@gwenjs/cli@0.1.0'

const real = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'))
const kit = {
  ...real.modules.find((m) => m.name === 'input'),
  name: 'test-kit',
  npm: '@acme/test-kit',
  kind: 'kit',
  brings: ['@gwenjs/physics2d', '@gwenjs/input'],
}

describe('the CLI published before the kits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-old-cli-'))
  let served = 0
  let server
  before(async () => {
    server = createServer((_, res) => {
      served += 1
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...real, modules: [...real.modules, kit] }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    // The CLI has the address of `main` in its code: only this address goes to the registry of the test.
    writeFileSync(
      join(dir, 'redirect.mjs'),
      `const real = globalThis.fetch
globalThis.fetch = (url, init) =>
  real(String(url).endsWith('/gwenjs/modules/main/registry.json') ? 'http://127.0.0.1:${server.address().port}/' : url, init)`,
    )
    writeFileSync(join(dir, 'package.json'), '{"private":true}')
    await run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', OLD_CLI], { cwd: dir })
  })
  after(async () => {
    await new Promise((resolve) => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads a registry that lists a kit, and offers the kit and the plugins', async () => {
    const asked = '@acme/test-kit,@gwenjs/input,@acme/unknown'
    const bin = join(dir, 'node_modules/@gwenjs/cli/bin.js')
    const { stdout, stderr } = await run(
      process.execPath,
      ['--import', join(dir, 'redirect.mjs'), bin, 'init', 'my-game', '--modules', asked],
      { cwd: dir, env: { ...process.env, GWEN_REGISTRY_CACHE_PATH: join(dir, 'cache.json') } },
    )
    const out = stdout + stderr
    assert.equal(served, 1, out)
    assert.doesNotMatch(out, /bundled offline list/)
    const config = readFileSync(join(dir, 'my-game/gwen.config.ts'), 'utf8')
    assert.match(config, /@acme\/test-kit/)
    assert.match(config, /@gwenjs\/input/)
    // It checks each name against the list it read: a name out of the list is left out.
    assert.match(out, /Unknown module "@acme\/unknown" ignored/)
    assert.doesNotMatch(config, /@acme\/unknown/)
  })
})
