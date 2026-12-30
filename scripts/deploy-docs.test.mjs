import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { it } from 'node:test'

// It reads the text of the workflow. It does not prove a GitHub run.
it('only main puts the site online, also when a person starts the workflow', () => {
  const docs = readFileSync(new URL('../.github/workflows/deploy-docs.yml', import.meta.url), 'utf8')
  assert.match(docs, /^ {2}deploy:\n {4}if: github\.ref == 'refs\/heads\/main'$/m)
})
