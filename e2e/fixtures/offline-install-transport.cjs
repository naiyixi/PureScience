/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-require-imports */

/**
 * Transport-level stand-in for "the install source cannot be reached".
 *
 * Load it into the Electron main process with an `-r` on Electron's argv. From a spec, that is the
 * harness hook `PURESCIENCE_E2E_MAIN_REQUIRE` (see e2e/fixtures/electron-app.ts):
 *   scopeEnvironmentToThisSpec({ PURESCIENCE_E2E_MAIN_REQUIRE: <this file>, PS_OFFLINE_SIM_LOG: <path> })
 * NODE_OPTIONS is NOT a usable route: Playwright deletes NODE_OPTIONS from the child environment
 * before spawning Electron, so the preload silently never runs (measured 2026-12-27). Launching
 * Electron by hand still works with `NODE_OPTIONS="--require <repo>/e2e/fixtures/offline-install-transport.cjs"`.
 * Either way every outbound http/https `get` / `request` for a non-loopback host fails at once with the
 * same `getaddrinfo ENOTFOUND <host>` error a machine with no DNS answer produces. Loopback is
 * left alone (the e2e harness and any local fixture server keep working).
 *
 * Why a preload instead of `sandbox-exec`: the app's installer talks to the registries through
 * Node's `https.get` (not Chromium), and Electron refuses to start inside a second seatbelt
 * sandbox (`sandbox initialization failed: Operation not permitted`). This seam touches only the
 * transport — the installer's registry loop, its progress/log events and the settings card are the
 * real ones. Every blocked host is appended to $PS_OFFLINE_SIM_LOG when that variable is set.
 */
const http = require('node:http')
const https = require('node:https')
const { EventEmitter } = require('node:events')

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

const hostOf = (target) => {
  try {
    return new URL(String(target)).hostname
  } catch {
    return ''
  }
}

const record = (host) => {
  const file = process.env.PS_OFFLINE_SIM_LOG
  if (!file) return
  try {
    require('node:fs').appendFileSync(file, `${host}\n`)
  } catch {
    /* the simulation must not fail because a log path is unwritable */
  }
}

const offlineRequest = (target) => {
  const host = hostOf(target) || String(target)
  const request = new EventEmitter()
  request.setTimeout = () => request
  request.setHeader = () => {}
  request.removeHeader = () => {}
  request.end = () => request
  request.abort = () => {}
  request.destroy = () => request
  const error = Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
    code: 'ENOTFOUND',
    hostname: host
  })
  record(host)
  // A real DNS failure is not instantaneous: with no resolver answering, the lookup sits there until
  // it times out. $PS_OFFLINE_SIM_DELAY_MS reproduces that wait (default 0 = fail on the next tick) so
  // the in-flight UI (installing label, progress row) has a window that can be observed rather than
  // flashing past between two frames.
  const delayMs = Number(process.env.PS_OFFLINE_SIM_DELAY_MS ?? '0') || 0
  if (delayMs > 0) setTimeout(() => request.emit('error', error), delayMs)
  else process.nextTick(() => request.emit('error', error))
  return request
}

const wrap = (original) =>
  function patched(urlOrOptions, optionsOrCallback, maybeCallback) {
    const target =
      typeof urlOrOptions === 'string' || urlOrOptions instanceof URL
        ? String(urlOrOptions)
        : `${urlOrOptions?.protocol ?? 'https:'}//${urlOrOptions?.hostname ?? urlOrOptions?.host ?? ''}`
    const host = hostOf(target)
    if (!LOOPBACK.has(host)) return offlineRequest(target)
    return original.call(this, urlOrOptions, optionsOrCallback, maybeCallback)
  }

http.get = wrap(http.get)
http.request = wrap(http.request)
https.get = wrap(https.get)
https.request = wrap(https.request)

record('BOOT')
