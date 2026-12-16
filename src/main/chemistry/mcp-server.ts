// Agent-facing chemistry MCP server (RDKit-backed descriptors, substructure search, fingerprint similarity).
//
// Unlike figure/pdf/host-query this one has no app state to reach: the compute runs in a Python interpreter
// that already carries RDKit, so the server is self-contained and can also be launched by an outside client
// (the same property the literature and deck servers have). That keeps it honest — nothing here depends on
// the UI being open, so a reading from this server is a reading of the tools themselves.
//
// The interpreter is taken from PURESCIENCE_CHEM_PYTHON when set (the app points it at its managed runtime),
// otherwise the first of python3 / python that can `import rdkit` wins.

import type { McpServerStdio } from '@agentclientprotocol/sdk'
import { McpServer as ModelContextProtocolServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import {
  CHEMISTRY_DESCRIPTORS_TOOL_DESCRIPTION,
  CHEMISTRY_DESCRIPTORS_TOOL_NAME,
  CHEMISTRY_FINGERPRINT_NAMES,
  CHEMISTRY_MCP_SERVER_NAME,
  CHEMISTRY_SIMILARITY_TOOL_DESCRIPTION,
  CHEMISTRY_SIMILARITY_TOOL_NAME,
  CHEMISTRY_SUBSTRUCTURE_TOOL_DESCRIPTION,
  CHEMISTRY_SUBSTRUCTURE_TOOL_NAME
} from '../../shared/chemistry'
import { computeDescriptors, computeSimilarity, computeSubstructure } from './tools'
import { CHEMISTRY_MCP_SERVER_ARG } from '../mcp-server-args'

const smilesSchema = z
  .string()
  .min(1)
  .describe('A SMILES string, e.g. "CC(=O)Oc1ccccc1C(=O)O" for aspirin.')

const descriptorsToolDefinition = {
  title: 'Compute molecular descriptors (RDKit)',
  description: CHEMISTRY_DESCRIPTORS_TOOL_DESCRIPTION,
  inputSchema: { smiles: smilesSchema }
}

const substructureToolDefinition = {
  title: 'Substructure search (RDKit)',
  description: CHEMISTRY_SUBSTRUCTURE_TOOL_DESCRIPTION,
  inputSchema: {
    smiles: smilesSchema,
    smarts: z
      .string()
      .min(1)
      .describe(
        'A SMARTS pattern, e.g. "c1ccccc1" for a benzene ring or "C(=O)[OH]" for a carboxylic acid.'
      )
  }
}

const similarityToolDefinition = {
  title: 'Fingerprint similarity (Morgan / MACCS keys)',
  description: CHEMISTRY_SIMILARITY_TOOL_DESCRIPTION,
  inputSchema: {
    smilesA: smilesSchema.describe('First structure (SMILES).'),
    smilesB: smilesSchema.describe('Second structure (SMILES).'),
    fingerprint: z
      .enum(CHEMISTRY_FINGERPRINT_NAMES)
      .optional()
      .describe(
        'Fingerprint to compare: "morgan" (radius 2, 2048 bits; the default) or "maccs" (the 166 MACCS keys).'
      )
  }
}

// `pythonPath` is only needed when the server is hosted in-process (the HTTP host): a spawned stdio child
// gets it through PURESCIENCE_CHEM_PYTHON instead.
const createChemistryMcpServer = ({
  pythonPath
}: { pythonPath?: string } = {}): ModelContextProtocolServer => {
  const server = new ModelContextProtocolServer({
    name: CHEMISTRY_MCP_SERVER_NAME,
    version: '1.0.0'
  })

  server.registerTool(
    CHEMISTRY_DESCRIPTORS_TOOL_NAME,
    descriptorsToolDefinition,
    async ({ smiles }) => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify(await computeDescriptors(smiles, pythonPath), null, 2)
        }
      ]
    })
  )

  server.registerTool(
    CHEMISTRY_SUBSTRUCTURE_TOOL_NAME,
    substructureToolDefinition,
    async ({ smiles, smarts }) => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify(await computeSubstructure(smiles, smarts, pythonPath), null, 2)
        }
      ]
    })
  )

  server.registerTool(
    CHEMISTRY_SIMILARITY_TOOL_NAME,
    similarityToolDefinition,
    async ({ smilesA, smilesB, fingerprint }) => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            await computeSimilarity(smilesA, smilesB, pythonPath, fingerprint),
            null,
            2
          )
        }
      ]
    })
  )

  return server
}

// Config for a client that spawns this server as a child (Electron's own entry point, or any ACP client).
const createChemistryMcpServerConfig = ({
  command,
  entryPath,
  pythonPath
}: {
  command: string
  entryPath: string
  pythonPath?: string
}): McpServerStdio => ({
  name: CHEMISTRY_MCP_SERVER_NAME,
  command,
  args: [entryPath, CHEMISTRY_MCP_SERVER_ARG],
  env: [
    // Electron's own binary has to be told to behave as Node when it runs this entry point.
    { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
    // The managed runtime ships RDKit; pass it explicitly so the server never has to guess among system
    // interpreters (a system python without rdkit would turn every call into "RDKit is not available").
    ...((pythonPath ?? process.env.PURESCIENCE_CHEM_PYTHON)
      ? [
          {
            name: 'PURESCIENCE_CHEM_PYTHON',
            value: (pythonPath ?? process.env.PURESCIENCE_CHEM_PYTHON) as string
          }
        ]
      : [])
  ]
})

const runChemistryMcpServer = async (): Promise<void> => {
  const server = createChemistryMcpServer()
  await server.connect(new StdioServerTransport())
}

export {
  CHEMISTRY_MCP_SERVER_ARG,
  CHEMISTRY_MCP_SERVER_NAME,
  CHEMISTRY_DESCRIPTORS_TOOL_NAME,
  CHEMISTRY_SIMILARITY_TOOL_NAME,
  CHEMISTRY_SUBSTRUCTURE_TOOL_NAME,
  createChemistryMcpServer,
  createChemistryMcpServerConfig,
  descriptorsToolDefinition,
  runChemistryMcpServer,
  similarityToolDefinition,
  substructureToolDefinition
}
