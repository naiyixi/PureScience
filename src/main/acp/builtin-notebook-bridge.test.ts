import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  flattenToolResult,
  openBuiltinChemistryBridge,
  openBuiltinNotebookBridge
} from './builtin-notebook-bridge'
import { ToolRegistry, type ToolGate } from '../agent-runtime/tool-registry'
import { CancellationToken } from '../agent-runtime/cancellation'

const FAKE_SERVER = join(__dirname, '../../../e2e/fixtures/fake-notebook-mcp-server.mjs')

const allowAllGate: ToolGate = { authorize: async () => ({ decision: 'allow' }) }

const openFake = (): ReturnType<typeof openBuiltinNotebookBridge> =>
  openBuiltinNotebookBridge({
    entryPath: FAKE_SERVER,
    endpoint: 'http://127.0.0.1:9/unused',
    token: 'fake-token',
    projectName: 'purescience',
    sessionId: 'session-1',
    workspaceCwd: '/tmp/workspace'
  })

describe('builtin notebook MCP bridge', () => {
  it('exposes only allowlisted notebook tools with their schema, calls the server, and closes', async () => {
    const bridge = await openFake()
    try {
      expect(bridge.toolNames.sort()).toEqual(['notebook_execute', 'notebook_state'])
      const execute = bridge.tools.find((tool) => tool.name === 'notebook_execute')
      expect(execute?.description).toContain('Execute one Python cell')
      expect(execute?.description).toContain('"required":["code"]')
      expect(execute?.requiredArguments).toEqual(['code'])
      expect(execute?.defaultTimeoutMs).toBe(900_000)

      const registry = new ToolRegistry(allowAllGate)
      for (const spec of bridge.tools) registry.register(spec)
      const token = new CancellationToken()

      const ok = await registry.dispatch(
        { id: 'c1', name: 'notebook_execute', arguments: { code: 'print(1 + 1)' } },
        { token, turn: 1 }
      )
      expect(ok.ok).toBe(true)
      expect(ok.text).toContain('"stdout":"2\\n"')
      // Image payloads are not pushed into the model's context; the placeholder names the type.
      expect(ok.text).toContain('[image/png: 2048 base64 chars omitted')
      expect(ok.text).not.toContain('AAAAAAAA')

      const missing = await registry.dispatch(
        { id: 'c2', name: 'notebook_execute', arguments: {} },
        { token, turn: 1 }
      )
      expect(missing.ok).toBe(false)
      expect(missing.text).toContain('missing required arguments')
      expect(missing.text).toContain('code')

      const failed = await registry.dispatch(
        { id: 'c3', name: 'notebook_execute', arguments: { code: 'raise_error()' } },
        { token, turn: 1 }
      )
      expect(failed.ok).toBe(false)
      expect(failed.text).toContain('NameError')

      const state = await registry.dispatch(
        { id: 'c4', name: 'notebook_state', arguments: {} },
        { token, turn: 1 }
      )
      expect(state.ok).toBe(true)
      expect(state.text).toBe('cells=1')
    } finally {
      await bridge.close()
    }
  })

  it('bridges the chemistry server with only its three RDKit tools and forwards PURESCIENCE_CHEM_PYTHON', async () => {
    const bridge = await openBuiltinChemistryBridge({
      entryPath: FAKE_SERVER,
      pythonPath: '/opt/example/python3',
      env: { ...process.env, FAKE_MCP_MODE: 'chemistry' }
    })
    try {
      expect(bridge.toolNames.sort()).toEqual([
        'chem_descriptors',
        'chem_similarity',
        'chem_substructure'
      ])
      expect(bridge.tools.some((tool) => tool.name === 'notebook_execute')).toBe(false)
      const registry = new ToolRegistry(allowAllGate)
      for (const spec of bridge.tools) registry.register(spec)
      const result = await registry.dispatch(
        { id: 'chem1', name: 'chem_descriptors', arguments: { smiles: 'c1ccccc1' } },
        { token: new CancellationToken(), turn: 1 }
      )
      expect(result.ok).toBe(true)
      expect(result.text).toContain('C6H6')
      expect(result.text).toContain('78.114')
      expect(result.text).toContain('/opt/example/python3')
    } finally {
      await bridge.close()
    }
  })

  it('fails loudly when the entry script cannot serve notebook tools', async () => {
    await expect(
      openBuiltinNotebookBridge({
        entryPath: join(__dirname, '../../../e2e/fixtures/fake-notebook-mcp-server.mjs'),
        command: '/bin/false',
        endpoint: 'http://127.0.0.1:9/unused',
        token: 'fake-token',
        projectName: 'purescience',
        sessionId: 'session-1',
        workspaceCwd: '/tmp/workspace'
      })
    ).rejects.toThrow(/notebook MCP bridge failed/)
  })
})

// S6.2: the placeholder a notebook image leaves behind now names a real file, because the chart Visual
// Critic reads bytes from disk — the MCP result itself only carries base64.
describe('notebook bridge tool image scratch (S6.2)', () => {
  it('writes an image item to the scratch directory and names the path; without a scratch it stays a bare placeholder', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ps-tool-images-'))
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    let index = 0
    try {
      const result = {
        content: [
          { type: 'text', text: 'saved figure' },
          { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }
        ]
      }
      const withScratch = flattenToolResult(result, { directory, nextIndex: () => index++ })
      expect(withScratch).toContain('saved figure')
      expect(withScratch).toContain(`saved at ${join(directory, 'tool-image-0.png')}`)
      expect(readFileSync(join(directory, 'tool-image-0.png')).equals(bytes)).toBe(true)

      const without = flattenToolResult(result)
      expect(without).toContain('shown in the notebook preview]')
      expect(without).not.toContain('saved at')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
