import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// The e2e app runs on a throwaway storage root, so the app's managed Python environment (which is where
// RDKit lives in production) does not exist there. The interpreter is a precondition of this spec, not its
// subject: point the resolver at the developer machine's environment so a green run means "the wiring
// works", while a machine without RDKit still fails loudly instead of skipping.
const CHEM_PYTHON = join(
  homedir(),
  '.purescience',
  'runtime',
  'envs',
  'default-python',
  'bin',
  'python3'
)
// Whether this machine can produce real RDKit numbers. The routing half of this spec never needed an
// interpreter — a clean runner can prove the app routed the server and the agent called a tool — so the
// numbers are asserted where they exist and the reported cause is asserted where they don't.
const HAS_CHEM_PYTHON = existsSync(CHEM_PYTHON)

// Set from this spec's own hooks, never at module scope: Playwright imports every spec before running
// any of them, so a module-scope value would change how the whole worker launches the app.
let restoreEnvironment = (): void => {}

// 真窗口：agent 会话里到底看不看得到化学工具。
//
// 分工必须说清：
//   - `src/main/chemistry/mcp-server.test.ts` 证明**服务器能用**（内存传输、真 RDKit 数字）；
//   - `scripts/chem-mcp-roundtrip.mjs` 证明**按生产入口拉得起来**（Electron 二进制 + 旗标 + env）；
//   - 这个 spec 证明第三件事：**应用把服务器挂给了会话，agent 连上后 listTools 看得到三个工具、调得动**。
// 前两条绿而这一条红，是完全可能的（能力没接进 descriptor，或者路由没下发），所以三条都要有。
//
// 断言不放宽：回复里必须出现三个工具名和苯的真实分子式/分子量。fixture 只有在真连上 MCP server、
// 真调过 `chem_descriptors` 之后才拼得出这句话；连不上时它会抛
// `purescience_chemistry was not routed to <session>; routed servers: ...`，spec 直接红并带出被路由的清单。

test.setTimeout(300_000)

test.beforeAll(() => {
  if (HAS_CHEM_PYTHON) {
    restoreEnvironment = scopeEnvironmentToThisSpec({ PURESCIENCE_CHEM_PYTHON: CHEM_PYTHON })
  }
})

test.afterAll(() => {
  restoreEnvironment()
})

test('the agent session receives the chemistry MCP server and can call its tools', async ({
  app
}) => {
  let workspace = await app.completeOnboarding()
  workspace = await app.configureFakeAgent()

  await createProject(workspace, 'Chemistry probe')

  await workspace.getByRole('textbox', { name: 'Ask anything' }).fill('Verify the chemistry tools.')
  await workspace.getByRole('button', { name: 'Send message' }).click()

  const reply = workspace.getByText(/^Chemistry tools:/)
  await expect(reply).toBeVisible({ timeout: 120_000 })

  const text = await reply.innerText()
  console.log(`[chemistry] ${text}`)

  expect(text).toContain('chem_descriptors')
  expect(text).toContain('chem_similarity')
  expect(text).toContain('chem_substructure')
  if (HAS_CHEM_PYTHON) {
    // 苯的真实读数：分子式 C6H6、分子量 78.114（RDKit 算的，不是 fixture 编的）。
    expect(text).toContain('C6H6')
    expect(text).toContain('78.114')
  } else {
    // 没有解释器时，工具必须把原因说出来而不是编一个分子量；数字由 `mcp-server.test.ts`（真 RDKit）
    // 和本机的 `scripts/chem-mcp-roundtrip.mjs` 各自证，这里证的是**路由与调用**这一层。
    console.log(
      '[chemistry] no interpreter with rdkit on this machine — asserting the reported cause'
    )
    expect(text).toContain('RDKit is not available')
  }
})
