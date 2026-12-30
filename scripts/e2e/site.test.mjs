import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const real = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'))
const entry = (name, displayName, category, extra = {}) => ({
  name,
  displayName,
  description: `The ${name} package`,
  npm: `@acme/${name}`,
  repo: `acme/${name}`,
  website: '',
  category,
  type: 'community',
  deprecated: false,
  compatibility: { gwen: '^1.0.0-alpha.0' },
  ...extra,
})
// Entries of the test: a new entry in registry.json must not turn this suite red.
const plugins = [
  entry('body2d', 'Physics 2D', 'Physics'),
  entry('keys', 'Input', 'Input'),
  entry('tools', 'Tools', 'Other'),
]
const kit = entry('test-kit', 'Test Kit', 'Other', { kind: 'kit', brings: ['@acme/body2d', '@acme/keys'] })
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

/** The real site, built by VitePress with these entries, and served under /modules/ as on Pages. */
async function buildSite(modules) {
  const dir = mkdtempSync(join(tmpdir(), 'registry-site-'))
  cpSync(join(root, 'docs'), join(dir, 'docs'), {
    recursive: true,
    filter: (path) => !/\.vitepress\/(cache|dist)$/.test(path),
  })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'registry.json'), JSON.stringify({ ...real, modules }))
  // A folder of its own: VitePress writes a link to vue in it, and removes it at the end of the build.
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(join(root, 'node_modules/vitepress'), join(dir, 'node_modules/vitepress'))
  await promisify(execFile)(join(root, 'node_modules/.bin/vitepress'), ['build', 'docs'], { cwd: dir })
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname.replace(/^\/modules/, '')
    try {
      const file = extname(path) ? path : path.endsWith('/') ? `${path}index.html` : `${path}.html`
      const body = readFileSync(join(dir, 'docs/.vitepress/dist', file))
      res.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body)
    } catch {
      res.writeHead(404, { 'content-type': 'text/html' }).end(readFileSync(join(dir, 'docs/.vitepress/dist/404.html')))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/modules`,
    async close() {
      await new Promise((resolve) => server.close(resolve))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('the site', () => {
  const open = []
  let browser
  let withKit
  let today
  before(async () => {
    browser = await chromium.launch()
    open.push(() => browser.close())
    for (const modules of [[...plugins, kit], plugins]) {
      const site = await buildSite(modules)
      open.unshift(() => site.close())
      if (withKit) today = site
      else withKit = site
    }
  })
  after(async () => {
    for (const close of open.reverse()) await close()
  })

  /** Opens the browse page, and waits until its buttons work. */
  async function browse(site) {
    const page = await browser.newPage()
    await page.goto(`${site.url}/browse`)
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__)
    const names = () => page.locator('.module-name').allTextContents()
    const pill = (text) => page.locator('.pill', { hasText: new RegExp(`^\\s*${text}\\s*$`) })
    return { page, names, pill }
  }

  it('has a category for kits, with the plugins each one brings', async () => {
    const { page, names, pill } = await browse(withKit)
    assert.equal(await pill('Kits').count(), 1, 'there is a Kits button')
    await pill('Kits').click()
    assert.deepEqual(await names(), ['Test Kit'])
    const brings = page.locator('.module-card', { hasText: 'Test Kit' }).locator('.brings')
    assert.equal((await brings.innerText()).replace(/\s+/g, ' ').trim(), 'Brings: Physics 2D, Input')
  })

  it('keeps a kit out of the categories of the plugins, and all of them under All', async () => {
    const { names, pill } = await browse(withKit)
    assert.deepEqual(await names(), ['Physics 2D', 'Input', 'Tools', 'Test Kit'])
    await pill('Other').click()
    assert.deepEqual(await names(), ['Tools'])
  })

  it('shows an entry without kind as a plugin, as today', async () => {
    const { page, names, pill } = await browse(withKit)
    await pill('Input').click()
    assert.deepEqual(await names(), ['Input'])
    assert.equal(await page.locator('.brings').count(), 0)
    const none = await browse(today)
    assert.equal(await none.pill('Kits').count(), 0, 'no kit, no Kits button')
    assert.equal(await none.pill('Input').count(), 1)
  })

  it('finds a kit by the npm name of a plugin it brings, and by the name on its card', async () => {
    const { page, names } = await browse(withKit)
    for (const text of ['body2d', 'Physics 2D']) {
      await page.locator('.search-input').fill(text)
      assert.deepEqual(await names(), ['Physics 2D', 'Test Kit'], text)
    }
  })

  it('has the guide in French, one link away from the English guide, and back to it', async () => {
    const page = await browser.newPage()
    await page.goto(`${withKit.url}/contributing`)
    const link = page.locator('.VPNavBarTranslations a', { hasText: 'Français' })
    assert.equal(await link.count(), 1, 'the menu of the languages has Français')
    await page.goto(new URL(await link.getAttribute('href'), page.url()).href)
    assert.match(await page.locator('h1').innerText(), /Proposer un module/)
    assert.equal(await page.locator('html').getAttribute('lang'), 'fr')
    const back = page.locator('.VPNavBarTranslations a', { hasText: 'English' })
    const links = await page.locator('.VPNavBarMenu a').evaluateAll((all) => all.map((a) => a.href))
    const home = await page.locator('.VPNavBarTitle a').evaluate((a) => a.href)
    assert.equal(links.length, 2)
    for (const url of [...links, home]) assert.equal((await fetch(url)).status, 200, url)
    assert.equal(new URL(home).pathname, '/modules/')
    await page.goto(new URL(await back.getAttribute('href'), page.url()).href)
    assert.match(await page.locator('h1').innerText(), /Contributing a Module/)
  })

  it('says on the page of a wrong address where its link goes: the guide', async () => {
    const { page } = await browse(withKit)
    await page.goto(`${withKit.url}/nope`)
    const link = page.locator('.NotFound a')
    assert.equal(await link.innerText(), 'Go to the guide')
    await link.click()
    await page.waitForURL('**/modules/contributing*')
  })
})
