import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { Page } from 'playwright'

import { test } from '../fixtures/electron-app'

// N13 acceptance, on a real window: a package whose signature does not hold can be **refused** (the
// default) and can also be **taken as unverified material** — but only by a click that says so.
//
// Why the default is refusal: a package edited in transit usually has hashes that agree with each other
// (whoever edits it fixes the manifest too), so the bytes check passes and only the signature catches it.
// Landing that as "the author's record" would leave this machine unable to tell it apart from a real one.
//
// The second door exists because refusing is also wrong as an absolute: the person receiving it may know
// the sender re-signed with a new key, or may be reading it as evidence to inspect rather than a record to
// trust. What must never happen is that clicking "Import" silently means "import a forgery".
//
// The package is made the way the app makes one (export through its own channel), then one member is
// edited without touching the manifest or the signature — the self-consistent forgery the signature is for.

const USER_MESSAGE = 'Summarize the deterministic fixture.'
const AGENT_REPLY = `Deterministic reply: ${USER_MESSAGE}`
const PROJECT_NAME = 'Invalid signature import'

const createProjectNamed = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Name').fill(PROJECT_NAME)
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
}

/**
 * 让这份包变成「签名不成立」：把本机的签名身份删掉再重启，应用会生成一把新钥匙 —— 于是这份由**旧钥匙**
 * 签的包，在本机就成了一份「签名不成立」的记录。
 *
 * 为什么不用改包里的字节来造：改成员只会让字节校验变红（哈希对不上），而签名签的是**清单**；现实里真正
 * 危险的那一种（改完顺手把清单哈希也改对的伪造）要在测试里手搓清单，反而离用户会遇到的情形更远。这里造的
 * 是另一台机器、另一把钥匙签来的包 —— 收包方最常见的「验不过」。
 */
/**
 * 造一份「签名不成立、但字节自洽」的包：只改 `manifest.json` 里的会话标题，成员一个字节都不动。
 *
 * 为什么这条造法对：签名签的是**清单**，清单变了签名就对不上（`payload-changed`）；而成员没动，字节校验
 * 仍然是 intact —— 正好是界面上要分开报的那一格。用字符串替换而不是「解析→改→重新序列化」：重排清单会
 * 把别的字段一起搅进去（试过一次，校验器报的是 `signature.json` 未被声明，把真正的原因埋掉了）。
 */
const forgeManifestTitle = (source: string, destination: string): void => {
  const members = unzipSync(new Uint8Array(readFileSync(source)))
  const manifestText = strFromU8(members['manifest.json']!)
  const replaced = manifestText.replace(/("title"\s*:\s*")([^"]*)"/, (_match, head: string, title: string) => {
    // 换成一句**只可能来自伪造清单**的标题：原会话的标题和正文里的第一句是同一句，按那句话点会命中原件。
    return `${head}Reading taken from a forged package (${title.length})"`
  })
  if (replaced === manifestText) throw new Error('no title in the manifest to edit')
  members['manifest.json'] = strToU8(replaced)
  writeFileSync(destination, zipSync(members, { level: 6 }))
}

test('a package whose signature does not hold is refused by default and importable only by an explicit click', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProjectNamed(page)

  await page.getByRole('textbox', { name: 'Ask anything' }).fill(USER_MESSAGE)
  await page.getByRole('button', { name: 'Send message' }).click()
  // 假 agent 的回合一两分钟也正常（真窗口里要落库、要刷新），给足时间再判红。
  await expect(page.getByText(AGENT_REPLY, { exact: true })).toBeVisible({ timeout: 180_000 })

  const directory = await app.createTestDirectory('invalid-signature')
  const signed = join(directory, 'signed.science')
  const forged = join(directory, 'forged.science')

  const exported = await page.evaluate(
    async ({ message, destinationPath }) => {
      const { api } = globalThis as unknown as {
        api: {
          sessions: {
            loadAll: () => Promise<unknown>
            exportPackage: (request: {
              projectId: string
              sessionId: string
              mode: 'full'
              destinationPath: string
            }) => Promise<{ ok: boolean }>
          }
        }
      }
      const raw = await api.sessions.loadAll()
      const sessions = (
        Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
      ) as Array<{ id: string; title?: string; projectId?: string }>
      const session = sessions.find((candidate) => (candidate.title ?? '').includes(message))
      if (!session) return { found: false as const }
      const result = await api.sessions.exportPackage({
        projectId: session.projectId ?? '',
        sessionId: session.id,
        mode: 'full',
        destinationPath
      })
      return { found: true as const, ok: result.ok, projectId: session.projectId ?? '' }
    },
    { message: USER_MESSAGE, destinationPath: signed }
  )
  expect(exported.found).toBe(true)
  if (!exported.found) return
  expect(exported.ok).toBe(true)

  forgeManifestTitle(signed, forged)

  // 1. The default door is shut, and it says why with the specific name.
  const refused = await page.evaluate(async (packagePath) => {
    const { api } = globalThis as unknown as {
      api: {
        sessions: {
          importPackage: (request: {
            packagePath: string
            confirm: { targetProjectId: string }
          }) => Promise<{ ok: boolean; reason?: string }>
        }
      }
    }
    const raw = await (
      globalThis as unknown as {
        api: { projects: { list: () => Promise<Array<{ id: string }>> } }
      }
    ).api.projects.list()
    return api.sessions.importPackage({
      packagePath,
      confirm: { targetProjectId: raw[0]?.id ?? '' }
    })
  }, forged)
  expect(refused).toEqual({ ok: false, reason: 'signature-invalid' })

  // 2. The dialog, on a real window, offers the second door and keeps the warning on screen.
  process.env.PURESCIENCE_E2E_PACKAGE_PATH = forged
  page = await app.restart()
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await page.getByRole('button', { name: `Open actions for ${PROJECT_NAME}` }).click()
  await page.getByRole('menuitem', { name: 'Import session package' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import session package' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /Choose a package/ }).click()

  await expect(dialog.locator('[data-testid="package-signature"]')).toHaveClass(/text-destructive/)
  await expect(dialog.locator('[data-testid="package-signature-warning"]')).toBeVisible()
  const unverified = dialog.locator('[data-testid="package-import-unverified"]')
  await expect(unverified).toBeVisible()

  // 3. Clicking it lands the session — the landed block reports what became rows on this machine.
  await unverified.click()
  await expect(dialog.locator('[data-testid="package-landed"]')).toBeVisible({ timeout: 60_000 })

  // 4. 会话本身也要说这件事：关掉面板、打开刚导入的那一份，横幅上仍是「签名不成立」。
  //    导入完成后面板不会自动跳进会话（它在首页），所以这里走用户真实的两步：关面板、点会话。
  const importedId = (await dialog.locator('[data-testid="package-imported-id"]').innerText()).trim()
  await dialog.getByRole('button', { name: /Cancel|取消/ }).click()
  // 会话标题来自包里的会话正文（不是清单），所以按 id 反查标题再点 —— 不猜它叫什么叫。
  const importedTitle = await page.evaluate(async (sessionId) => {
    const raw = await (
      globalThis as unknown as { api: { sessions: { loadAll: () => Promise<unknown> } } }
    ).api.sessions.loadAll()
    const sessions = (
      Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
    ) as Array<{ id: string; title?: string }>
    return sessions.find((candidate) => candidate.id === sessionId)?.title ?? ''
  }, importedId)
  expect(importedTitle.length).toBeGreaterThan(0)
  // 首页的列表只显示最近几条，先回到这个项目，再点它名下的那份会话。
  await page.getByText(PROJECT_NAME, { exact: false }).first().click()
  // 打开**导入生成的那一份**：标题是伪造清单里独有的那句，所以在全局搜索里点它，不会像按原句点那样
  // 先命中原件（那是前面几轮红的真正原因）。同时这一格也在判「导完不重启能不能看到」——搜索按磁盘读，
  // 与侧栏是否刷新无关；侧栏是否当场长出新行另由下面的横幅断言与首页 upsert 覆盖。
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  const search = page.getByRole('combobox')
  await search.fill('forged package')
  const hit = page.getByRole('option', { name: /Reading taken from a forged package/ }).first()
  await expect(hit).toBeVisible({ timeout: 30_000 })
  await hit.click()

  // 诊断：把打开后的整页文字与横幅节点数落盘，下一次读它就知道是「页面没切过去」还是「横幅少了那行」。
  await page.waitForTimeout(3000)
  writeFileSync('/tmp/n13-page.txt', await page.locator('body').innerText())
  writeFileSync(
    '/tmp/n13-sessions.txt',
    JSON.stringify(
      await page.evaluate(async () => {
        const raw = await (
          globalThis as unknown as { api: { sessions: { loadAll: () => Promise<unknown> } } }
        ).api.sessions.loadAll()
        const sessions = (
          Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
        ) as Array<{ id: string; title?: string; projectId?: string }>
        return sessions.map((session) => ({ id: session.id, title: session.title }))
      }),
      null,
      2
    )
  )
  writeFileSync(
    '/tmp/n13-banner.txt',
    JSON.stringify({
      bannerCount: await page.locator('[data-testid="session-import-posture"]').count(),
      invalidCount: await page.locator('[data-testid="session-import-posture-signature-invalid"]').count(),
      url: page.url()
    })
  )
  const banner = page.locator('[data-testid="session-import-posture-signature-invalid"]')
  await expect(banner).toBeVisible({ timeout: 60_000 })
  delete process.env.PURESCIENCE_E2E_PACKAGE_PATH
})
