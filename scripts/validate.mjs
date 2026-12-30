import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'
import semver from 'semver'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The range every official entry declares for `@gwenjs/core` (D-96-b: no publication yet). */
export const CORE_RANGE = '^1.0.0-alpha.0'
/** Entries of this repo are published by the gwen monorepo: they carry no peer range. */
const MONOREPO = 'gwenjs/gwen'
/** The only official plugins published from the monorepo: every other one has its own repository. */
const MONOREPO_PLUGINS = ['@gwenjs/physics2d', '@gwenjs/physics3d']
/** Official plugins that peer on `@gwenjs/kit` instead of `@gwenjs/core` (an explicit list, no inference). */
const KIT_PEER_PLUGINS = ['@gwenjs/inspector']
/** The `@gwenjs/*` peers of a kit that are not plugins: they have no entry. */
const BASE_PACKAGES = ['@gwenjs/core', '@gwenjs/kit', '@gwenjs/schema']

/**
 * Core hook namespaces, and the owner of each framework one. A COPY of the tables of the
 * `@gwenjs/schema` package (runtime-hooks.ts): this repo does not depend on it, so a namespace
 * added there needs the same edit here.
 */
const RESERVED_NAMESPACES = ['engine', 'entity', 'scene', 'plugin', 'actor', 'prefab', 'service']
const FRAMEWORK_NAMESPACES = {
  viewport: '@gwenjs/renderer-core',
  camera: '@gwenjs/camera-core',
  physics: '@gwenjs/physics-core',
  physics3d: '@gwenjs/physics3d',
}

function read(file) {
  try {
    return JSON.parse(readFileSync(join(root, file), 'utf8'))
  } catch (err) {
    console.error(`\n  ✗ Failed to parse ${file}: ${err.message}\n`)
    process.exit(1)
  }
}

/**
 * @param {string[]} argv
 * @returns {{ tag?: string, registry?: string }}
 */
export function parseArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const value = argv[i + 1]
    if ((arg !== '--tag' && arg !== '--registry') || !value || value.startsWith('--')) {
      throw new Error(`REGISTRY:INVALID_ARG: ${arg}`)
    }
    options[arg.slice(2)] = value
    i += 1
  }
  return options
}

const fail = (code, message) => ({ code, message })

/**
 * `range` is the npm range `gwen init` writes for an entry, or installs for a template: the
 * published version must satisfy it. An absent range, a manifest without a version and a range that
 * is not one (checkContract reports it) are not compared. A stamped prerelease counts, as for the
 * core range.
 */
function checkVersion(spec, manifest, range, file = 'registry.json') {
  if (!semver.validRange(range) || typeof manifest.version !== 'string') return []
  if (semver.satisfies(manifest.version, range, { includePrerelease: true })) return []
  const message = `${spec} version is ${manifest.version}, which does not satisfy ${file} version ${range}`
  return [fail('REGISTRY:VERSION_MISMATCH', message)]
}

function notFound(spec, registryUrl, reason) {
  const why = reason ? ` (npm ${reason})` : ''
  return fail('REGISTRY:PACKAGE_NOT_FOUND', `${spec} is not on ${registryUrl}${why}`)
}

/**
 * The published kit against its entry: `brings` lists each peer, optional or not, that is an entry
 * (`npms`). A `@gwenjs/*` peer that is neither an entry nor a base package is a missing entry. For
 * the package of another author nothing says if it is a plugin: it is not reported.
 */
function checkBrings(spec, entry, manifest, npms, file) {
  if (entry.kind !== 'kit') return []
  const peers = Object.keys(manifest.peerDependencies ?? {}).sort()
  const published = peers.filter((name) => npms.has(name)).join(', ')
  const declared = [...entry.brings].sort().join(', ')
  const errors = peers
    .filter((name) => name.startsWith('@gwenjs/') && !npms.has(name) && !BASE_PACKAGES.includes(name))
    .map((name) => {
      const message = `${spec} peers on ${name}, which has no entry in registry.json and is not a base package`
      return fail('REGISTRY:PEER_UNKNOWN', `${message} (${BASE_PACKAGES.join(', ')})`)
    })
  if (published !== declared) {
    const message = `${spec} peers on the plugins [${published}], ${file} brings [${declared}]`
    errors.push(fail('REGISTRY:BRINGS_MISMATCH', message))
  }
  return errors
}

/**
 * Resolution check of one entry. `manifest` is the manifest of `<npm>@<tag>` or `undefined`;
 * `module` is `{ isModule, name }` read from its `./module` default export, or `{ error }`.
 */
export function checkEntry(entry, manifest, module, { tag, registryUrl, reason, bases = [], npms = new Set(), file = 'registry.json' }) {
  const spec = `${entry.npm}@${tag}`
  if (!manifest) return [notFound(spec, registryUrl, reason)]
  const errors = []
  if (!manifest.exports?.['./module']) {
    errors.push(fail('REGISTRY:MODULE_ENTRY_MISSING', `${spec} has no exports["./module"]`))
  } else if (!module?.isModule) {
    const detail = module?.error ?? 'the default export of ./module is not a module definition'
    errors.push(fail('REGISTRY:MODULE_ENTRY_MISSING', `${spec} ${detail}`))
  } else if (module.name !== entry.npm) {
    errors.push(
      fail('REGISTRY:MODULE_NAME_MISMATCH', `${spec} meta.name is ${module.name}, expected ${entry.npm}`),
    )
  }
  const expected = entry.compatibility.gwen
  if (entry.repo === MONOREPO) {
    // The in-repo plugins declare the framework as peers, like external ones (gwenjs/gwen#713).
    const range = manifest.peerDependencies?.['@gwenjs/core']
    const min = range && semver.validRange(range) ? semver.minVersion(range) : null
    if (!min || !semver.satisfies(min, CORE_RANGE)) {
      errors.push(
        fail(
          'REGISTRY:COMPAT_RANGE_MISMATCH',
          `${spec} depends on @gwenjs/core ${range}, which does not satisfy ${CORE_RANGE}`,
        ),
      )
    }
  } else {
    const peerName =
      entry.type === 'official' && KIT_PEER_PLUGINS.includes(entry.npm) ? '@gwenjs/kit' : '@gwenjs/core'
    const peer = manifest.peerDependencies?.[peerName]
    if (peer !== expected) {
      errors.push(
        fail('REGISTRY:COMPAT_RANGE_MISMATCH', `${spec} peer ${peerName} is ${peer}, ${file} says ${expected}`),
      )
    }
  }
  // The published `gwen.extends` (npm names) is the list the entry declares by registry name.
  const published = [...(Array.isArray(manifest.gwen?.extends) ? manifest.gwen.extends : [])].sort()
  if (published.join() !== [...bases].sort().join()) {
    errors.push(
      fail(
        'REGISTRY:EXTENDS_MISMATCH',
        `${spec} gwen.extends is [${published.join(', ')}], ${file} says [${[...bases].sort().join(', ')}]`,
      ),
    )
  }
  // The published `gwen` field is the contract the entry mirrors; an absent list is an empty one.
  const gwen = manifest.gwen ?? {}
  const lists = (value) => [...new Set(Array.isArray(value) ? value : [])].sort()
  const contract = [
    ['provides', gwen.provides, entry.provides],
    ['requires.plugins', gwen.requires?.plugins, entry.requires?.plugins],
    ['requires.services', gwen.requires?.services, entry.requires?.services],
    ['requires.optional', gwen.requires?.optional, entry.requires?.optional],
  ]
  for (const [key, published, declared] of contract) {
    if (JSON.stringify(lists(published)) !== JSON.stringify(lists(declared))) {
      errors.push(
        fail(
          'REGISTRY:CONTRACT_MISMATCH',
          `${spec} gwen.${key} is [${lists(published).join(', ')}], ${file} says [${lists(declared).join(', ')}]`,
        ),
      )
    }
  }
  if (gwen.hookNamespace !== entry.hookNamespace) {
    const show = (value) => (value === undefined ? 'none' : JSON.stringify(value))
    errors.push(
      fail(
        'REGISTRY:CONTRACT_MISMATCH',
        `${spec} gwen.hookNamespace is ${show(gwen.hookNamespace)}, ${file} says ${show(entry.hookNamespace)}`,
      ),
    )
  }
  errors.push(...checkVersion(spec, manifest, entry.version, file), ...checkBrings(spec, entry, manifest, npms, file))
  return errors
}

/**
 * `template.npm` need not be an entry: a kit can be a plain package without a `./module`.
 * @typedef {{ name: string, modules: string[], template?: { npm: string, version: string } }} Preset
 */

/**
 * Offline contract rules: `version` is an npm range, a `hookNamespace` is unique, never a core
 * namespace and never the namespace of another framework package (its owner may declare it),
 * a kit brings other entries,
 * every preset lists the npm package of an entry, the version of its template is an npm range,
 * and a preset name is used once.
 * @param {{ modules: object[], presets?: Preset[] }} registry
 * @returns {{ entry: string, code: string, message: string }[]}
 */
export function checkContract(registry) {
  const errors = []
  const owners = new Map()
  const npms = new Set(registry.modules.map((m) => m.npm))
  for (const entry of registry.modules) {
    const report = (code, message) => errors.push({ entry: entry.name, ...fail(code, message) })
    for (const npm of (entry.brings ?? []).filter((n) => !npms.has(n) || n === entry.npm)) {
      report('REGISTRY:BRINGS_UNKNOWN', `${entry.name} brings ${npm}, which is not the npm package of another entry of registry.json`)
    }
    if (entry.version !== undefined && !semver.validRange(entry.version)) {
      report('REGISTRY:VERSION_MISMATCH', `${entry.name} version "${entry.version}" is not a valid npm range`)
    }
    const ns = entry.hookNamespace
    if (ns === undefined) continue
    const owner = Object.hasOwn(FRAMEWORK_NAMESPACES, ns) ? FRAMEWORK_NAMESPACES[ns] : undefined
    if (RESERVED_NAMESPACES.includes(ns)) {
      report('REGISTRY:HOOK_NAMESPACE_RESERVED', `${entry.name} declares hookNamespace "${ns}", which is reserved by the core`)
    } else if (owner !== undefined && owner !== entry.npm) {
      report('REGISTRY:HOOK_NAMESPACE_OWNED', `${entry.name} declares hookNamespace "${ns}", which belongs to ${owner}`)
    } else if (owners.has(ns)) {
      report('REGISTRY:HOOK_NAMESPACE_DUPLICATE', `${entry.name} declares hookNamespace "${ns}", which ${owners.get(ns)} already declares`)
    } else {
      owners.set(ns, entry.name)
    }
  }
  const seen = new Set()
  for (const preset of registry.presets ?? []) {
    const report = (code, message) => errors.push({ entry: preset.name, ...fail(code, message) })
    if (seen.has(preset.name)) report('REGISTRY:PRESET_DUPLICATE', `preset ${preset.name} is declared twice`)
    seen.add(preset.name)
    for (const npm of preset.modules.filter((n) => !npms.has(n))) {
      report('REGISTRY:PRESET_UNKNOWN_MODULE', `preset ${preset.name} lists ${npm}, which is not the npm package of an entry of registry.json`)
    }
    if (preset.template && !semver.validRange(preset.template.version)) {
      report('REGISTRY:VERSION_MISMATCH', `${preset.name} template version "${preset.template.version}" is not a valid npm range`)
    }
  }
  return errors
}

/**
 * Offline relations between the entries: `extends` names entries, an official entry extends
 * nothing, and no entry reaches itself through `extends`.
 * @param {{ modules: object[] }} registry
 * @returns {{ entry: string, code: string, message: string }[]}
 */
export function checkExtends(registry) {
  const byName = new Map(registry.modules.map((m) => [m.name, m]))
  const reaches = (from, target, seen = new Set()) =>
    (byName.get(from)?.extends ?? []).some(
      (next) => next === target || (!seen.has(next) && seen.add(next) && reaches(next, target, seen)),
    )
  return registry.modules.flatMap((entry) => {
    if (!entry.extends) return []
    const errors = []
    if (entry.type === 'official') {
      errors.push(
        fail('REGISTRY:EXTENDS_OFFICIAL', `${entry.name} is official and extends ${entry.extends.join(', ')}: an official plugin extends nothing`),
      )
    }
    for (const base of entry.extends.filter((name) => !byName.has(name))) {
      errors.push(fail('REGISTRY:EXTENDS_UNKNOWN', `${entry.name} extends ${base}, which is not an entry of registry.json`))
    }
    if (reaches(entry.name, entry.name)) {
      errors.push(fail('REGISTRY:EXTENDS_CYCLE', `${entry.name} extends itself, directly or through other entries`))
    }
    return errors.map((e) => ({ entry: entry.name, ...e }))
  })
}

/**
 * Offline: an official plugin lives in its own repository, not in the gwen monorepo,
 * unless it is one of MONOREPO_PLUGINS.
 * @param {{ modules: object[] }} registry
 * @returns {{ entry: string, code: string, message: string }[]}
 */
export function checkPluginRepos(registry) {
  return registry.modules
    .filter((m) => m.type === 'official' && m.repo === MONOREPO && !MONOREPO_PLUGINS.includes(m.npm))
    .map((m) => ({
      entry: m.name,
      ...fail('REGISTRY:PLUGIN_REPO_INVALID', `${m.name} points at ${MONOREPO}: an official plugin lives in its own repository`),
    }))
}

/** The package of a template is published, in the range the preset gives. */
async function checkTemplates(presets, { tag, registryUrl, resolver }) {
  const checked = presets.map(async ({ name, template }) => {
    if (!template) return []
    const spec = `${template.npm}@${tag}`
    const { manifest, reason } = await lookup(resolver, spec)
    const errors = manifest
      ? checkVersion(spec, manifest, template.version)
      : [notFound(spec, registryUrl, reason)]
    return errors.map(({ code, message }) => ({ entry: name, code, message: `template of preset ${name}: ${message}` }))
  })
  return (await Promise.all(checked)).flat()
}

const lookup = (resolver, spec) =>
  resolver.manifest(spec).then(
    (manifest) => ({ manifest }),
    (error) => ({ reason: error.message }),
  )

/**
 * @param {{ modules: object[], presets?: Preset[] }} registry
 * @param {{ tag: string, registryUrl: string, resolver: object, waits?: Set<string> }} context
 *   `waits`: the names of the entries of pending.json, for the messages.
 * @returns {Promise<{ entry: string, code: string, message: string }[]>}
 */
export async function checkResolution(registry, { tag, registryUrl, resolver, waits = new Set() }) {
  const entries = registry.modules
  const npmOf = new Map(entries.map((e) => [e.name, e.npm]))
  const npms = new Set(npmOf.values())
  const lookups = await Promise.all(entries.map((e) => lookup(resolver, `${e.npm}@${tag}`)))
  const loadable = entries
    .map((e, i) => ({ e, manifest: lookups[i].manifest }))
    .filter(({ manifest }) => manifest?.exports?.['./module'])
    .map(({ e, manifest }) => ({ ...e, peers: Object.keys(manifest.peerDependencies ?? {}) }))
  const modules = loadable.length > 0 ? await resolver.loadModules(loadable, tag) : {}
  const errors = entries.flatMap((entry, i) =>
    checkEntry(entry, lookups[i].manifest, modules[entry.npm], {
      tag,
      registryUrl,
      reason: lookups[i].reason,
      bases: (entry.extends ?? []).map((name) => npmOf.get(name)).filter(Boolean),
      npms,
      file: waits.has(entry.name) ? 'pending.json' : 'registry.json',
    }).map((e) => ({ entry: entry.name, ...e })),
  )
  return [...errors, ...(await checkTemplates(registry.presets ?? [], { tag, registryUrl, resolver }))]
}

/**
 * The npm specs of the temp install: every entry and the kit at `tag`, plus the `@gwenjs/*`
 * peers (`entry.peers`) of an entry of the monorepo, whose `./module` imports them. The peers of
 * a satellite stay out: a satellite peer such as @gwenjs/math ^0.1.1 has no match on the stack.
 * @param {{ npm: string, repo?: string, peers?: string[] }[]} entries
 * @param {string} tag
 * @returns {string[]}
 */
export function installSpecs(entries, tag) {
  const names = new Set([...entries.map((e) => e.npm), '@gwenjs/kit'])
  for (const entry of entries) {
    if (entry.repo !== MONOREPO) continue
    for (const peer of entry.peers ?? []) if (peer.startsWith('@gwenjs/')) names.add(peer)
  }
  return [...names].map((name) => `${name}@${tag}`)
}

const LOAD_SCRIPT = `
const names = JSON.parse(process.argv[1]);
const out = {};
for (const name of names) {
  try {
    const mod = await import(name + '/module');
    const def = mod.default;
    out[name] = { isModule: typeof def?.setup === 'function' && typeof def?.meta?.name === 'string', name: def?.meta?.name };
  } catch (error) {
    out[name] = { error: String(error?.message ?? error).split('\\n')[0] };
  }
}
console.log(JSON.stringify(out));
`

/** `E404` from the JSON npm prints on stdout, any other code from its stderr. */
function npmErrorCode(error) {
  try {
    return JSON.parse(error.stdout).error.code
  } catch {
    return /npm error code (\w+)/.exec(error.stderr ?? '')?.[1] ?? 'UNKNOWN'
  }
}

/**
 * The real resolver: `npm view` for the manifest, one temp install and one child process
 * for the module entries. `registry` wins over every npm config, the scoped
 * `@gwenjs:registry` included: it is passed for both. `env` is the environment of the npm
 * calls (default: this process).
 * @param {{ registry?: string, env?: NodeJS.ProcessEnv }} options
 */
export function createNpmResolver({ registry, env } = {}) {
  const registryArgs = registry ? ['--registry', registry, `--@gwenjs:registry=${registry}`] : []
  const withEnv = (options = {}) => (env ? { ...options, env } : options)
  return {
    async manifest(spec) {
      try {
        const { stdout } = await run('npm', ['view', spec, '--json', ...registryArgs], withEnv())
        return stdout.trim() ? JSON.parse(stdout) : undefined
      } catch (error) {
        const code = npmErrorCode(error)
        if (code === 'E404') return undefined
        throw new Error(code)
      }
    },
    async loadModules(entries, tag) {
      const dir = mkdtempSync(join(tmpdir(), 'gwen-registry-check-'))
      try {
        writeFileSync(join(dir, 'package.json'), '{"private":true,"type":"module"}')
        // Peers are not installed (--legacy-peer-deps): a satellite peer such as @gwenjs/math
        // ^0.1.1 has no match on the stack. The module entry needs the kit, and a monorepo
        // entry also the @gwenjs/* framework peers it declares, which the stack stamps at the tag.
        const specs = installSpecs(entries, tag)
        const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps']
        await run('npm', ['install', ...flags, ...registryArgs, ...specs], withEnv({ cwd: dir }))
        const names = JSON.stringify(entries.map((e) => e.npm))
        const { stdout } = await run(process.execPath, ['--input-type=module', '-e', LOAD_SCRIPT, names], {
          cwd: dir,
        })
        return JSON.parse(stdout)
      } catch (error) {
        const reason = `could not be installed: ${String(error.message).split('\n')[0]}`
        return Object.fromEntries(entries.map((e) => [e.npm, { error: reason }]))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

/**
 * The registry the check queries: `--registry`, else what npm is configured with
 * (`npm_config_@gwenjs:registry` or `.npmrc` of the stack harness, then `npm_config_registry`).
 */
export async function describeRegistry({ registry } = {}) {
  if (registry) return registry
  let value = 'https://registry.npmjs.org/'
  for (const key of ['registry', '@gwenjs:registry']) {
    const { stdout } = await run('npm', ['config', 'get', key])
    if (stdout.trim() && stdout.trim() !== 'undefined') value = stdout.trim()
  }
  return value
}

function checkSchema(file, content) {
  const ajv = new Ajv({ allErrors: true })
  addFormats(ajv)
  const validate = ajv.compile(read('schema.json'))

  if (!validate(content)) {
    console.error(`\n  ✗ ${file} failed schema validation:\n`)
    for (const err of validate.errors ?? []) {
      const path = err.instancePath || '(root)'
      console.error(`    • ${path}: ${err.message}`)
    }
    console.error()
    process.exit(1)
  }
}

/** The rules between the entries, offline: the first one that fails ends the process. */
function checkEntries(file, registry) {
  // Uniqueness checks
  const names = registry.modules.map((m) => m.name)
  const npms = registry.modules.map((m) => m.npm)

  const dupeNames = names.filter((n, i) => names.indexOf(n) !== i)
  const dupeNpms = npms.filter((n, i) => npms.indexOf(n) !== i)

  if (dupeNames.length > 0) {
    console.error(`\n  ✗ Duplicate module names in ${file}: ${dupeNames.join(', ')}\n`)
    process.exit(1)
  }
  if (dupeNpms.length > 0) {
    console.error(`\n  ✗ Duplicate npm packages in ${file}: ${dupeNpms.join(', ')}\n`)
    process.exit(1)
  }

  const relations = checkExtends(registry)
  if (relations.length > 0) {
    console.error(`\n  ✗ ${relations.length} extends error(s) in ${file}:\n`)
    for (const e of relations) console.error(`    • ${e.entry}: ${e.code} ${e.message}`)
    console.error()
    process.exit(1)
  }

  const contract = checkContract(registry)
  if (contract.length > 0) {
    console.error(`\n  ✗ ${contract.length} contract error(s) in ${file}:\n`)
    for (const e of contract) console.error(`    • ${e.entry}: ${e.code} ${e.message}`)
    console.error()
    process.exit(1)
  }

  const repos = checkPluginRepos(registry)
  if (repos.length > 0) {
    console.error(`\n  ✗ ${repos.length} plugin repository error(s) in ${file}:\n`)
    for (const e of repos) console.error(`    • ${e.entry}: ${e.code} ${e.message}`)
    console.error()
    process.exit(1)
  }
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`\n  ✗ ${err.message}\n`)
    process.exit(1)
  }
  const registry = read('registry.json')
  checkSchema('registry.json', registry)
  checkEntries('registry.json', registry)
  console.log(`\n  ✓ registry.json is valid — ${registry.modules.length} modules\n`)

  // The entries that wait for npm: neither the site nor the CLI reads them. registry.json comes
  // first, alone: what it shows never needs one of them.
  const hasPending = existsSync(join(root, 'pending.json'))
  const pending = hasPending ? read('pending.json') : { modules: [] }
  if (pending.presets) {
    console.error('  ✗ pending.json holds modules only: a preset goes in registry.json\n')
    process.exit(1)
  }
  checkSchema('pending.json', { version: registry.version, generatedAt: registry.generatedAt, ...pending })
  const all = { ...registry, modules: [...registry.modules, ...pending.modules] }
  checkEntries('registry.json with pending.json', all)
  if (hasPending) console.log(`  ✓ pending.json is valid — ${pending.modules.length} modules\n`)

  // Resolution check: only when a dist-tag or a registry is given (nothing is published yet).
  if (options.tag === undefined && options.registry === undefined) return
  const tag = options.tag ?? 'latest'
  const registryUrl = await describeRegistry(options)
  const resolver = createNpmResolver({ registry: registryUrl })
  // `latest` is npm, where they are not: only the stack has their packages.
  const isPublic = tag === 'latest'
  const waits = new Set(pending.modules.map((m) => m.name))
  if (isPublic) {
    for (const { name, npm } of pending.modules) {
      const { manifest, reason } = await lookup(resolver, `${npm}@${tag}`)
      if (manifest) console.warn(`  ⚠ pending.json: ${npm}@${tag} is on ${registryUrl}: move the entry ${name} to registry.json\n`)
      if (reason) console.warn(`  ⚠ pending.json: cannot tell if ${npm}@${tag} is on ${registryUrl} (npm ${reason})\n`)
    }
  }
  const errors = await checkResolution(isPublic ? registry : all, { tag, registryUrl, resolver, waits })
  if (errors.length > 0) {
    console.error(`  ✗ ${errors.length} resolution error(s) on ${registryUrl} (tag ${tag}):\n`)
    for (const e of errors) {
      console.error(`    • ${e.entry}${waits.has(e.entry) ? ' (pending.json)' : ''}: ${e.code} ${e.message}`)
    }
    console.error()
    process.exit(1)
  }
  console.log(`  ✓ every entry and template resolves on ${registryUrl} (tag ${tag})\n`)
}

const entry = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : ''
if (entry === import.meta.url) await main()
