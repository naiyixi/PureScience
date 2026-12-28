// Real-contract integration for the built-in runtime's knowledge bridge (PB-7).
//
// PB-1 shipped `openBuiltinKnowledgeBridge` with a mocked stdio contract test only: it never started the
// app's knowledge MCP server, never hit the local RPC server, never proved the env handshake
// (PURESCIENCE_KNOWLEDGE_RPC_* + session/project ids) that the production composition root relies on.
// This file drives the production path instead: a genuine NotebookLocalRpcServer (the same class the app
// runs) + a genuine stdio child running `runKnowledgeMcpServer` + the bridge's own allowlisted ToolSpecs
// called exactly as the runtime calls them. The reading is a search hit whose sha256 matches the bytes
// on disk, and a missing capability token being refused.

import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { build } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'

import { createKnowledgeModule } from '../knowledge/knowledge-module'
import { createKnowledgeCitationVerifier } from '../knowledge/knowledge-citation'
import { createKnowledgeContentReader } from '../knowledge/knowledge-transport-io'
import { createKnowledgeWikiGenerator } from '../knowledge/knowledge-wiki'
import { createKnowledgeRpcCalls } from '../knowledge/knowledge-rpc-calls'
import { NotebookLocalRpcServer } from '../notebook/local-rpc-server'
import { NotebookRunRepository } from '../notebook/repository'
import { NotebookRuntimeService } from '../notebook/runtime-service'
import { CancellationToken } from '../agent-runtime/cancellation'
import { openBuiltinKnowledgeBridge } from './builtin-capability-bridge'

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

const tempDir = async (prefix: string): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(path)
  return path
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

// The child must be plain Node with a clean stdout (JSON-RPC only), so the entry is bundled like the
// production entry point rather than executed from TypeScript.
let cachedEntry: string | undefined
const bundleKnowledgeMcpEntry = async (): Promise<string> => {
  if (cachedEntry) return cachedEntry
  const workDir = join(tmpdir(), `knowledge-bridge-bundle-${process.pid}`)
  await mkdir(workDir, { recursive: true })
  const entry = join(workDir, 'entry.ts')
  await writeFile(
    entry,
    `import { runKnowledgeMcpServer } from ${JSON.stringify(
      join(process.cwd(), 'src/main/knowledge/knowledge-mcp-server.ts')
    )}\nvoid runKnowledgeMcpServer()\n`,
    'utf8'
  )
  const outfile = join(workDir, 'entry.mjs')
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'silent',
    external: ['electron']
  })
  cachedEntry = outfile
  return outfile
}

type BridgeServer = {
  module: ReturnType<typeof createKnowledgeModule>
  connection: Awaited<ReturnType<NotebookLocalRpcServer['issueKnowledgeConnection']>>
}

const startServer = async (dataRoot: string): Promise<BridgeServer> => {
  const service = new NotebookRuntimeService({
    configRoot: dataRoot,
    dataRoot,
    projectName: 'default-project',
    repository: new NotebookRunRepository(dataRoot),
    executorFactory: () => ({
      execute: async () => ({
        status: 'completed' as const,
        stdout: '',
        stderr: '',
        traceback: '',
        cwdAfter: dataRoot,
        outputs: [],
        workingFiles: []
      }),
      shutdown: async () => ({ reaped: true })
    })
  })
  const module = createKnowledgeModule({
    root: dataRoot,
    roots: [dataRoot],
    verifier: createKnowledgeCitationVerifier({ reader: createKnowledgeContentReader() })
  })
  const wiki = createKnowledgeWikiGenerator({
    reader: { read: async (path) => readFile(path, 'utf8').catch(() => undefined) }
  })
  const server = new NotebookLocalRpcServer(service, {
    transport: 'tcp',
    token: 'master-token',
    knowledge: (() => {
      const calls = createKnowledgeRpcCalls(module, wiki)
      return {
        search: (_sessionId: string, request: { text: string; limit?: number }) =>
          calls.search(request),
        registerSource: (_sessionId: string, request: Parameters<typeof calls.registerSource>[0]) =>
          calls.registerSource(request),
        listSources: () => calls.listSources(),
        renderWiki: (_sessionId: string, folder: string) => calls.renderWiki(folder),
        removeSource: (_sessionId: string, sourceId: string) => calls.removeSource(sourceId)
      }
    })()
  })
  const connection = await server.issueKnowledgeConnection('session-1', 'project-1')
  return { module, connection }
}

const runTool = async (
  bridge: Awaited<ReturnType<typeof openBuiltinKnowledgeBridge>>,
  name: string,
  args: Record<string, unknown>
): Promise<string> => {
  const tool = bridge.tools.find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`bridge does not expose ${name}`)
  const result = await tool.run(args, { token: new CancellationToken(), turn: 1 })
  return typeof result === 'string' ? result : result.text
}

describe('builtin knowledge bridge over the real RPC server and a real stdio child (PB-7)', () => {
  it('lists and searches through the bridge tools with a citation whose sha256 matches the bytes on disk', async () => {
    const dataRoot = await tempDir('knowledge-bridge-root-')
    await mkdir(join(dataRoot, 'papers'), { recursive: true })
    const notePath = join(dataRoot, 'papers', 'notes.md')
    const body =
      '# Cohort\nTP53 amplification was observed in 12 of 40 samples\nEGFR remained wild type\n'
    await writeFile(notePath, body, 'utf8')

    const { module, connection } = await startServer(dataRoot)
    await module.register({ kind: 'file', path: notePath })
    const entry = await bundleKnowledgeMcpEntry()

    const bridge = await openBuiltinKnowledgeBridge({
      entryPath: entry,
      endpoint: connection.endpoint,
      token: connection.token,
      sessionId: 'session-1',
      projectId: 'project-1',
      env: process.env
    })
    try {
      // Only the read-only pair is allowlisted; the mutating tools the server exposes stay off the bridge.
      expect([...bridge.toolNames].sort()).toEqual(['knowledge_list_sources', 'knowledge_search'])
      const searchTool = bridge.tools.find((tool) => tool.name === 'knowledge_search')!
      expect(searchTool.concurrencySafe).toBe(true)
      expect(searchTool.reobtainable).toBe(true)

      const listed = JSON.parse(await runTool(bridge, 'knowledge_list_sources', {})) as {
        unreadable: boolean
        sources: { label: string; location: string }[]
      }
      expect(listed.unreadable).toBe(false)
      expect(listed.sources.map((source) => source.label)).toEqual(['notes.md'])

      const searched = JSON.parse(await runTool(bridge, 'knowledge_search', { query: 'TP53' })) as {
        status: string
        results: {
          label: string
          locator: { kind: string; path: string; startLine: number; endLine: number }
          sha256: string
        }[]
      }
      expect(searched.status).toBe('ok')
      expect(searched.results.length).toBeGreaterThan(0)
      expect(searched.results[0]!.label).toBe('notes.md')
      expect(searched.results[0]!.locator.path).toBe(notePath)
      expect(searched.results[0]!.locator.startLine).toBe(2)
      // The citation digest covers the cited line, not the whole file (see knowledge-mcp.integration.test.ts).
      expect(searched.results[0]!.sha256).toBe(
        sha256('TP53 amplification was observed in 12 of 40 samples')
      )
    } finally {
      await bridge.close()
    }
  }, 90_000)

  it('is refused when the bridge presents a token the RPC server did not issue for this session', async () => {
    const dataRoot = await tempDir('knowledge-bridge-root-bad-token-')
    await mkdir(join(dataRoot, 'papers'), { recursive: true })
    const notePath = join(dataRoot, 'papers', 'notes.md')
    await writeFile(notePath, 'TP53 amplification was observed in 12 of 40 samples\n', 'utf8')

    const { module, connection } = await startServer(dataRoot)
    await module.register({ kind: 'file', path: notePath })
    const entry = await bundleKnowledgeMcpEntry()

    const bridge = await openBuiltinKnowledgeBridge({
      entryPath: entry,
      endpoint: connection.endpoint,
      token: 'not-the-issued-token',
      sessionId: 'session-1',
      projectId: 'project-1',
      env: process.env
    })
    try {
      await expect(runTool(bridge, 'knowledge_search', { query: 'TP53' })).rejects.toThrow()
    } finally {
      await bridge.close()
    }
  }, 90_000)
})
