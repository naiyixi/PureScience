import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'

// Acceptance for the export half of the session-package surface, on a real window.
//
// The desktop could read a package someone else sent and nothing else: `sessions:export-package` had no
// renderer caller, so a session could arrive but never leave. This walks both directions on a real
// session — the sidebar entry and its dialog through the UI, and the package itself by exporting real
// bytes and reading them back.
//
// The save sheet is an OS dialog Playwright cannot drive, so the round trip names its destination
// explicitly (the channel supports that) instead of pretending the sheet was clicked.

const USER_MESSAGE = 'Summarize the deterministic fixture.'
const AGENT_REPLY = `Deterministic reply: ${USER_MESSAGE}`
const PROJECT_NAME = 'Package round trip'
// 一次真的工具调用：第 4 问要回答「跑了什么」，得先有东西真的跑过。这个夹具让假 agent 发一次失败的
// `write_file`（与 `failed-tool-row.spec.ts` 同一个开关），于是包里就有一行真读数可对。
const TOOL_PROMPT = 'Run the failing tool fixture.'
const TOOL_REPLY = 'The failing tool fixture has finished.'

// 同一进程里的其他 spec 不该被这个开关影响：只在本次文件的生命周期内打开。
let restoreEnvironment = (): void => {}
test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({ PURESCIENCE_E2E_FAILED_TOOL: '1' })
})
test.afterAll(() => {
  restoreEnvironment()
})

const createProject = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Name').fill(PROJECT_NAME)
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
}

type SessionsApi = {
  sessions: {
    loadAll: () => Promise<unknown>
    exportPackage: (request: {
      projectId: string
      sessionId: string
      mode: 'essential' | 'full'
      destinationPath?: string
    }) => Promise<
      | { ok: true; path: string; bytes: number; notes: readonly string[] }
      | { ok: false; error: string }
    >
    previewPackage: (request: { packagePath: string }) => Promise<
      | { accepted: false; reason?: string }
      | {
          accepted: true
          described: {
            counts: { messages: number; citations: number; files: number }
            assertion: { origin: string; locallyVerified: boolean }
            mode: string
          }
          signature?: {
            status: 'unsigned' | 'valid' | 'invalid'
            signerName?: string
            signerIdentifier?: string
            signedAt?: string
            keyId?: string
            reason?: string
            detail?: string
          }
        }
    >
    importPackage: (request: {
      packagePath: string
      confirm: { targetProjectId: string }
    }) => Promise<
      { ok: true; sessionId: string; notes: readonly string[] } | { ok: false; reason: string }
    >
  }
}

test('a session package can be produced from the UI and read back', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page)

  await page.getByRole('textbox', { name: 'Ask anything' }).fill(USER_MESSAGE)
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText(AGENT_REPLY, { exact: true })).toBeVisible()

  // 同一会话里再跑一次会调用工具的一轮：这一步是给第 4 问准备真读数，不是给它加装饰。
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(TOOL_PROMPT)
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText(TOOL_REPLY, { exact: true })).toBeVisible()

  // 1. The entry is where a session's other actions are, and it opens the export dialog.
  await page.getByRole('button', { name: `Open actions for ${USER_MESSAGE}` }).click()
  await page.getByRole('menuitem', { name: 'Export session package' }).click()
  const dialog = page.getByRole('dialog', { name: 'Export session package' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio', { name: /Essentials only/ })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: /Everything/ })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  // The sibling text export sits in the same menu, so its own close path is checked here rather than
  // assumed: a retained-dialog value that drives `open` would leave the panel on screen.
  await page.getByRole('button', { name: `Open actions for ${USER_MESSAGE}` }).click()
  await page.getByRole('menuitem', { name: 'Export conversation' }).click()
  const textDialog = page.getByRole('dialog', { name: 'Export conversation' })
  await expect(textDialog).toBeVisible()
  await textDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(textDialog).toBeHidden()

  // 2. Real bytes, through the same channel the dialog calls.
  const destination = join(await app.createTestDirectory('session-package'), 'round-trip.science')
  const exported = await page.evaluate(
    async ({ message, destinationPath }) => {
      const { api } = globalThis as unknown as {
        api: SessionsApi & { projects: { list: () => Promise<Array<{ id: string }>> } }
      }
      const raw = await api.sessions.loadAll()
      const sessions = (
        Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
      ) as Array<{
        id: string
        title?: string
        projectId?: string
      }>
      const session = sessions.find((candidate) => (candidate.title ?? '').includes(message))
      if (!session) return { found: false as const, count: sessions.length }

      return {
        found: true as const,
        projectId: session.projectId ?? '',
        sessionId: session.id,
        result: await api.sessions.exportPackage({
          projectId: session.projectId ?? '',
          sessionId: session.id,
          mode: 'full',
          destinationPath
        })
      }
    },
    { message: USER_MESSAGE, destinationPath: destination }
  )

  expect(exported.found).toBe(true)
  if (!exported.found) return
  expect(exported.result.ok).toBe(true)
  if (!exported.result.ok) return

  // The file is really on disk, and really an archive.
  expect(existsSync(destination)).toBe(true)
  expect(statSync(destination).size).toBe(exported.result.bytes)
  expect(readFileSync(destination).subarray(0, 2).toString('latin1')).toBe('PK')

  // 3. Reading it back: a preview describes what it holds and claims nothing it cannot prove.
  const preview = await page.evaluate(async (packagePath) => {
    const { api } = globalThis as unknown as { api: SessionsApi }
    return api.sessions.previewPackage({ packagePath })
  }, destination)
  expect(preview.accepted).toBe(true)
  if (!preview.accepted) return
  expect(preview.described.counts.messages).toBeGreaterThanOrEqual(2)
  expect(preview.described.mode).toBe('full')
  expect(preview.described.assertion).toEqual({ origin: 'source-party', locallyVerified: false })
  // 导出侧真的签了：这条路不是「能签」，是「导出会签」。署名身份随包走，读者不必相信我们。
  expect(preview.signature?.status).toBe('valid')
  if (preview.signature?.status !== 'valid') return
  expect(preview.signature.signerName).toBeTruthy()
  expect(preview.signature.keyId).toBeTruthy()

  // 3b. 真实窗口里把这份包「选进来」，署名那一行必须自己出现。
  //     原生文件选择器无法无头驱动，所以给主进程一条确定的路径（PURESCIENCE_E2E_PACKAGE_PATH）：
  //     只跳过「选哪个文件」，读包、验签、渲染都走产品自己的路径。
  process.env.PURESCIENCE_E2E_PACKAGE_PATH = destination
  page = await app.restart()
  await page.getByRole('button', { name: `Open actions for ${PROJECT_NAME}` }).click()
  await page.getByRole('menuitem', { name: 'Import session package' }).click()
  const importDialog = page.getByRole('dialog', { name: 'Import session package' })
  await expect(importDialog).toBeVisible()
  await importDialog.getByRole('button', { name: /Choose a package/ }).click()
  const signatureRow = importDialog.locator('[data-testid="package-signature"]')
  await expect(signatureRow).toBeVisible()
  await expect(signatureRow).toContainText(preview.signature.signerName ?? '')
  await expect(signatureRow).not.toHaveClass(/text-destructive/)
  await importDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(importDialog).toBeHidden()
  delete process.env.PURESCIENCE_E2E_PACKAGE_PATH

  // 4. And importing it lands a session of its own — the round trip is closed.
  const imported = await page.evaluate(
    async ({ packagePath, targetProjectId }) => {
      const { api } = globalThis as unknown as { api: SessionsApi }
      const result = await api.sessions.importPackage({ packagePath, confirm: { targetProjectId } })
      const raw = await api.sessions.loadAll()
      const sessions = (
        Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
      ) as Array<{
        id: string
      }>

      return {
        result,
        arrived: sessions.some((session) => session.id === (result.ok ? result.sessionId : ''))
      }
    },
    { packagePath: destination, targetProjectId: exported.projectId }
  )
  expect(imported.result.ok).toBe(true)
  expect(imported.arrived).toBe(true)

  // 5. P6：把这份包交给**独立校验器**（就是文档让接收方跑的那个脚本），一页纸必须回答六件事。
  //    这里是同一台机器上的子进程，不是产品代码：脚本只 import node: 内置模块，跑得通就说明第三方能跑。
  const audit = execFileSync(
    process.execPath,
    [join(process.cwd(), 'scripts/verify-session-package.mjs'), destination, '--markdown'],
    { encoding: 'utf8' }
  )
  const six = audit
    .split('\n')
    .filter((line) => /^[1-6]\. \*\*/.test(line))
    .join('\n')
  console.log(`[p6] audit page, six questions:\n${six}`)
  expect(audit).toContain('## The six questions')
  expect(audit).toContain('Record vs bytes: **intact**')
  for (const index of [1, 2, 3, 4, 5, 6]) expect(audit).toContain(`\n${index}. **`)
  // 模型与审批来自会话文档；这一条断言的是"页面对这两项给出了答案"（哪怕是 not recorded），
  // 而不是"这个假会话正好有模型" —— 后者是别的 spec 的命题。
  expect(audit).toMatch(/3\. \*\*Which model\*\* — (not recorded|.+)\./)
  expect(audit).toMatch(
    /6\. \*\*Approvals\*\* — plan approval: (pending|approved|rejected|not recorded);/
  )
  // 第 4 问：不是「跑了几次」，而是哪几个工具、各几次、返回多少、最慢一次多久 —— 这四项都来自包内
  // `evidence/tool-calls.json` 的字节，读不出来时会明说，不会退化成一句「没工具调用」。
  expect(audit).toMatch(/4\. \*\*What ran\*\* — \d+ messages carried, \d+ tool calls?: /)
  expect(audit).toContain('`write_file`')

  rmSync(destination, { force: true })
})
