// Probe: how many windows exist, and did the preload's main-ready gate release?
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { _electron: electron } = require('playwright')

const PROFILE = '/tmp/ps-long40'
const application = await electron.launch({
  args: ['--lang=en-US', `--user-data-dir=${PROFILE}/userdata`, process.cwd()],
  cwd: process.cwd(),
  env: { ...process.env, PURESCIENCE_STORAGE_ROOT: `${PROFILE}/config` }
})

const page = await application.firstWindow()
const counts = []
for (let i = 0; i < 6; i += 1) {
  const n = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  counts.push(n)
  await page.waitForTimeout(500)
}
console.log(JSON.stringify({ windowCounts: counts }))

const state = await page.evaluate(() => ({
  title: document.title,
  hasAppVersion: Boolean(document.querySelector('[data-slot="app-version"]')),
  ready: globalThis.__psMainReadyProbe ?? 'not-instrumented'
}))
console.log(JSON.stringify(state))
await application.close()
