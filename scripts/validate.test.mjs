import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mod = await import('./validate.mjs')
const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'))
const pendingFile = join(root, 'pending.json')
const pending = existsSync(pendingFile) ? JSON.parse(readFileSync(pendingFile, 'utf8')) : { modules: [] }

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

  it('lists the ten official plugins with their npm names and categories', () => {
    const rows = Object.values(byName).map((m) => `${m.name} ${m.npm} ${m.category}`)
    assert.deepEqual(rows.sort(), [
      'assets @gwenjs/assets Other',
      'audio @gwenjs/audio Audio',
      'camera2d @gwenjs/camera2d Rendering',
      'camera3d @gwenjs/camera3d Rendering',
      'input @gwenjs/input Input',
      'inspector @gwenjs/inspector Debug',
      'physics2d @gwenjs/physics2d Physics',
      'physics3d @gwenjs/physics3d Physics',
      'renderer-html @gwenjs/renderer-html Rendering',
      'renderer-three @gwenjs/renderer-three Rendering',
    ])
  })

  it('points every plugin at the repository that publishes it', () => {
    const repos = Object.fromEntries(Object.values(byName).map((m) => [m.name, m.repo]))
    assert.deepEqual(repos, {
      assets: 'gwenjs/assets',
      physics2d: 'gwenjs/gwen',
      physics3d: 'gwenjs/gwen',
      input: 'gwenjs/input',
      'renderer-html': 'gwenjs/renderer-html',
      camera2d: 'gwenjs/camera2D',
      camera3d: 'gwenjs/camera3D',
      'renderer-three': 'gwenjs/renderer-three',
      inspector: 'gwenjs/inspector',
      audio: 'gwenjs/audio',
    })
  })

  it('declares ^1.0.0-alpha.0 as compatibility.gwen on every entry', () => {
    assert.equal(registry.modules.length, 10)
    for (const m of registry.modules) assert.equal(m.compatibility.gwen, '^1.0.0-alpha.0', m.name)
  })

  it('declares the contract of every plugin as its package publishes it', () => {
    const contract = Object.fromEntries(
      Object.values(byName).map((m) => [
        m.name,
        { provides: m.provides, requires: m.requires, hookNamespace: m.hookNamespace, version: m.version },
      ]),
    )
    assert.deepEqual(JSON.parse(JSON.stringify(contract)), {
      physics2d: {},
      physics3d: {},
      input: {
        provides: ['input', 'player:0', 'player:1', 'player:2', 'player:3'],
        hookNamespace: 'input',
        version: '^0.1.0',
      },
      'renderer-html': {
        provides: ['renderer:html', 'renderer-html:extension'],
        requires: { services: ['layerManager', 'viewportManager', 'transform:2d'], optional: ['cameraManager', 'screenService'] },
        hookNamespace: 'renderer-html',
      },
      camera2d: {
        provides: ['camera2d:extension'],
        requires: { plugins: ['camera-core'], optional: ['layerManager'] },
        hookNamespace: 'camera2d',
      },
      camera3d: {
        provides: ['camera3d'],
        requires: { plugins: ['camera-core'], services: ['viewportManager'] },
        hookNamespace: 'camera3d',
      },
      'renderer-three': {
        provides: ['renderer:three'],
        requires: { services: ['layerManager', 'transform:2d', 'transform:3d'] },
      },
      assets: { provides: ['assets', 'assets:extension'], hookNamespace: 'assets' },
      inspector: { requires: { services: ['introspection'] } },
      audio: {
        provides: ['audio'],
        requires: { optional: ['assets', 'cameraManager', 'screenService', 'viewportManager'] },
      },
    })
  })

  it('declares a default preset that lists registry entries by npm name', () => {
    assert.deepEqual(registry.presets, [{ name: 'default', modules: ['@gwenjs/input'] }])
    for (const preset of registry.presets ?? []) {
      for (const npm of preset.modules) assert.ok(registry.modules.some((m) => m.npm === npm), npm)
    }
  })
})

describe('the renderer-three entry', () => {
  const entry = registry.modules.find((m) => m.name === 'renderer-three')
  const peers = { '@gwenjs/core': '^1.0.0-alpha.0', '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' }
  const gwen = { type: 'plugin', provides: ['renderer:three'], requires: { services: ['layerManager', 'transform:2d', 'transform:3d'] } }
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
      provides: ['renderer:three'],
      requires: { services: ['layerManager', 'transform:2d', 'transform:3d'] },
    })
  })

  it('is checked through the peer range of the package, like every other satellite', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    assert.deepEqual(checkEntry(found(), manifest, goodModule('@gwenjs/renderer-three'), context), [])
  })

  it('is reported as REGISTRY:COMPAT_RANGE_MISMATCH when the package peers on another core range', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { ...peers, '@gwenjs/core': '^0.2.2' }, gwen }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/renderer-three'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/renderer-three@integration peer @gwenjs\/core is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('is reported as REGISTRY:MODULE_NAME_MISMATCH when meta.name is not the npm name', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    const errors = checkEntry(found(), manifest, { isModule: true, name: 'renderer-three' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is renderer-three, expected @gwenjs\/renderer-three/)
  })
})

describe('the assets entry', () => {
  const entry = registry.modules.find((m) => m.name === 'assets')
  const peers = { '@gwenjs/core': '^1.0.0-alpha.0', '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' }
  const gwen = { type: 'plugin', hookNamespace: 'assets', provides: ['assets', 'assets:extension'] }
  const found = () => {
    assert.ok(entry, 'registry.json has an assets entry')
    return entry
  }

  it('declares the fields of the ticket', () => {
    assert.deepEqual(found(), {
      name: 'assets',
      displayName: 'Assets',
      description: 'Typed asset references loaded during the scene preload, cached per engine',
      npm: '@gwenjs/assets',
      repo: 'gwenjs/assets',
      website: 'https://gwenjs.github.io/assets/',
      category: 'Other',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
      provides: ['assets', 'assets:extension'],
      hookNamespace: 'assets',
    })
  })

  it('is checked through the peer range of the package, like every other satellite', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    assert.deepEqual(checkEntry(found(), manifest, goodModule('@gwenjs/assets'), context), [])
  })

  it('is reported as REGISTRY:COMPAT_RANGE_MISMATCH when the package peers on another core range', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { ...peers, '@gwenjs/core': '^0.2.2' }, gwen }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/assets'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/assets@integration peer @gwenjs\/core is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('is reported as REGISTRY:MODULE_NAME_MISMATCH when meta.name is not the npm name', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    const errors = checkEntry(found(), manifest, { isModule: true, name: 'assets' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is assets, expected @gwenjs\/assets$/)
  })
})

describe('the inspector entry', () => {
  const entry = registry.modules.find((m) => m.name === 'inspector')
  const peers = { '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' }
  const gwen = { type: 'plugin', requires: { services: ['introspection'] } }
  const found = () => {
    assert.ok(entry, 'registry.json has an inspector entry')
    return entry
  }

  it('declares the fields of the ticket', () => {
    assert.deepEqual(found(), {
      name: 'inspector',
      displayName: 'Inspector',
      description: 'Read-only dev-time inspector: scene, systems, plugins, services and hooks in a toggleable panel',
      npm: '@gwenjs/inspector',
      repo: 'gwenjs/inspector',
      website: 'https://github.com/gwenjs/inspector',
      category: 'Debug',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
      requires: { services: ['introspection'] },
    })
  })

  it('is checked through its kit peer, which is the only range it peers on', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    assert.deepEqual(checkEntry(found(), manifest, goodModule('@gwenjs/inspector'), context), [])
  })

  it('is reported as REGISTRY:COMPAT_RANGE_MISMATCH when the package peers on another kit range', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { ...peers, '@gwenjs/kit': '^0.2.2' }, gwen }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/inspector'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/inspector@integration peer @gwenjs\/kit is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('is reported as REGISTRY:MODULE_NAME_MISMATCH when meta.name is not the npm name', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    const errors = checkEntry(found(), manifest, { isModule: true, name: 'inspector' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is inspector, expected @gwenjs\/inspector$/)
  })

  it('is reported as REGISTRY:CONTRACT_MISMATCH when the package requires another service', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen: { ...gwen, requires: { services: ['layerManager'] } } }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/inspector'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:CONTRACT_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/inspector@integration gwen.requires.services is [layerManager], registry.json says [introspection]',
    )
  })
})

describe('the renderer-canvas entry', () => {
  const entry = pending.modules.find((m) => m.name === 'renderer-canvas')
  const services = ['layerManager', 'screenService', 'transform:2d', 'viewportManager']
  const lines = (gwen) => {
    assert.ok(entry, 'pending.json has a renderer-canvas entry')
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' }, gwen }
    const errors = api().checkEntry(entry, manifest, goodModule('@gwenjs/renderer-canvas'), { ...context, file: 'pending.json' })
    return errors.map((e) => `${e.code} ${e.message}`)
  }

  it('declares the fields of the package', () => {
    assert.deepEqual(entry, {
      name: 'renderer-canvas',
      displayName: 'Canvas Renderer',
      description: '2D canvas renderer: boxes and pictures on one canvas, with HUD texts over it',
      npm: '@gwenjs/renderer-canvas',
      repo: 'gwenjs/renderer-canvas',
      website: 'https://github.com/gwenjs/renderer-canvas',
      category: 'Rendering',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
      provides: ['renderer:canvas'],
      requires: { services },
    })
  })

  it('is accepted with the contract of the package, and reported when the package asks for another service', () => {
    const gwen = { type: 'plugin', provides: ['renderer:canvas'], requires: { services } }
    assert.deepEqual(lines(gwen), [])
    assert.deepEqual(lines({ ...gwen, requires: { services: [...services, 'cameraManager'] } }), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/renderer-canvas@integration gwen.requires.services is [cameraManager, layerManager, screenService, transform:2d, viewportManager], pending.json says [layerManager, screenService, transform:2d, viewportManager]',
    ])
  })
})

describe('the sprite entry', () => {
  const entry = pending.modules.find((m) => m.name === 'sprite')
  const ask = (peers) => {
    assert.ok(entry, 'pending.json has a sprite entry')
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen: { type: 'plugin' } }
    return api().checkEntry(entry, manifest, goodModule('@gwenjs/sprite'), context)
  }

  it('declares the fields of the package', () => {
    assert.deepEqual(entry, {
      name: 'sprite',
      displayName: 'Sprite',
      description: 'Sprite sheets and their named clips, for any renderer',
      npm: '@gwenjs/sprite',
      repo: 'gwenjs/sprite',
      website: 'https://github.com/gwenjs/sprite',
      category: 'Rendering',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
    })
  })

  const lines = (peers) => ask(peers).map((e) => `${e.code} ${e.message}`)

  it('is accepted on its core peer alone', () => {
    assert.deepEqual(lines({ '@gwenjs/core': '^1.0.0-alpha.0' }), [])
  })

  it('is reported when the package peers on another core range, or on no core at all', () => {
    assert.deepEqual(lines({ '@gwenjs/core': '^0.2.2', '@gwenjs/kit': '^1.0.0-alpha.0' }), [
      'REGISTRY:COMPAT_RANGE_MISMATCH @gwenjs/sprite@integration peer @gwenjs/core is ^0.2.2, registry.json says ^1.0.0-alpha.0',
    ])
    assert.deepEqual(lines({ '@gwenjs/kit': '^1.0.0-alpha.0' }), [
      'REGISTRY:COMPAT_RANGE_MISMATCH @gwenjs/sprite@integration peer @gwenjs/core is undefined, registry.json says ^1.0.0-alpha.0',
    ])
  })
})

describe('the audio entry', () => {
  const entry = registry.modules.find((m) => m.name === 'audio')
  const peers = { '@gwenjs/core': '^1.0.0-alpha.0', '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' }
  const optional = ['assets', 'cameraManager', 'screenService', 'viewportManager']
  const gwen = { type: 'plugin', provides: ['audio'], requires: { optional } }
  const found = () => {
    assert.ok(entry, 'registry.json has an audio entry')
    return entry
  }

  it('declares the fields of the ticket', () => {
    assert.deepEqual(found(), {
      name: 'audio',
      displayName: 'Audio',
      description: 'Buses, playback and 2D/3D spatialisation on Web Audio',
      npm: '@gwenjs/audio',
      repo: 'gwenjs/audio',
      website: 'https://github.com/gwenjs/audio',
      category: 'Audio',
      type: 'official',
      deprecated: false,
      compatibility: { gwen: '^1.0.0-alpha.0' },
      provides: ['audio'],
      requires: { optional },
    })
  })

  it('is checked through the core peer of the package, not the kit allow-list', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    assert.deepEqual(checkEntry(found(), manifest, goodModule('@gwenjs/audio'), context), [])
  })

  it('is reported as REGISTRY:COMPAT_RANGE_MISMATCH when the package peers on another core range', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { ...peers, '@gwenjs/core': '^0.2.2' }, gwen }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/audio'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/audio@integration peer @gwenjs\/core is \^0\.2\.2, registry\.json says \^1\.0\.0-alpha\.0/)
  })

  it('is reported as REGISTRY:MODULE_NAME_MISMATCH when meta.name is not the npm name', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: peers, gwen }
    const errors = checkEntry(found(), manifest, { isModule: true, name: 'audio' }, context)
    assert.deepEqual(codes(errors), ['REGISTRY:MODULE_NAME_MISMATCH'])
    assert.match(errors[0].message, /meta\.name is audio, expected @gwenjs\/audio$/)
  })

  it('is reported as REGISTRY:CONTRACT_MISMATCH when the package drops an optional service', () => {
    const { checkEntry } = api()
    const manifest = {
      ...withModuleEntry,
      peerDependencies: peers,
      gwen: { ...gwen, requires: { optional: ['assets', 'cameraManager', 'screenService'] } },
    }
    const errors = checkEntry(found(), manifest, goodModule('@gwenjs/audio'), context)
    assert.deepEqual(codes(errors), ['REGISTRY:CONTRACT_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/audio@integration gwen.requires.optional is [assets, cameraManager, screenService], registry.json says [assets, cameraManager, screenService, viewportManager]',
    )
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
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.3' } }
    assert.deepEqual(checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context), [])
  })

  it('a monorepo entry stamped by the stack harness passes', () => {
    const { checkEntry } = api()
    const range = '^1.0.0-integration.20261201082923.gd69acf0'
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': range } }
    assert.deepEqual(checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context), [])
  })

  it('a monorepo entry with a core peer ^0.2.2 is reported as REGISTRY:COMPAT_RANGE_MISMATCH', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^0.2.2' } }
    const errors = checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/physics2d@integration depends on @gwenjs/core ^0.2.2, which does not satisfy ^1.0.0-alpha.0',
    )
  })

  it('a monorepo entry with no core peer, or core only in dependencies, is reported as REGISTRY:COMPAT_RANGE_MISMATCH', () => {
    const { checkEntry } = api()
    const manifest = { ...withModuleEntry, dependencies: { '@gwenjs/core': '^1.0.0-alpha.3' } }
    const errors = checkEntry(monorepoEntry, manifest, goodModule(monorepoEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    const none = checkEntry(monorepoEntry, { ...withModuleEntry }, goodModule(monorepoEntry.npm), context)
    assert.equal(
      none[0].message,
      '@gwenjs/physics2d@integration depends on @gwenjs/core undefined, which does not satisfy ^1.0.0-alpha.0',
    )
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

describe('checkEntry kit-peer plugins', () => {
  const inspectorEntry = {
    name: 'inspector',
    npm: '@gwenjs/inspector',
    repo: 'gwenjs/inspector',
    type: 'official',
    compatibility: { gwen: '^1.0.0-alpha.0' },
  }
  const withPeers = (peerDependencies) => ({ ...withModuleEntry, peerDependencies })

  it('an official inspector whose kit peer equals compatibility.gwen passes without a core peer', () => {
    const { checkEntry } = api()
    const manifest = withPeers({ '@gwenjs/kit': '^1.0.0-alpha.0', '@gwenjs/schema': '^0.1.1' })
    assert.deepEqual(checkEntry(inspectorEntry, manifest, goodModule(inspectorEntry.npm), context), [])
  })

  it('an official inspector whose kit peer is on another range is reported on @gwenjs/kit', () => {
    const { checkEntry } = api()
    const manifest = withPeers({ '@gwenjs/kit': '^0.2.2' })
    const errors = checkEntry(inspectorEntry, manifest, goodModule(inspectorEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/inspector@integration peer @gwenjs/kit is ^0.2.2, registry.json says ^1.0.0-alpha.0',
    )
  })

  it('an official inspector without a kit peer is reported even when it has a matching core peer', () => {
    const { checkEntry } = api()
    const manifest = withPeers({ '@gwenjs/core': '^1.0.0-alpha.0' })
    const errors = checkEntry(inspectorEntry, manifest, goodModule(inspectorEntry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/inspector@integration peer @gwenjs/kit is undefined, registry.json says ^1.0.0-alpha.0',
    )
  })

  it('the range compared is the one of the entry', () => {
    const { checkEntry } = api()
    const entry = { ...inspectorEntry, compatibility: { gwen: '^1.0.0-beta.1' } }
    const manifest = withPeers({ '@gwenjs/kit': '^1.0.0-beta.1' })
    assert.deepEqual(checkEntry(entry, manifest, goodModule(entry.npm), context), [])
  })

  it('an official plugin outside the list with only a kit peer is still reported on @gwenjs/core', () => {
    const { checkEntry } = api()
    const entry = { ...satelliteEntry, type: 'official' }
    const manifest = withPeers({ '@gwenjs/kit': '^1.0.0-alpha.0' })
    const errors = checkEntry(entry, manifest, goodModule(entry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/input@integration peer @gwenjs/core is undefined, registry.json says ^1.0.0-alpha.0',
    )
  })

  it('a community entry named @gwenjs/inspector with only a kit peer is still reported on @gwenjs/core', () => {
    const { checkEntry } = api()
    const entry = { ...inspectorEntry, type: 'community' }
    const manifest = withPeers({ '@gwenjs/kit': '^1.0.0-alpha.0' })
    const errors = checkEntry(entry, manifest, goodModule(entry.npm), context)
    assert.deepEqual(codes(errors), ['REGISTRY:COMPAT_RANGE_MISMATCH'])
    assert.equal(
      errors[0].message,
      '@gwenjs/inspector@integration peer @gwenjs/core is undefined, registry.json says ^1.0.0-alpha.0',
    )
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
        return { ...withModuleEntry, peerDependencies: { '@gwenjs/core': '^0.2.2' } }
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

describe('checkResolution of the template of a preset', () => {
  const npm = '@gwenjs/platformer-2d'
  const presets = [{ name: 'default', modules: [] }, { name: 'platformer', modules: [], template: { npm, version: '^0.1.0' } }]
  const check = (manifest) =>
    api().checkResolution({ modules: [], presets }, { ...context, resolver: { manifest, loadModules: async () => ({}) } })

  it('accepts a published package in the range, and asks for it at the tag', async () => {
    const asked = []
    const errors = await check(async (spec) => {
      asked.push(spec)
      return { version: '0.1.3' }
    })
    assert.deepEqual(errors, [])
    assert.deepEqual(asked, [`${npm}@integration`])
  })

  it('reports a package that is not published as REGISTRY:PACKAGE_NOT_FOUND naming the preset', async () => {
    assert.deepEqual(await check(async () => undefined), [
      { entry: 'platformer', code: 'REGISTRY:PACKAGE_NOT_FOUND', message: `template of preset platformer: ${npm}@integration is not on ${REGISTRY_URL}` },
    ])
  })

  it('reports a registry that cannot be reached with the npm code', async () => {
    const errors = await check(async () => {
      throw new Error('ECONNREFUSED')
    })
    assert.deepEqual(errors, [
      {
        entry: 'platformer',
        code: 'REGISTRY:PACKAGE_NOT_FOUND',
        message: `template of preset platformer: ${npm}@integration is not on ${REGISTRY_URL} (npm ECONNREFUSED)`,
      },
    ])
  })

  it('reports a version out of the range as REGISTRY:VERSION_MISMATCH naming the preset', async () => {
    assert.deepEqual(await check(async () => ({ version: '0.2.0' })), [
      {
        entry: 'platformer',
        code: 'REGISTRY:VERSION_MISMATCH',
        message: `template of preset platformer: ${npm}@integration version is 0.2.0, which does not satisfy registry.json version ^0.1.0`,
      },
    ])
  })
})

describe('the packages loadModules installs', () => {
  const peers = {
    '@gwenjs/core': '^1.0.0-alpha.0',
    '@gwenjs/kit': '^1.0.0-alpha.0',
    '@gwenjs/physics-core': '^1.0.0-alpha.0',
    'left-pad': '^1.0.0',
  }
  const manifestOf = (peerDependencies) => ({ ...withModuleEntry, peerDependencies })

  it('adds the @gwenjs/ peers of a monorepo entry at the tag, beside the entry and the kit', async () => {
    assert.equal(typeof mod.installSpecs, 'function', 'validate.mjs exports installSpecs')
    const seen = []
    const resolver = {
      manifest: async () => manifestOf(peers),
      loadModules: async (entries) => {
        seen.push(...entries)
        return { '@gwenjs/physics2d': goodModule('@gwenjs/physics2d') }
      },
    }
    await mod.checkResolution({ modules: [monorepoEntry] }, { ...context, resolver })
    assert.deepEqual([...mod.installSpecs(seen, 'integration')].sort(), [
      '@gwenjs/core@integration',
      '@gwenjs/kit@integration',
      '@gwenjs/physics-core@integration',
      '@gwenjs/physics2d@integration',
    ])
  })

  it('leaves out the peers of a satellite entry', async () => {
    assert.equal(typeof mod.installSpecs, 'function', 'validate.mjs exports installSpecs')
    const seen = []
    const resolver = {
      manifest: async () => manifestOf({ ...peers, '@gwenjs/math': '^0.1.1' }),
      loadModules: async (entries) => {
        seen.push(...entries)
        return { '@gwenjs/input': goodModule('@gwenjs/input') }
      },
    }
    await mod.checkResolution({ modules: [satelliteEntry] }, { ...context, resolver })
    assert.deepEqual([...mod.installSpecs(seen, 'integration')].sort(), [
      '@gwenjs/input@integration',
      '@gwenjs/kit@integration',
    ])
  })

  it('installs each package once when entries share a peer, and none when a monorepo entry has no peer', () => {
    assert.equal(typeof mod.installSpecs, 'function', 'validate.mjs exports installSpecs')
    const a = { ...monorepoEntry, peers: ['@gwenjs/core', '@gwenjs/kit'] }
    const b = { ...monorepoEntry, name: 'physics3d', npm: '@gwenjs/physics3d', peers: ['@gwenjs/core'] }
    assert.deepEqual([...mod.installSpecs([a, b], 'x')].sort(), [
      '@gwenjs/core@x',
      '@gwenjs/kit@x',
      '@gwenjs/physics2d@x',
      '@gwenjs/physics3d@x',
    ])
    assert.deepEqual([...mod.installSpecs([monorepoEntry], 'x')].sort(), ['@gwenjs/kit@x', '@gwenjs/physics2d@x'])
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

/** Fixtures of the extension model: an official base and the community plugins that extend it. */
const community = (name, extra = {}) => ({
  name,
  displayName: name,
  description: `The ${name} plugin`,
  npm: `gwen-${name}`,
  repo: `acme/gwen-${name}`,
  website: '',
  category: 'Rendering',
  type: 'community',
  deprecated: false,
  compatibility: { gwen: '^1.0.0-alpha.0' },
  ...extra,
})
const official = (name, extra = {}) =>
  community(name, { npm: `@gwenjs/${name}`, repo: `gwenjs/${name}`, type: 'official', ...extra })
const registryOf = (...modules) => ({ version: '1', generatedAt: '2026-12-01T00:00:00.000Z', modules })
const htmlBase = official('renderer-html')
const htmlFx = community('html-fx', { extends: ['renderer-html'] })

/** The guard of the extension tests: on a validate.mjs without the check this assertion fails. */
function extensionApi() {
  assert.equal(typeof mod.checkExtends, 'function', 'validate.mjs exports checkExtends')
  return mod
}

describe('schema.json extends', () => {
  const schema = JSON.parse(readFileSync(join(root, 'schema.json'), 'utf8'))
  const ajv = new Ajv({ allErrors: true })
  addFormats(ajv)
  const validate = ajv.compile(schema)
  const errorsFor = (value) => {
    validate(registryOf(htmlBase, community('html-fx', { extends: value })))
    return (validate.errors ?? []).map((e) => `${e.instancePath} ${e.keyword}`)
  }

  it('accepts extends as a non-empty list of registry names', () => {
    assert.deepEqual(errorsFor(['renderer-html', 'camera2d']), [])
  })

  for (const [title, value, expected] of [
    ['rejects an extends that is not an array', 'renderer-html', '/modules/1/extends type'],
    ['rejects an extends name that is not kebab-case', ['Renderer_HTML'], '/modules/1/extends/0 pattern'],
    ['rejects a duplicated extends name', ['renderer-html', 'renderer-html'], '/modules/1/extends uniqueItems'],
    ['rejects an empty extends', [], '/modules/1/extends minItems'],
  ]) {
    it(title, () => {
      assert.deepEqual(errorsFor(value), [expected])
    })
  }
})

describe('checkExtends', () => {
  it('accepts an extends that names entries, an extension of an extension included', () => {
    const { checkExtends } = extensionApi()
    const top = community('html-fx-top', { extends: ['html-fx'] })
    assert.deepEqual(checkExtends(registryOf(htmlBase, htmlFx, top)), [])
    assert.deepEqual(
      checkExtends(registryOf(htmlBase, community('lone', { extends: ['nowhere'] }))).map((e) => e.code),
      ['REGISTRY:EXTENDS_UNKNOWN'],
    )
  })

  it('reports an extends that names no entry as REGISTRY:EXTENDS_UNKNOWN', () => {
    const { checkExtends } = extensionApi()
    const errors = checkExtends(registryOf(htmlBase, community('html-fx', { extends: ['renderer-html', 'camera9d'] })))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['html-fx REGISTRY:EXTENDS_UNKNOWN'])
    assert.equal(errors[0].message, 'html-fx extends camera9d, which is not an entry of registry.json')
  })

  it('reports an official entry that extends as REGISTRY:EXTENDS_OFFICIAL', () => {
    const { checkExtends } = extensionApi()
    const errors = checkExtends(registryOf(htmlBase, official('camera2d', { extends: ['renderer-html'] })))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['camera2d REGISTRY:EXTENDS_OFFICIAL'])
    assert.equal(errors[0].message, 'camera2d is official and extends renderer-html: an official plugin extends nothing')
  })

  it('reports an entry that extends itself as REGISTRY:EXTENDS_CYCLE', () => {
    const { checkExtends } = extensionApi()
    const errors = checkExtends(registryOf(htmlBase, community('html-fx', { extends: ['html-fx'] })))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['html-fx REGISTRY:EXTENDS_CYCLE'])
  })

  it('reports each entry of a loop of extensions as REGISTRY:EXTENDS_CYCLE', () => {
    const { checkExtends } = extensionApi()
    const loop = [community('fx-a', { extends: ['fx-b'] }), community('fx-b', { extends: ['fx-c'] }), community('fx-c', { extends: ['fx-a'] })]
    const errors = checkExtends(registryOf(htmlBase, ...loop, community('fx-out', { extends: ['fx-a'] })))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), [
      'fx-a REGISTRY:EXTENDS_CYCLE',
      'fx-b REGISTRY:EXTENDS_CYCLE',
      'fx-c REGISTRY:EXTENDS_CYCLE',
    ])
  })
})

describe('checkEntry extends', () => {
  const peers = { peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }
  const published = (list) => ({ ...withModuleEntry, ...peers, gwen: { type: 'plugin', extends: list } })
  const ask = (entry, manifest, bases) => mod.checkEntry(entry, manifest, goodModule(entry.npm), { ...context, bases })

  it('compares the published gwen.extends with the npm names of extends, in any order', () => {
    const two = community('html-fx', { extends: ['renderer-html', 'camera2d'] })
    const a = '@gwenjs/camera2d'
    const b = '@gwenjs/renderer-html'
    assert.deepEqual(ask(two, published([a, b]), [b, a]), [])
    assert.deepEqual(ask(two, published([b, a]), [a, b]), [])
    assert.deepEqual(codes(ask(two, published([b]), [b, a])), ['REGISTRY:EXTENDS_MISMATCH'])
  })

  it('reports a published gwen.extends that differs as REGISTRY:EXTENDS_MISMATCH naming both lists', () => {
    const errors = ask(htmlFx, published(['@gwenjs/camera2d']), ['@gwenjs/renderer-html'])
    assert.deepEqual(codes(errors), ['REGISTRY:EXTENDS_MISMATCH'])
    assert.equal(
      errors[0].message,
      'gwen-html-fx@integration gwen.extends is [@gwenjs/camera2d], registry.json says [@gwenjs/renderer-html]',
    )
  })

  it('reports an extends whose package publishes no gwen.extends as REGISTRY:EXTENDS_MISMATCH', () => {
    const errors = ask(htmlFx, { ...withModuleEntry, ...peers }, ['@gwenjs/renderer-html'])
    assert.deepEqual(codes(errors), ['REGISTRY:EXTENDS_MISMATCH'])
    assert.match(errors[0].message, /gwen\.extends is \[\], registry\.json says \[@gwenjs\/renderer-html\]/)
  })

  it('reports an entry without extends whose package publishes a gwen.extends as REGISTRY:EXTENDS_MISMATCH', () => {
    const errors = ask(satelliteEntry, published(['@gwenjs/renderer-html']), [])
    assert.deepEqual(codes(errors), ['REGISTRY:EXTENDS_MISMATCH'])
    assert.match(errors[0].message, /@gwenjs\/input@integration gwen\.extends is \[@gwenjs\/renderer-html\], registry\.json says \[\]/)
  })
})

describe('checkResolution extends', () => {
  it('gives checkEntry the npm names of the entries that extends names', async () => {
    const resolver = {
      manifest: async (spec) => ({
        ...withModuleEntry,
        peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' },
        ...(spec.startsWith('gwen-html-fx@') ? { gwen: { extends: ['@gwenjs/camera2d'] } } : {}),
      }),
      loadModules: async (entries) => Object.fromEntries(entries.map((e) => [e.npm, goodModule(e.npm)])),
    }
    const errors = await mod.checkResolution(registryOf(htmlBase, htmlFx), { ...context, resolver })
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['html-fx REGISTRY:EXTENDS_MISMATCH'])
    assert.match(errors[0].message, /registry\.json says \[@gwenjs\/renderer-html\]/)
  })
})

describe('pnpm validate with extends', () => {
  const dirs = []
  after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  /** A copy of the script and the schema next to a registry.json of the test, with this repo's node_modules. */
  function scratchRepo(registryJson) {
    const dir = mkdtempSync(join(tmpdir(), 'registry-extends-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'scripts'))
    copyFileSync(join(root, 'scripts/validate.mjs'), join(dir, 'scripts/validate.mjs'))
    copyFileSync(join(root, 'scripts/contract.mjs'), join(dir, 'scripts/contract.mjs'))
    copyFileSync(join(root, 'schema.json'), join(dir, 'schema.json'))
    writeFileSync(join(dir, 'registry.json'), JSON.stringify(registryJson))
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
    return dir
  }
  const cliIn = async (dir, args = [], env = {}) => {
    try {
      const { stdout, stderr } = await run(process.execPath, ['scripts/validate.mjs', ...args], { cwd: dir, env: isolatedEnv(env) })
      return { code: 0, stdout, stderr }
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr }
    }
  }

  it('accepts a community extension of an official entry', async () => {
    const result = await cliIn(scratchRepo(registryOf(htmlBase, htmlFx)))
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /registry\.json is valid — 2 modules/)
  })

  it('exits 1 with REGISTRY:EXTENDS_UNKNOWN when extends names no entry', async () => {
    const result = await cliIn(scratchRepo(registryOf(htmlBase, community('html-fx', { extends: ['camera9d'] }))))
    assert.equal(result.code, 1)
    assert.ok(result.stderr.includes('html-fx: REGISTRY:EXTENDS_UNKNOWN html-fx extends camera9d, which is not an entry of registry.json'), result.stderr)
  })

  it('exits 1 with REGISTRY:EXTENDS_OFFICIAL when an official entry extends', async () => {
    const result = await cliIn(scratchRepo(registryOf(htmlBase, official('camera2d', { extends: ['renderer-html'] }))))
    assert.equal(result.code, 1)
    assert.match(result.stderr, /camera2d: REGISTRY:EXTENDS_OFFICIAL/)
  })

  it('a plugin entry whose repo is gwenjs/gwen fails REGISTRY:PLUGIN_REPO_INVALID', async () => {
    const result = await cliIn(scratchRepo(registryOf(official('renderer-html', { repo: 'gwenjs/gwen' }))))
    assert.equal(result.code, 1, result.stderr)
    assert.match(result.stderr, /renderer-html: REGISTRY:PLUGIN_REPO_INVALID/)
  })

  it('a physics entry may point at gwenjs/gwen', async () => {
    for (const name of ['physics2d', 'physics3d']) {
      const result = await cliIn(scratchRepo(registryOf(official(name, { repo: 'gwenjs/gwen' }))))
      assert.equal(result.code, 0, result.stderr)
      assert.match(result.stdout, /registry\.json is valid/)
    }
  })

  it('a community entry may point at gwenjs/gwen', async () => {
    const result = await cliIn(scratchRepo(registryOf(community('gwen-fx', { repo: 'gwenjs/gwen' }))))
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /registry\.json is valid/)
  })

  it('reads the published gwen.extends through npm and exits 1 with REGISTRY:EXTENDS_MISMATCH', async () => {
    const requests = []
    const server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '').slice(1))
      requests.push(name)
      const gwen = name === 'gwen-html-fx' ? { type: 'plugin', extends: ['@gwenjs/camera2d'] } : undefined
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          name,
          'dist-tags': { integration: '1.0.0' },
          versions: { '1.0.0': { name, version: '1.0.0', peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' }, gwen } },
        }),
      )
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${server.address().port}/`
      const result = await cliIn(scratchRepo(registryOf(htmlBase, htmlFx)), ['--tag', 'integration', '--registry', url])
      assert.equal(result.code, 1)
      assert.ok(
        result.stderr.includes('html-fx: REGISTRY:EXTENDS_MISMATCH gwen-html-fx@integration gwen.extends is [@gwenjs/camera2d], registry.json says [@gwenjs/renderer-html]'),
        result.stderr,
      )
      assert.ok(requests.includes('gwen-html-fx'), `the registry saw ${JSON.stringify(requests)}`)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('extends in the contributing guides', () => {
  it('documents the field and its rules in both contributing guides', () => {
    for (const file of ['.github/CONTRIBUTING.md', 'docs/contributing.md']) {
      const text = readFileSync(join(root, file), 'utf8')
      assert.match(text, /"extends": \["renderer-html"\]/, `${file} shows the extends field`)
      assert.match(text, /gwen\.extends/, `${file} names the published list it is compared with`)
    }
  })
})

describe('schema.json contract fields', () => {
  const schema = JSON.parse(readFileSync(join(root, 'schema.json'), 'utf8'))
  const ajv = new Ajv({ allErrors: true })
  addFormats(ajv)
  const validate = ajv.compile(schema)
  const errorsFor = (extra, presets) => {
    validate({ ...registryOf(official('audio', extra)), ...(presets ? { presets } : {}) })
    return (validate.errors ?? []).map((e) => `${e.instancePath} ${e.keyword}`)
  }

  it('accepts provides, requires, hookNamespace, starter and presets', () => {
    const extra = {
      provides: ['audio', 'audio:bus'],
      requires: { plugins: ['camera-core'], services: ['assets'], optional: ['viewportManager'] },
      hookNamespace: 'audio',
      starter: false,
      version: '^0.1.0',
    }
    assert.deepEqual(errorsFor(extra, [{ name: 'default', modules: ['@gwenjs/audio'] }]), [])
  })

  for (const [title, extra, expected] of [
    ['rejects a provides that is not an array', { provides: 'audio' }, '/modules/0/provides type'],
    ['rejects a service listed twice in provides', { provides: ['audio', 'audio'] }, '/modules/0/provides uniqueItems'],
    ['rejects an empty service name in requires.services', { requires: { services: [''] } }, '/modules/0/requires/services/0 minLength'],
    ['rejects a requires key other than plugins, services or optional', { requires: { optionalServices: [] } }, '/modules/0/requires additionalProperties'],
    ['rejects a hookNamespace that is not lowercase kebab-case', { hookNamespace: 'Audio_FX' }, '/modules/0/hookNamespace pattern'],
    ['rejects a starter that is not a boolean', { starter: 'yes' }, '/modules/0/starter type'],
    ['rejects a version that is not a string', { version: 1 }, '/modules/0/version type'],
    ['rejects an empty version', { version: '' }, '/modules/0/version minLength'],
    ['rejects a service listed twice in requires.optional', { requires: { optional: ['assets', 'assets'] } }, '/modules/0/requires/optional uniqueItems'],
  ]) {
    it(title, () => {
      assert.deepEqual(errorsFor(extra), [expected])
    })
  }

  const template = { npm: '@gwenjs/platformer-2d', version: '^0.1.0' }

  it('accepts a preset with a template and no module, or modules to add', () => {
    assert.deepEqual(errorsFor({}, [{ name: 'platformer', modules: [], template }]), [])
    assert.deepEqual(errorsFor({}, [{ name: 'platformer', modules: ['@gwenjs/audio'], template }]), [])
  })

  it('rejects a preset with neither a module nor a template', () => {
    assert.deepEqual(errorsFor({}, [{ name: 'default', modules: [] }]), ['/presets/0/modules minItems', '/presets/0 if'])
  })

  for (const [title, presets, expected] of [
    ['rejects a template without a package', [{ name: 'p', modules: [], template: { version: '^0.1.0' } }], '/presets/0/template required'],
    ['rejects a template without a version', [{ name: 'p', modules: [], template: { npm: '@gwenjs/p' } }], '/presets/0/template required'],
    ['rejects a template package that is not an npm name', [{ name: 'p', modules: [], template: { ...template, npm: '../p' } }], '/presets/0/template/npm pattern'],
    ['rejects an empty template version', [{ name: 'p', modules: [], template: { ...template, version: '' } }], '/presets/0/template/version minLength'],
    ['rejects an unknown key of a template', [{ name: 'p', modules: [], template: { ...template, path: 'x' } }], '/presets/0/template additionalProperties'],
    ['rejects a preset name that is not kebab-case', [{ name: 'Default', modules: ['@gwenjs/audio'] }], '/presets/0/name pattern'],
    ['rejects an unknown key of a preset', [{ name: 'default', modules: ['@gwenjs/audio'], extra: 1 }], '/presets/0 additionalProperties'],
    ['rejects a module listed twice in a preset', [{ name: 'default', modules: ['@gwenjs/audio', '@gwenjs/audio'] }], '/presets/0/modules uniqueItems'],
  ]) {
    it(title, () => {
      assert.deepEqual(errorsFor({}, presets), [expected])
    })
  }
})

/** The guard of the contract tests: on a validate.mjs without the check this assertion fails. */
function contractApi() {
  assert.equal(typeof mod.checkContract, 'function', 'validate.mjs exports checkContract')
  return mod
}

describe('checkContract', () => {
  const ns = (name, hookNamespace, extra = {}) => official(name, { hookNamespace, ...extra })
  const found = (registry) => contractApi().checkContract(registry).map((e) => `${e.entry} ${e.code}`)

  it('accepts distinct namespaces, entries without one, and a registry without presets', () => {
    assert.deepEqual(found(registryOf(ns('audio', 'audio'), ns('input', 'input'), official('physics2d'))), [])
  })

  it('reports two entries that share a hookNamespace as REGISTRY:HOOK_NAMESPACE_DUPLICATE naming both', () => {
    const errors = contractApi().checkContract(registryOf(ns('audio', 'sound'), ns('input', 'input'), ns('synth', 'sound')))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['synth REGISTRY:HOOK_NAMESPACE_DUPLICATE'])
    assert.equal(errors[0].message, 'synth declares hookNamespace "sound", which audio already declares')
  })

  it('reports each core namespace as REGISTRY:HOOK_NAMESPACE_RESERVED', () => {
    const reserved = ['engine', 'entity', 'scene', 'plugin', 'actor', 'prefab', 'service']
    const errors = contractApi().checkContract(registryOf(...reserved.map((n) => ns(`x-${n}`, n))))
    assert.deepEqual(errors.map((e) => e.code), reserved.map(() => 'REGISTRY:HOOK_NAMESPACE_RESERVED'))
    assert.equal(errors[0].message, 'x-engine declares hookNamespace "engine", which is reserved by the core')
  })

  it('reports a namespace owned by a framework package as REGISTRY:HOOK_NAMESPACE_OWNED naming the owner', () => {
    const owners = {
      viewport: '@gwenjs/renderer-core',
      camera: '@gwenjs/camera-core',
      physics: '@gwenjs/physics-core',
      physics3d: '@gwenjs/physics3d',
    }
    const errors = contractApi().checkContract(registryOf(...Object.keys(owners).map((n) => ns(`x-${n}`, n))))
    assert.deepEqual(errors.map((e) => e.code), Object.keys(owners).map(() => 'REGISTRY:HOOK_NAMESPACE_OWNED'))
    assert.deepEqual(
      errors.map((e) => e.message),
      Object.entries(owners).map(([n, owner]) => `x-${n} declares hookNamespace "${n}", which belongs to ${owner}`),
    )
  })

  it('reports an owned namespace as REGISTRY:HOOK_NAMESPACE_OWNED, not as a duplicate, when its owner declared it first', () => {
    assert.deepEqual(found(registryOf(ns('physics3d', 'physics3d'), ns('shapes', 'physics3d'))), ['shapes REGISTRY:HOOK_NAMESPACE_OWNED'])
  })

  it('does not take a name of Object.prototype for a framework namespace', () => {
    assert.deepEqual(found(registryOf(ns('audio', 'constructor'))), [])
  })

  it('lets the package that owns a framework namespace declare it', () => {
    assert.deepEqual(found(registryOf(ns('physics3d', 'physics3d'), ns('fx', 'engine'))), ['fx REGISTRY:HOOK_NAMESPACE_RESERVED'])
  })

  it('reports a preset that names no entry as REGISTRY:PRESET_UNKNOWN_MODULE', () => {
    const registry = { ...registryOf(official('input')), presets: [{ name: 'default', modules: ['@gwenjs/input', '@gwenjs/audio'] }] }
    const errors = contractApi().checkContract(registry)
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['default REGISTRY:PRESET_UNKNOWN_MODULE'])
    assert.equal(errors[0].message, 'preset default lists @gwenjs/audio, which is not the npm package of an entry of registry.json')
  })

  it('reports a preset name used twice as REGISTRY:PRESET_DUPLICATE', () => {
    const preset = { name: 'default', modules: ['@gwenjs/input'] }
    const registry = { ...registryOf(official('input')), presets: [preset, preset] }
    const errors = contractApi().checkContract(registry)
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['default REGISTRY:PRESET_DUPLICATE'])
    assert.equal(errors[0].message, 'preset default is declared twice')
  })

  it('reports a template version that is not a valid npm range as REGISTRY:VERSION_MISMATCH naming the preset', () => {
    const withTemplate = (version) => ({
      ...registryOf(official('input')),
      presets: [{ name: 'platformer', modules: [], template: { npm: '@gwenjs/platformer-2d', version } }],
    })
    assert.deepEqual(contractApi().checkContract(withTemplate('^0.1.0')), [])
    const errors = contractApi().checkContract(withTemplate('not-a-range'))
    assert.deepEqual(errors, [
      { entry: 'platformer', code: 'REGISTRY:VERSION_MISMATCH', message: 'platformer template version "not-a-range" is not a valid npm range' },
    ])
  })

  it('reports a version that is not a valid npm range as REGISTRY:VERSION_MISMATCH naming the entry', () => {
    const { checkContract } = contractApi()
    assert.deepEqual(checkContract(registryOf(official('input', { version: '^0.1.0' }), official('audio'))), [])
    const errors = checkContract(registryOf(official('input', { version: 'not-a-range' })))
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['input REGISTRY:VERSION_MISMATCH'])
    assert.equal(errors[0].message, 'input version "not-a-range" is not a valid npm range')
  })
})

describe('checkEntry contract', () => {
  const peers = { peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' } }
  const published = (gwen) => ({ ...withModuleEntry, ...peers, gwen: { type: 'plugin', ...gwen } })
  const audio = official('audio', {
    provides: ['audio'],
    requires: { services: ['audioBus'], optional: ['assets'] },
    hookNamespace: 'audio',
  })
  const same = { provides: ['audio'], requires: { services: ['audioBus'], optional: ['assets'] }, hookNamespace: 'audio' }
  const ask = (entry, manifest) => mod.checkEntry(entry, manifest, goodModule(entry.npm), context)
  const messages = (errors) => errors.map((e) => `${e.code} ${e.message}`)

  it('accepts a package whose gwen field equals the entry, lists in any order', () => {
    const wide = official('audio', { provides: ['audio:bus', 'audio'], requires: { services: ['b', 'a'] } })
    assert.deepEqual(ask(audio, published(same)), [])
    assert.deepEqual(ask(wide, published({ provides: ['audio', 'audio:bus'], requires: { services: ['a', 'b'] } })), [])
    assert.deepEqual(codes(ask(wide, published({ provides: ['audio'], requires: { services: ['a', 'b'] } }))), ['REGISTRY:CONTRACT_MISMATCH'])
  })

  it('reports a published provides that differs as REGISTRY:CONTRACT_MISMATCH naming both lists', () => {
    const errors = ask(audio, published({ ...same, provides: ['audio', 'audio:bus'] }))
    assert.deepEqual(messages(errors), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.provides is [audio, audio:bus], registry.json says [audio]',
    ])
  })

  it('reports each requires list that differs, one error per key', () => {
    const errors = ask(audio, published({ ...same, requires: { plugins: ['camera-core'], services: [], optional: ['assets', 'cameraManager'] } }))
    assert.deepEqual(messages(errors), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.requires.plugins is [camera-core], registry.json says []',
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.requires.services is [], registry.json says [audioBus]',
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.requires.optional is [assets, cameraManager], registry.json says [assets]',
    ])
  })

  it('reports a published hookNamespace that differs, absent on either side included', () => {
    assert.deepEqual(messages(ask(audio, published({ ...same, hookNamespace: 'sound' }))), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.hookNamespace is "sound", registry.json says "audio"',
    ])
    assert.deepEqual(messages(ask(audio, published({ ...same, hookNamespace: undefined }))), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.hookNamespace is none, registry.json says "audio"',
    ])
    assert.deepEqual(messages(ask(official('audio'), published({ hookNamespace: 'audio' }))), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.hookNamespace is "audio", registry.json says none',
    ])
  })

  it('reads a service listed twice in the published list as once', () => {
    assert.deepEqual(ask(audio, published({ ...same, provides: ['audio', 'audio'] })), [])
    assert.deepEqual(codes(ask(audio, published({ ...same, provides: ['audio', 'audio:bus', 'audio:bus'] }))), ['REGISTRY:CONTRACT_MISMATCH'])
  })

  it('reads a published field that is not an array as no list', () => {
    const listed = official('audio', { provides: ['audio'] })
    for (const bad of ['audio', { a: 1 }]) {
      assert.deepEqual(ask(official('audio'), published({ provides: bad })), [], JSON.stringify(bad))
      assert.deepEqual(messages(ask(listed, published({ provides: bad }))), [
        'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.provides is [], registry.json says [audio]',
      ])
    }
  })

  it('compares the items of a list, not their joined text', () => {
    const split = official('audio', { provides: ['a', 'b'] })
    assert.deepEqual(messages(ask(split, published({ provides: ['a,b'] }))), [
      'REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.provides is [a,b], registry.json says [a, b]',
    ])
    assert.deepEqual(codes(ask(official('audio', { provides: ['a,b'] }), published({ provides: ['a', 'b'] }))), ['REGISTRY:CONTRACT_MISMATCH'])
  })

  it('reads an absent field on either side as no contract', () => {
    assert.deepEqual(ask(official('audio'), { ...withModuleEntry, ...peers }), [])
    assert.deepEqual(codes(ask(audio, { ...withModuleEntry, ...peers })), [
      'REGISTRY:CONTRACT_MISMATCH', 'REGISTRY:CONTRACT_MISMATCH', 'REGISTRY:CONTRACT_MISMATCH', 'REGISTRY:CONTRACT_MISMATCH',
    ])
    assert.deepEqual(codes(ask(official('audio'), published({ provides: ['audio'] }))), ['REGISTRY:CONTRACT_MISMATCH'])
  })

  it('reports a published version outside the entry range as REGISTRY:VERSION_MISMATCH naming both', () => {
    const ranged = official('audio', { ...same, version: '^1.0.0' })
    assert.deepEqual(ask(ranged, { ...published(same), version: '1.4.0' }), [])
    assert.deepEqual(messages(ask(ranged, { ...published(same), version: '2.0.0' })), [
      'REGISTRY:VERSION_MISMATCH @gwenjs/audio@integration version is 2.0.0, which does not satisfy registry.json version ^1.0.0',
    ])
    // No version on the entry: nothing to compare. No version in the manifest, or a range that is
    // not one (the offline check reports it): no second error from here.
    assert.deepEqual(ask(audio, { ...published(same), version: '9.9.9' }), [])
    assert.deepEqual(ask(ranged, published(same)), [])
    assert.deepEqual(ask(official('audio', { ...same, version: 'not-a-range' }), { ...published(same), version: '2.0.0' }), [])
  })

  it('accepts a prerelease published version for a range written without a prerelease', () => {
    const ranged = (range) => official('audio', { ...same, version: range })
    const stamped = { ...published(same), version: '1.1.0-integration.1' }
    assert.deepEqual(ask(ranged('^1.0.0'), stamped), [])
    assert.deepEqual(messages(ask(ranged('^2.0.0'), stamped)), [
      'REGISTRY:VERSION_MISMATCH @gwenjs/audio@integration version is 1.1.0-integration.1, which does not satisfy registry.json version ^2.0.0',
    ])
  })
})

describe('checkResolution contract', () => {
  it('reports a drift under the name of its entry', async () => {
    const resolver = {
      manifest: async (spec) => ({
        ...withModuleEntry,
        peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' },
        gwen: spec.startsWith('@gwenjs/audio@') ? { type: 'plugin', provides: ['audio', 'audio:bus'] } : { type: 'plugin' },
      }),
      loadModules: async (entries) => Object.fromEntries(entries.map((e) => [e.npm, goodModule(e.npm)])),
    }
    const registry = registryOf(official('audio', { provides: ['audio'] }), official('input'))
    const errors = await mod.checkResolution(registry, { ...context, resolver })
    assert.deepEqual(errors.map((e) => `${e.entry} ${e.code}`), ['audio REGISTRY:CONTRACT_MISMATCH'])
  })
})

describe('pnpm validate with contract metadata', () => {
  const dirs = []
  after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })
  function scratchRepo(registryJson) {
    const dir = mkdtempSync(join(tmpdir(), 'registry-contract-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'scripts'))
    copyFileSync(join(root, 'scripts/validate.mjs'), join(dir, 'scripts/validate.mjs'))
    copyFileSync(join(root, 'scripts/contract.mjs'), join(dir, 'scripts/contract.mjs'))
    copyFileSync(join(root, 'schema.json'), join(dir, 'schema.json'))
    writeFileSync(join(dir, 'registry.json'), JSON.stringify(registryJson))
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
    return dir
  }
  const cliIn = async (dir, args = []) => {
    try {
      const { stdout, stderr } = await run(process.execPath, ['scripts/validate.mjs', ...args], { cwd: dir, env: isolatedEnv() })
      return { code: 0, stdout, stderr }
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr }
    }
  }
  const audio = official('audio', { provides: ['audio'], hookNamespace: 'audio', starter: false })

  it('accepts an entry that declares its contract and a preset that lists it', async () => {
    const registryJson = { ...registryOf(audio), presets: [{ name: 'default', modules: ['@gwenjs/audio'] }] }
    const result = await cliIn(scratchRepo(registryJson))
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /registry\.json is valid — 1 modules/)
  })

  it('accepts a preset whose template is not an entry, and exits 1 when its version is not a range', async () => {
    const withTemplate = (version) => ({
      ...registryOf(audio),
      presets: [{ name: 'platformer', modules: [], template: { npm: '@gwenjs/platformer-2d', version } }],
    })
    const good = await cliIn(scratchRepo(withTemplate('^0.1.0')))
    assert.equal(good.code, 0, good.stderr)
    const bad = await cliIn(scratchRepo(withTemplate('not-a-range')))
    assert.equal(bad.code, 1)
    assert.ok(bad.stderr.includes('platformer: REGISTRY:VERSION_MISMATCH platformer template version "not-a-range" is not a valid npm range'), bad.stderr)
  })

  it('exits 1 with REGISTRY:HOOK_NAMESPACE_DUPLICATE when two entries share a hookNamespace', async () => {
    const result = await cliIn(scratchRepo(registryOf(audio, official('synth', { hookNamespace: 'audio' }))))
    assert.equal(result.code, 1)
    assert.ok(result.stderr.includes('synth: REGISTRY:HOOK_NAMESPACE_DUPLICATE synth declares hookNamespace "audio", which audio already declares'), result.stderr)
  })

  it('exits 1 with REGISTRY:HOOK_NAMESPACE_RESERVED when an entry declares a core namespace', async () => {
    const result = await cliIn(scratchRepo(registryOf(official('audio', { hookNamespace: 'scene' }))))
    assert.equal(result.code, 1)
    assert.ok(result.stderr.includes('audio: REGISTRY:HOOK_NAMESPACE_RESERVED audio declares hookNamespace "scene", which is reserved by the core'), result.stderr)
  })

  it('exits 1 with REGISTRY:PRESET_UNKNOWN_MODULE when a preset lists no entry', async () => {
    const result = await cliIn(scratchRepo({ ...registryOf(audio), presets: [{ name: 'default', modules: ['@gwenjs/input'] }] }))
    assert.equal(result.code, 1)
    assert.ok(
      result.stderr.includes('default: REGISTRY:PRESET_UNKNOWN_MODULE preset default lists @gwenjs/input, which is not the npm package of an entry of registry.json'),
      result.stderr,
    )
  })

  it('exits 1 with REGISTRY:VERSION_MISMATCH when version is not an npm range', async () => {
    const result = await cliIn(scratchRepo(registryOf({ ...audio, version: 'not-a-range' })))
    assert.equal(result.code, 1)
    assert.ok(result.stderr.includes('audio: REGISTRY:VERSION_MISMATCH audio version "not-a-range" is not a valid npm range'), result.stderr)
  })

  /** A local npm registry that answers every package with `published`; `use` runs while it listens. */
  async function withRegistry(published, use) {
    const server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '').slice(1))
      const version = { name, version: '1.0.0', peerDependencies: { '@gwenjs/core': '^1.0.0-alpha.0' }, ...published }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name, 'dist-tags': { integration: '1.0.0' }, versions: { '1.0.0': version } }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      return await use(`http://127.0.0.1:${server.address().port}/`)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }

  it('reads the published gwen field through npm and exits 1 with REGISTRY:CONTRACT_MISMATCH', async () => {
    const gwen = { type: 'plugin', hookNamespace: 'audio', provides: ['audio', 'audio:bus'] }
    await withRegistry({ gwen }, async (url) => {
      const result = await cliIn(scratchRepo(registryOf(audio)), ['--tag', 'integration', '--registry', url])
      assert.equal(result.code, 1)
      assert.ok(result.stderr.includes('audio: REGISTRY:CONTRACT_MISMATCH @gwenjs/audio@integration gwen.provides is [audio, audio:bus], registry.json says [audio]'), result.stderr)
    })
  })

  it('reads the published version through npm and exits 1 with REGISTRY:VERSION_MISMATCH', async () => {
    const gwen = { type: 'plugin', hookNamespace: 'audio', provides: ['audio'] }
    await withRegistry({ gwen }, async (url) => {
      const result = await cliIn(scratchRepo(registryOf({ ...audio, version: '^2.0.0' })), ['--tag', 'integration', '--registry', url])
      assert.equal(result.code, 1)
      assert.ok(
        result.stderr.includes('audio: REGISTRY:VERSION_MISMATCH @gwenjs/audio@integration version is 1.0.0, which does not satisfy registry.json version ^2.0.0'),
        result.stderr,
      )
      assert.doesNotMatch(result.stderr, /REGISTRY:CONTRACT_MISMATCH/)
    })
  })

  it('reads the package of a template through npm and exits 1 when it is out of the range', async () => {
    const presets = [{ name: 'platformer', modules: [], template: { npm: '@gwenjs/platformer-2d', version: '^2.0.0' } }]
    await withRegistry({}, async (url) => {
      const result = await cliIn(scratchRepo({ ...registryOf(), presets }), ['--tag', 'integration', '--registry', url])
      assert.equal(result.code, 1)
      assert.ok(
        result.stderr.includes('platformer: REGISTRY:VERSION_MISMATCH template of preset platformer: @gwenjs/platformer-2d@integration version is 1.0.0, which does not satisfy registry.json version ^2.0.0'),
        result.stderr,
      )
    })
  })
})

describe('contract metadata in the contributing guides', () => {
  it('documents the fields and the checks in both contributing guides', () => {
    for (const file of ['.github/CONTRIBUTING.md', 'docs/contributing.md']) {
      const text = readFileSync(join(root, file), 'utf8')
      for (const word of ['provides', 'requires', 'hookNamespace', 'starter', 'presets', '`template`', 'REGISTRY:CONTRACT_MISMATCH', 'REGISTRY:VERSION_MISMATCH', 'REGISTRY:PRESET_DUPLICATE']) {
        assert.ok(text.includes(word), `${file} names ${word}`)
      }
    }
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
