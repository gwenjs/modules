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

Documentation builds with `pnpm docs:build`.
