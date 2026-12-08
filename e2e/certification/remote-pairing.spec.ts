import { expect } from '@playwright/test'
import { createServer, request } from 'node:http'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'

const REMOTE_HOST = 'electron-e2e.r3proxy.com'

// The app's own web listener is what this spec drives, and its default port (44100) is a fixed number: any
// other PureScience on the machine — a dev instance left running, a second lane — makes this spec fail with
// EADDRINUSE, which reads like a remote-access defect and is not one. Ask the OS for a free port, hand it to
// the app through the product's own PURESCIENCE_WEB_PORT seam, and dial that.
const pickFreePort = async (): Promise<number> =>
  new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })

let remotePort = 44_100
let restoreEnvironment = (): void => {}

test.beforeAll(async () => {
  remotePort = await pickFreePort()
  restoreEnvironment = scopeEnvironmentToThisSpec({ PURESCIENCE_WEB_PORT: String(remotePort) })
})

test.afterAll(() => {
  restoreEnvironment()
})

const remoteRequest = async (
  path: string,
  cookie?: string
): Promise<{ body: string; setCookie: string[]; status: number }> =>
  new Promise((resolveRequest, rejectRequest) => {
    const outgoing = request(
      {
        agent: false,
        headers: {
          host: REMOTE_HOST,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/124.0',
          ...(cookie ? { cookie } : {})
        },
        host: '127.0.0.1',
        path,
        port: remotePort
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolveRequest({
            body,
            setCookie: response.headers['set-cookie'] ?? [],
            status: response.statusCode ?? 0
          })
        })
      }
    )
    outgoing.once('error', rejectRequest)
    outgoing.end()
  })

const cookieValue = (headers: string[], name: string): string | undefined =>
  headers.map((header) => header.split(';', 1)[0]).find((cookie) => cookie.startsWith(`${name}=`))

test('re-enters with a trusted browser after the Electron app restarts', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.enableFakeRemoteIt()
  const enabled = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        remoteAccess: {
          setMode: (request: { mode: 'remoteit' }) => Promise<{
            enabled: boolean
            lifecycle: string
            error?: string
          }>
          getSnapshot: () => Promise<{ enabled: boolean; lifecycle: string; error?: string }>
        }
      }
    }
    const mode = await bridge.api.remoteAccess.setMode({ mode: 'remoteit' })
    const snapshot = await bridge.api.remoteAccess.getSnapshot()
    return { mode, snapshot }
  })
  // The snapshot carries the app's own reason; without it a failed enable reads only "error".
  console.log(`[p16-pair] setMode=${JSON.stringify(enabled)}`)
  expect(enabled.mode).toMatchObject({ enabled: true, lifecycle: 'running' })

  const pairing = await remoteRequest('/')
  expect(pairing.status).toBe(200)
  expect(pairing.body).toContain('Approve this browser')
  const pairingCookie = cookieValue(pairing.setCookie, 'purescience_remote_pairing')
  expect(pairingCookie).toBeDefined()

  const approved = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        remoteAccess: {
          approve: (request: { decision: 'always'; requestId: string }) => Promise<{
            pendingRequests: Array<{ id: string }>
            trustedBrowsers: Array<{ id: string }>
          }>
          getSnapshot: () => Promise<{ pendingRequests: Array<{ id: string }> }>
        }
      }
    }
    const snapshot = await bridge.api.remoteAccess.getSnapshot()
    const pending = snapshot.pendingRequests[0]
    if (!pending) throw new Error('The remote browser pairing request was not surfaced.')
    return bridge.api.remoteAccess.approve({ requestId: pending.id, decision: 'always' })
  })
  expect(approved.trustedBrowsers).toHaveLength(1)

  const status = await remoteRequest('/__purescience_remote/pair/status', pairingCookie as string)
  expect(status.status).toBe(200)
  expect(JSON.parse(status.body)).toEqual({ status: 'approved' })
  const sessionCookie = cookieValue(status.setCookie, 'purescience_remote_session')
  expect(sessionCookie).toBeDefined()
  expect((await remoteRequest('/api/bootstrap', sessionCookie)).status).toBe(200)

  page = await app.restart()
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const bridge = globalThis as unknown as {
            api: {
              remoteAccess: {
                getSnapshot: () => Promise<{ enabled: boolean; lifecycle: string }>
              }
            }
          }
          return bridge.api.remoteAccess.getSnapshot()
        }),
      { timeout: 30_000 }
    )
    .toMatchObject({ enabled: true, lifecycle: 'running' })

  const reentered = await remoteRequest('/api/bootstrap', sessionCookie)
  expect(reentered.status).toBe(200)
  expect(JSON.parse(reentered.body)).toMatchObject({
    appName: expect.stringContaining('PureScience')
  })
})
