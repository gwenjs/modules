---
title: Contribuer
---

# Proposer un module

Vous voulez voir votre module GWEN dans le registre ? Voici comment faire.

## Conditions

Avant de le proposer, vérifiez que votre module :

- est publié sur **npm**
- a un **README** qui dit ce qu'il fait et comment l'utiliser
- dit avec quelle **version de GWEN** il est compatible
- s'appelle `@votre-org/gwen-<nom>` ou `gwen-<nom>` (convention conseillée)

## Étapes

1. **Ouvrez une issue** avec le modèle
   [Module Submission](https://github.com/gwenjs/modules/issues/new?template=module-submission.yml).
2. Un mainteneur lit votre proposition.
3. Si elle est acceptée, ouvrez une **pull request** qui ajoute votre module à
   [`registry.json`](https://github.com/gwenjs/modules/blob/main/registry.json).
4. La CI vérifie le schéma toute seule.
5. Une fois approuvée, la PR reçoit le label `auto-merge` et fusionne toute seule.

## Format de registry.json

Ajoutez une entrée au tableau `modules` :

```json
{
  "name": "my-module",
  "displayName": "My Module",
  "description": "One sentence, max 140 characters.",
  "npm": "@your-org/gwen-my-module",
  "repo": "your-org/gwen-my-module",
  "website": "https://docs.example.com",
  "category": "Other",
  "type": "community",
  "deprecated": false,
  "compatibility": { "gwen": "^1.0.0-alpha.0" }
}
```

**Catégories possibles :** `Physics`, `Audio`, `Rendering`, `Debug`, `Input`, `Networking`, `UI`,
`Other`

**Étendre un autre plugin (facultatif, entrées `community` seulement) :** ajoutez
`"extends": ["renderer-html"]`, le `name` de chaque entrée que votre plugin étend. Le paquet donne les
mêmes plugins, par nom npm, dans le champ `gwen.extends` de son `package.json`. `pnpm validate` refuse
un nom qui n'est pas une entrée, une entrée `official` qui étend, et une boucle ; avec `--tag` ou
`--registry`, il compare aussi le `gwen.extends` publié avec cette liste.

**Kits (facultatif) :** un kit est un module qui apporte des plugins. Son entrée a `"kind": "kit"` et
`"brings": ["@gwenjs/physics2d", "@gwenjs/input"]`, les noms npm de ces plugins. Une entrée sans `kind`
est un plugin, et un plugin n'a pas de `brings`. Le site montre les kits à part, avec ce qu'ils
apportent. `brings` liste tous les plugins du kit qui ont une entrée, les facultatifs aussi : un jeu
peut couper un plugin facultatif, ou le remplacer, quand le kit le permet. `pnpm validate` refuse un nom
qui n'est pas le paquet d'une autre entrée (`REGISTRY:BRINGS_UNKNOWN`). Avec `--tag` ou `--registry`, il
compare aussi `brings` avec les `peerDependencies` du kit publié qui sont des entrées
(`REGISTRY:BRINGS_MISMATCH`), et refuse un peer `@gwenjs/*` qui n'a pas d'entrée et qui n'est ni
`@gwenjs/core`, ni `@gwenjs/kit`, ni `@gwenjs/schema` (`REGISTRY:PEER_UNKNOWN`). Limite connue : un peer
d'un autre auteur, sans entrée, n'est pas signalé, car ce peut être une bibliothèque.

**Pas encore sur npm (mainteneurs seulement) :** un paquet officiel, que GWEN teste sur sa pile avant sa
première version, a son entrée dans `pending.json`, avec les mêmes champs. Un module de la communauté est
publié d'abord. Le site et `gwen add` ne lisent pas ce fichier. `pnpm validate` le contrôle comme
`registry.json`. Une fois le paquet sur npm, déplacez l'entrée dans `registry.json`.

**Contrat (facultatif) :** `provides`, `requires` (`plugins`, `services`, `optional`) et
`hookNamespace` reprennent le champ `gwen` du `package.json` du paquet ; `version` est la plage npm
écrite pour le module ; `starter` marque un module proposé par `gwen init` ; le tableau `presets`, à la
racine, nomme des groupes d'entrées par paquet npm. `pnpm validate` refuse un `hookNamespace` partagé
par deux entrées (`REGISTRY:HOOK_NAMESPACE_DUPLICATE`), un namespace du cœur, un namespace du framework
déclaré par une autre entrée que la sienne, une `version` qui n'est pas une plage npm
(`REGISTRY:VERSION_MISMATCH`), un preset qui cite un paquet sans entrée et un nom de preset utilisé deux
fois (`REGISTRY:PRESET_DUPLICATE`) ; avec `--tag` ou `--registry`, il compare aussi les `provides`,
`requires` et `hookNamespace` publiés avec l'entrée (`REGISTRY:CONTRACT_MISMATCH`), et la version publiée
avec `version` (`REGISTRY:VERSION_MISMATCH`).

**Modèle d'un preset (facultatif) :** `template` nomme le paquet dont le dossier `template/` est le
projet écrit par `gwen init` : `"template": { "npm": "@acme/my-kit", "version": "^0.1.0" }`. Le paquet
n'a pas besoin d'être une entrée. `modules` dit alors quoi ajouter au modèle, et peut être vide.
`pnpm validate` refuse une `version` qui n'est pas une plage npm ; avec `--tag` ou `--registry`, il
vérifie aussi que le paquet est publié (`REGISTRY:PACKAGE_NOT_FOUND`) dans cette plage
(`REGISTRY:VERSION_MISMATCH`). Une préversion compte pour ce contrôle, comme pour les entrées, mais npm ne
la donne pas à `gwen init` pour une plage comme `^0.1.0`. Le contrôle n'ouvre pas le paquet pour chercher
`template/`.

**Plugins dont le peer est `@gwenjs/kit` :** une entrée `official` de la liste `KIT_PEER_PLUGINS` de
`scripts/validate.mjs` (aujourd'hui `@gwenjs/inspector` seulement) est comparée sur son peer
`@gwenjs/kit`, et non `@gwenjs/core` ; la plage reste `compatibility.gwen`. Toutes les autres entrées
gardent le peer `@gwenjs/core`.

## À vérifier avant la pull request

- [ ] L'entrée est à la fin du tableau `modules`
- [ ] `name` est unique (kebab-case, en minuscules)
- [ ] Le nom du paquet `npm` est unique et publié
- [ ] `description` a 140 caractères au plus
- [ ] `pnpm validate` passe sur votre machine
