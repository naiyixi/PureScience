// Real-protocol test: a real MCP client talks to the chemistry server over an in-memory transport, and the
// numbers come out of RDKit. A fixture would prove the wiring; these assertions prove the tools return
// computed values (benzene's formula, a benzene ring matching itself, aspirin ≈ salicylic acid).
//
// When no interpreter with rdkit is reachable the whole file skips with the reason — a skip is not a pass.

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  CHEMISTRY_DESCRIPTORS_TOOL_NAME,
  CHEMISTRY_SIMILARITY_TOOL_NAME,
  CHEMISTRY_SUBSTRUCTURE_TOOL_NAME
} from '../../shared/chemistry'
import { createChemistryMcpServer } from './mcp-server'
import { computeSimilarity, resetChemPythonCache, resolveChemPython } from './tools'

const interpreter = await resolveChemPython()

type ToolPayload = Record<string, unknown>

const readPayload = (result: unknown): ToolPayload => {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  const text = content.find((entry) => entry.type === 'text')?.text ?? '{}'
  return JSON.parse(text) as ToolPayload
}

describe.skipIf(!interpreter)('chemistry MCP server (RDKit)', () => {
  let client: Client
  let server: ReturnType<typeof createChemistryMcpServer>

  beforeAll(async () => {
    resetChemPythonCache()
    server = createChemistryMcpServer()
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    client = new Client({ name: 'chemistry-test', version: '1.0.0' })
    await client.connect(clientTransport)
  })

  afterAll(async () => {
    await client?.close()
    await server?.close()
  })

  it('advertises the three chemistry tools', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((tool) => tool.name).sort()
    expect(names).toEqual(
      [
        CHEMISTRY_DESCRIPTORS_TOOL_NAME,
        CHEMISTRY_SIMILARITY_TOOL_NAME,
        CHEMISTRY_SUBSTRUCTURE_TOOL_NAME
      ].sort()
    )
  })

  it('computes benzene descriptors from the structure', async () => {
    const payload = readPayload(
      await client.callTool({
        name: CHEMISTRY_DESCRIPTORS_TOOL_NAME,
        arguments: { smiles: 'c1ccccc1' }
      })
    )
    expect(payload.formula).toBe('C6H6')
    expect(payload.molecularWeight).toBeCloseTo(78.114, 2)
    expect(payload.tpsa).toBeCloseTo(0, 3)
    expect(payload.hBondDonors).toBe(0)
    expect(payload.rotatableBonds).toBe(0)
  })

  it('canonicalizes a non-canonical SMILES', async () => {
    const payload = readPayload(
      await client.callTool({
        name: CHEMISTRY_DESCRIPTORS_TOOL_NAME,
        arguments: { smiles: 'OC(=O)C' }
      })
    )
    // Acetic acid written backwards must come back in RDKit's canonical form, not as given.
    expect(payload.canonicalSmiles).toBe('CC(=O)O')
    expect(payload.formula).toBe('C2H4O2')
  })

  it('finds a carboxylic acid substructure and reports where', async () => {
    const payload = readPayload(
      await client.callTool({
        name: CHEMISTRY_SUBSTRUCTURE_TOOL_NAME,
        arguments: { smiles: 'CC(=O)Oc1ccccc1C(=O)O', smarts: 'C(=O)[OH]' }
      })
    )
    expect(payload.matchCount).toBe(1)
    // RDKit reports heavy atoms only (the [OH] hydrogen is not an atom index), so the acid shows up as
    // C, O, O — atoms 10/11/12 in aspirin's SMILES order.
    expect(payload.matches).toEqual([[10, 11, 12]])
  })

  it('ranks a near-identical pair above an unrelated one', async () => {
    const near = readPayload(
      await client.callTool({
        name: CHEMISTRY_SIMILARITY_TOOL_NAME,
        arguments: { smilesA: 'CC(=O)Oc1ccccc1C(=O)O', smilesB: 'OC(=O)c1ccccc1O' }
      })
    )
    const far = readPayload(
      await client.callTool({
        name: CHEMISTRY_SIMILARITY_TOOL_NAME,
        arguments: { smilesA: 'CC(=O)Oc1ccccc1C(=O)O', smilesB: 'CCCCCCCC' }
      })
    )
    expect(near.fingerprint).toBe('morgan')
    expect(near.bits).toBe(2048)
    expect(near.tanimoto as number).toBeGreaterThan(0.4)
    expect(near.tanimoto as number).toBeGreaterThan(far.tanimoto as number)
    // The same fingerprint pair carries all three metrics; for binary vectors Dice ≥ Tanimoto and
    // cosine ≥ Dice (AM–GM), and both rank this pair above the unrelated one.
    expect(near.dice as number).toBeGreaterThan(near.tanimoto as number)
    expect(near.cosine as number).toBeGreaterThanOrEqual(near.dice as number)
    expect(near.dice as number).toBeGreaterThan(far.dice as number)
    expect(near.cosine as number).toBeGreaterThan(far.cosine as number)
  })

  it('reports all three metrics as 1 for identical structures', async () => {
    for (const fingerprint of ['morgan', 'maccs'] as const) {
      const payload = readPayload(
        await client.callTool({
          name: CHEMISTRY_SIMILARITY_TOOL_NAME,
          arguments: {
            smilesA: 'CC(=O)Oc1ccccc1C(=O)O',
            smilesB: 'OC(=O)c1ccccc1OC(C)=O',
            fingerprint
          }
        })
      )
      expect(payload.fingerprint).toBe(fingerprint)
      expect(payload.tanimoto).toBe(1)
      expect(payload.dice).toBe(1)
      expect(payload.cosine).toBe(1)
    }
  })

  it('can compare the same pair with MACCS keys instead of Morgan', async () => {
    const maccs = readPayload(
      await client.callTool({
        name: CHEMISTRY_SIMILARITY_TOOL_NAME,
        arguments: {
          smilesA: 'CC(=O)Oc1ccccc1C(=O)O',
          smilesB: 'OC(=O)c1ccccc1O',
          fingerprint: 'maccs'
        }
      })
    )
    // RDKit's MACCS vector is 167 bits: bit 0 is unused, bits 1–166 are the 166 MACCS keys.
    expect(maccs.fingerprint).toBe('maccs')
    expect(maccs.bits).toBe(167)
    expect(maccs.tanimoto as number).toBeGreaterThan(0.4)
    expect(maccs.dice as number).toBeGreaterThan(maccs.tanimoto as number)
    expect(maccs.cosine as number).toBeGreaterThanOrEqual(maccs.dice as number)
  })

  it('names an unknown fingerprint instead of returning a number', async () => {
    const payload = (await computeSimilarity(
      'CC(=O)Oc1ccccc1C(=O)O',
      'OC(=O)c1ccccc1O',
      undefined,
      'pubchem' as never
    )) as { error?: string }
    expect(String(payload.error)).toContain("unknown fingerprint: 'pubchem'")
  })

  it('reports an invalid SMILES as an error instead of a fake number', async () => {
    const payload = readPayload(
      await client.callTool({
        name: CHEMISTRY_DESCRIPTORS_TOOL_NAME,
        arguments: { smiles: 'C1CC' }
      })
    )
    expect(String(payload.error)).toContain('invalid SMILES')
  })
})
