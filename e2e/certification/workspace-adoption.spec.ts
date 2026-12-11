import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// 真窗口验收：框架自己（这里是内置运行时的 `shell` 工具）写进工作区的文件，要在封账前被捡回产物账。
//
// 为什么需要这一格：单测只证明「扫描器能挑出文件」。真正会坏的地方在别处 —— 产物账拒绝带分隔符的名字
// （`Invalid artifact filename: report/summary.csv`）、工具自己写下的文件会被回收时重复登记第二遍。
// 这两条只有跑一遍真窗口才看得见。
//
// 判据（三格都要满足）：
//   1. 文件真的在会话工作区里（在测试进程里读回来比对字节）——证明它没走产物通道；
//   2. 界面出现这个文件的一行产物（此前一份都没有：实测内置/hermes/deepseek-harness 的产物数都是 0）；
//   3. 只有一行 —— 同一份内容不会被「工具登记 + 工作区回收」记成两条。

const FILE_NAME = 'adopted-report.csv'
const CONTENT = 'arm,n\ncontrol,12\ntreated,15\n'
const ANSWER = 'The table is in the workspace.'

// 用平台自己的 shell 写文件：这是绕过产物通道的最短路径，也是用户实际会遇到的形态。
const SHELL_WRITE =
  process.platform === 'win32'
    ? `if not exist "${FILE_NAME}" (echo arm,n> "${FILE_NAME}" & echo control,12>> "${FILE_NAME}" & echo treated,15>> "${FILE_NAME}")`
    : `printf '${CONTENT}' > ${FILE_NAME}`

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

const startProbe = async (): Promise<{ server: Server; port: number; bodies: ProbeBody[] }> => {
  const bodies: ProbeBody[] = []
  let fresh = 0
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      bodies.push(parsed)
      const tools = parsed.tools ?? []
      const messages = parsed.messages ?? []
      const last = messages[messages.length - 1]

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }

      // 只有 agent turn 带工具清单；标题这类请求用纯文本回，免得被当成一轮对话。
      if (tools.length === 0) {
        answer('ok')
        return
      }
      if (last?.role === 'tool') {
        answer(ANSWER)
        return
      }
      fresh += 1
      if (fresh > 1) {
        answer(ANSWER)
        return
      }
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-shell-adopt',
                  type: 'function',
                  function: { name: 'shell', arguments: JSON.stringify({ command: SHELL_WRITE }) }
                }
              ]
            }
          }
        ]
      })
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The adoption probe did not bind.')
  return { server, port: address.port, bodies }
}

test.setTimeout(300_000)

test('a file the runtime wrote with its own shell is adopted into the artifact account, once', async ({
  app
}) => {
  const probe = await startProbe()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<unknown>
              setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
              setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
              setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
            }
          }
        }
        const settings = await bridge.api.settings.getSettings()
        const existing = (settings.providers ?? []).find((item) => item.name === providerName)
        if (!existing) throw new Error('The E2E provider is not in the settings view.')
        await bridge.api.settings.upsertProvider({
          id: existing.id,
          type: 'custom',
          name: providerName,
          apiEndpoints: ['openai'],
          baseUrl,
          model: 'probe-model',
          key: 'probe-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
        await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Workspace adoption')
    await page.bringToFront()

    await page.locator('[data-perf="composer-input"]').fill('Write the table with the shell.')
    await page.locator('[data-perf="composer-send"]').first().click()
    await expect(page.locator('[data-slot="assistant-message-body"]').first()).toContainText(
      ANSWER,
      {
        timeout: 120_000
      }
    )
    // 产物行在封账后出现，给它一点时间落账。
    await page.waitForTimeout(2_000)

    // 1) 文件真的在会话工作区里（本进程读回来比对字节）。
    const sessionCwd = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { acp: { getState: () => Promise<{ cwd: string }> } }
      }
      return (await bridge.api.acp.getState()).cwd
    })
    const onDisk = await readFile(join(sessionCwd, FILE_NAME), 'utf8')
    console.log(`[adoption] cwd=${sessionCwd} bytes=${Buffer.byteLength(onDisk)}`)
    if (process.platform !== 'win32') {
      // Windows 的 echo 会带上 CRLF，字节比较交给非 Windows 的 runner。
      expect(onDisk).toBe(CONTENT)
    }

    // 2) 界面出现这个文件的一行产物 —— 换底座之前，这里一份都没有。
    const rows = page.getByRole('button', {
      name: new RegExp(`^Preview generated file ${FILE_NAME}$`)
    })
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    // 3) 只有一行：工具写与工作区回收不能把同一份内容记成两条。
    const count = await rows.count()
    console.log(`[adoption] artifact rows for ${FILE_NAME}: ${count}`)
    expect(count).toBe(1)

    // 4) 会话的归属也归位：内置会话此前会一直挂着选择器上的 `claude-code`，用量与标题都跟着错。
    //    读的是落盘的会话文件，不是界面文案 —— 记名对不对，账本说了算。
    // 4) 会话的归属也归位：内置会话此前会一直挂着选择器上的 `claude-code`，用量与标题都跟着错。
    //    读的是主进程从磁盘读回来的目录（sessions.listCatalog），不是界面文案。
    await page.waitForTimeout(1_500)
    const catalogFrameworks = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { sessions: { listCatalog: () => Promise<unknown> } }
      }
      const catalog = (await bridge.api.sessions.listCatalog()) as unknown
      const text = JSON.stringify(catalog)
      return { frameworks: [...text.matchAll(/"agentFrameworkId":"([^"]+)"/g)].map((m) => m[1]) }
    })
    console.log(`[adoption] persisted framework ids: ${JSON.stringify(catalogFrameworks.frameworks)}`)
    expect(catalogFrameworks.frameworks).toContain('builtin')

    // 5) 这一轮的 Runtime Segment 也必须记成 builtin：用量脚注读的是 segment，不是会话。
    //    目录层（listCatalog）不带 graph，所以从文档层（loadAll）回读。
    const segmentOwners = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { sessions: { loadAll: () => Promise<unknown> } }
      }
      const text = JSON.stringify(await bridge.api.sessions.loadAll())
      return [...text.matchAll(/"frameworkId":"([^"]+)"/g)].map((match) => match[1])
    })
    console.log(`[adoption] segment framework ids: ${JSON.stringify(segmentOwners)}`)
    expect(segmentOwners).toContain('builtin')

    // 6) 看得见的那一格：逐条点开用量气泡，脚注上必须出现内置运行时的名字。
    const usageTriggers = page.locator('[data-slot="turn-token-usage"]')
    const triggerCount = await usageTriggers.count()
    const runtimeLabels: string[] = []
    for (let index = 0; index < triggerCount; index += 1) {
      await usageTriggers.nth(index).click()
      const identity = page.locator('[data-slot="turn-runtime-framework"]').first()
      await identity.waitFor({ state: 'attached', timeout: 5_000 })
      const label = await identity.getAttribute('aria-label')
      if (label) runtimeLabels.push(label)
      await page.keyboard.press('Escape')
    }
    console.log(`[adoption] turn runtime labels: ${JSON.stringify(runtimeLabels)}`)
    expect(runtimeLabels.some((label) => label.includes('PureBio'))).toBe(true)

    // 6) 看得见的那一格：把每条消息的用量气泡依次点开，收集脚注上写的运行时名字。
    //    只读 `.last()` 会拿到别的会话那条消息（窗口里有两个会话），所以逐条点、逐条读。




  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
