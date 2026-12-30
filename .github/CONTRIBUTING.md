# Contributing

## Adding a module to the registry

Community modules are listed in [`registry.json`](../registry.json).

### Process

1. Open an [Issue](https://github.com/gwenjs/modules/issues/new?template=module-submission.yml)
   using the **Module Submission** template.
2. A maintainer will review your package (published on npm, has README).
3. If approved, fork this repo, add your module to `registry.json`, and open a PR.
4. CI runs `pnpm validate` automatically — fix any errors reported.
5. Once approved, a maintainer applies the `auto-merge` label and the PR merges automatically.

### registry.json entry format

```json
{
  "name": "my-module",
  "displayName": "My Module",
  "description": "One sentence, max 140 characters.",
  "npm": "@your-org/gwen-my-module",
  "repo": "your-org/gwen-my-module",
  "website": "",
  "category": "Other",
  "type": "community",
  "deprecated": false,
  "compatibility": { "gwen": "^1.0.0-alpha.0" }
}
```

**`name`** — unique kebab-case identifier (`^[a-z0-9][a-z0-9-]*$`)
**`category`** — one of: `Physics`, `Audio`, `Rendering`, `Debug`, `Input`, `Networking`, `UI`, `Other`
**`type`** — `official` (gwenjs org only) or `community`
**`extends`** — optional, community entries only: the `name` of each entry whose plugin yours extends
(for example `"extends": ["renderer-html"]`). Your package lists the same plugins by npm name in
`gwen.extends` of its `package.json`. `pnpm validate` rejects a name that is not an entry
(`REGISTRY:EXTENDS_UNKNOWN`), an `official` entry that extends (`REGISTRY:EXTENDS_OFFICIAL`) and a loop
(`REGISTRY:EXTENDS_CYCLE`). With `--tag` or `--registry` it also compares the published `gwen.extends`
with this list (`REGISTRY:EXTENDS_MISMATCH`).

**Kits (optional):** a kit is a module that brings plugins. Its entry has `"kind": "kit"` and
`"brings": ["@gwenjs/physics2d", "@gwenjs/input"]`, the npm names of these plugins. An entry with no
`kind` is a plugin, and a plugin has no `brings`. The site shows the kits apart, with what they bring.
`brings` lists every plugin of the kit that has an entry, the optional ones too: a game may turn an
optional plugin off, or replace it, when the kit allows it. `pnpm validate` rejects a name that is not
the package of another entry (`REGISTRY:BRINGS_UNKNOWN`). With `--tag` or `--registry` it also compares
`brings` with the `peerDependencies` of the published kit that are entries
(`REGISTRY:BRINGS_MISMATCH`), and rejects a `@gwenjs/*` peer that has no entry and is not
`@gwenjs/core`, `@gwenjs/kit` or `@gwenjs/schema` (`REGISTRY:PEER_UNKNOWN`). Known limit: a peer of
another author that has no entry is not reported, because it may be a library.

**Contract metadata (optional):** `provides`, `requires` (`plugins`, `services`, `optional`) and
`hookNamespace` mirror the `gwen` field of the package's `package.json`; `version` is the npm range
written for the module; `starter` marks a module offered at init; the root `presets` array names sets
of entries by npm package. `pnpm validate` rejects a `hookNamespace` that two entries share
(`REGISTRY:HOOK_NAMESPACE_DUPLICATE`), a core namespace, a framework namespace declared by an entry
other than its owner, a `version` that is not an npm range (`REGISTRY:VERSION_MISMATCH`), a preset
that lists a package which is not an entry and a preset name used twice
(`REGISTRY:PRESET_DUPLICATE`); with `--tag` or `--registry` it also compares the published `provides`,
`requires` and `hookNamespace` with the entry (`REGISTRY:CONTRACT_MISMATCH`) and the published
version with `version` (`REGISTRY:VERSION_MISMATCH`).

**Template of a preset (optional):** `template` names the package whose `template/` folder is the
project that `gwen init` writes: `"template": { "npm": "@acme/my-kit", "version": "^0.1.0" }`. The
package need not be an entry. `modules` then lists what to add to the template, and may be empty.
`pnpm validate` rejects a `version` that is not an npm range; with `--tag` or `--registry` it also
checks that the package is published (`REGISTRY:PACKAGE_NOT_FOUND`) in that range
(`REGISTRY:VERSION_MISMATCH`). A prerelease counts for this check, as for the entries, but npm does not
give it to `gwen init` for a range such as `^0.1.0`. The check does not open the package to look for
`template/`.

**Plugins that peer on `@gwenjs/kit`:** an `official` entry listed in `KIT_PEER_PLUGINS` in
`scripts/validate.mjs` (today `@gwenjs/inspector` only) is compared on its `@gwenjs/kit` peer
instead of `@gwenjs/core`; the range is still `compatibility.gwen`. Every other entry keeps the
`@gwenjs/core` peer.

### Validate locally before opening a PR

```bash
pnpm install
pnpm validate
```

### Code of conduct

Be respectful. See the [Contributor Covenant](https://www.contributor-covenant.org/).
