import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// 真窗口：Settings→工具 的那个开关，到底有没有改变会话拿到的东西。
//
// 判据来自应用自己：假 agent 把这一会话被交付的 MCP 服务器清单原样复述（`Routed servers: …`），
// 这份清单就是 spawn 时落进 provider 路由的 `mcpServers`。所以这条断言证明的不是「界面勾掉了」，
// 而是「按下去之后，新开的会话真的没有那个服务器」。
//
// 必须新开会话：正在进行的会话保留开场时拿到的工具（面板上写的就是这句话）。先前这版在同一个
// 会话里追问，读数里 chemistry 还在 —— 那不是开关失效，是判据看错了对象。
//
// 关掉再打开两支都要有：只测关掉，一条把服务器永远摘掉的实现也能过。

const ROUTED_PROMPT = 'List the routed MCP servers.'

test.setTimeout(300_000)

const askInFreshConversation = async (
  workspace: import('@playwright/test').Page,
  projectName?: string
): Promise<string> => {
  if (projectName) {
    await createProject(workspace, projectName)
  } else {
    // Inside a project there is no "New project" button in the sidebar — "New" is the fresh session.
    await workspace
      .getByRole('navigation', { name: 'Sessions' })
      .getByRole('button', { name: 'New', exact: true })
      .click()
    await expect(workspace.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  }
  await workspace.getByRole('textbox', { name: 'Ask anything' }).fill(ROUTED_PROMPT)
  await workspace.getByRole('button', { name: 'Send message' }).click()

  const reply = workspace.getByText(/^Routed servers: /).last()
  await expect(reply).toBeVisible({ timeout: 120_000 })
  return reply.innerText()
}

const openToolsPanel = async (
  workspace: import('@playwright/test').Page
): Promise<import('@playwright/test').Locator> => {
  await workspace.getByRole('button', { name: 'Settings', exact: true }).click()
  await workspace.getByRole('button', { name: 'Tools', exact: true }).click()
  return workspace.getByRole('switch', { name: 'Toggle chemistry tools' })
}

test('the Tools switch decides whether the next session is handed chemistry tools', async ({
  app
}) => {
  let workspace = await app.completeOnboarding()
  workspace = await app.configureFakeAgent()

  // Baseline: shipped default is on, so a first session already carries the server.
  expect(await askInFreshConversation(workspace, 'Tool switch baseline')).toContain(
    'purescience_chemistry'
  )

  // Turn it off in the panel this spec is about.
  const toggle = await openToolsPanel(workspace)
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await workspace.getByRole('button', { name: 'Close settings' }).click()

  const afterOff = await askInFreshConversation(workspace)
  console.log(`[tools-switch] off: ${afterOff}`)
  expect(afterOff).not.toContain('purescience_chemistry')

  // And back on: a switch that can only ever remove a capability is not a switch.
  const toggleAgain = await openToolsPanel(workspace)
  await expect(toggleAgain).toHaveAttribute('aria-checked', 'false')
  await toggleAgain.click()
  await expect(toggleAgain).toHaveAttribute('aria-checked', 'true')
  await workspace.getByRole('button', { name: 'Close settings' }).click()

  const afterOn = await askInFreshConversation(workspace)
  console.log(`[tools-switch] on: ${afterOn}`)
  expect(afterOn).toContain('purescience_chemistry')
})
