# Contributing

## Setup

This repository uses pnpm.

```sh
pnpm install
```

## Quality gate

This repository does not define `format`, `lint`, or `typecheck` scripts.
The checks it defines are:

```sh
pnpm validate
pnpm test
```

`pnpm validate --tag <dist-tag>` and/or `--registry <url>` (the tag defaults to `latest`) also
resolves every entry, and the package of each preset `template`, on that registry, or on the one npm
is configured with when `--registry` is not given, and exits 1 with a `REGISTRY:*` code for each
failing entry or template. An entry may declare
`extends` (registry names of the plugins it extends): `pnpm validate` checks the names offline,
and the resolution check compares the published `gwen.extends` with them.

The entries of `pending.json` wait for npm. At any tag but `latest` they are resolved too, so the stack
run of gwenjs/gwen compares them with their packages. At `latest`, one that is on npm gives a warning:
move it to `registry.json`, and in the lists of `scripts/validate.test.mjs` and `scripts/pending.test.mjs`.

`pnpm test:site` builds the site and plays it in Chromium (`pnpm exec playwright install chromium`
once). `pnpm test:published` installs an older `@gwenjs/cli` from npm, so it needs the network, and
checks that it still reads the registry. The CI runs both.

Documentation builds with `pnpm docs:build`.
