import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const file = join(dirname(fileURLToPath(import.meta.url)), 'contract.mjs')

/** Alone in an empty folder, as the conformance job of a plugin has it: no node_modules. */
async function alone() {
  const dir = mkdtempSync(join(tmpdir(), 'gwen-contract-'))
  try {
    cpSync(file, join(dir, 'contract.mjs'))
    return await import(pathToFileURL(join(dir, 'contract.mjs')).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the contract of an entry, read by gwenjs/gwen too', () => {
  it('names each field that differs, with the two values', async () => {
    const { contractDiffs } = await alone()
    const entry = { provides: ['a'], requires: { optional: ['cameraManager'] }, hookNamespace: 'x' }
    const gwen = { provides: ['a'], requires: { optional: ['screenService', 'cameraManager'] } }
    assert.deepEqual(contractDiffs(entry, gwen), [
      { key: 'requires.optional', published: '[cameraManager, screenService]', declared: '[cameraManager]' },
      { key: 'hookNamespace', published: 'none', declared: '"x"' },
    ])
  })

  it('takes an absent list as an empty one, and a package with no gwen field', async () => {
    const { contractDiffs } = await alone()
    assert.deepEqual(contractDiffs({ provides: [], requires: { plugins: [] } }, {}), [])
    assert.deepEqual(contractDiffs({}, undefined), [])
  })
})
