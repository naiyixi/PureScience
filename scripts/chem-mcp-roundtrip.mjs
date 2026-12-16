// End-to-end proof for the chemistry MCP server: spawn it the way the app actually does — the Electron
// binary with ELECTRON_RUN_AS_NODE=1, the built main entry, and the `--purescience-chemistry-mcp` flag —
// then drive it over real stdio with a real MCP client.
//
// Why this and not just the unit test: the unit test connects in-process, so it cannot catch a broken entry
// path, a missing flag, a wrong interpreter env var, or an Electron binary that refuses to behave as node.
// Those are exactly the failure modes that would leave the tool "configured" and unusable.
//
//   node scripts/chem-mcp-roundtrip.mjs [--entry out/main/index.js] [--python <interpreter>]
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM script run by hand,
   not part of the TS source tree. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import electronPath from 'electron'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const hit = args.find((entry) => entry.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const entry = resolve(argOf('entry', 'out/main/index.js'))
const managedPython = join(
  homedir(),
  '.purescience',
  'runtime',
  'envs',
  'default-python',
  'bin',
  'python3'
)
const python = argOf('python', managedPython)

if (!existsSync(entry)) {
  console.error(`[chem-roundtrip] missing build entry: ${entry} (run \`npm run build:e2e\` first)`)
  process.exit(2)
}
if (!existsSync(python)) {
  console.error(`[chem-roundtrip] python not found: ${python}`)
  process.exit(2)
}

const transport = new StdioClientTransport({
  command: electronPath,
  args: [entry, '--purescience-chemistry-mcp'],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PURESCIENCE_CHEM_PYTHON: python },
  stderr: 'pipe'
})

const client = new Client({ name: 'chem-roundtrip', version: '1.0.0' })
await client.connect(transport)

const { tools } = await client.listTools()
console.log(
  `[chem-roundtrip] tools: ${tools
    .map((tool) => tool.name)
    .sort()
    .join(',')}`
)

const call = async (name, callArgs) => {
  const result = await client.callTool({ name, arguments: callArgs })
  const text = (result.content ?? []).find((entry) => entry.type === 'text')?.text ?? '{}'
  return JSON.parse(text)
}

const benzene = await call('chem_descriptors', { smiles: 'c1ccccc1' })
console.log(
  `[chem-roundtrip] benzene: formula=${benzene.formula} mw=${benzene.molecularWeight} tpsa=${benzene.tpsa}`
)

const acid = await call('chem_substructure', {
  smiles: 'CC(=O)Oc1ccccc1C(=O)O',
  smarts: 'C(=O)[OH]'
})
console.log(
  `[chem-roundtrip] aspirin acid matches: ${acid.matchCount} at ${JSON.stringify(acid.matches)}`
)

const similarity = await call('chem_similarity', {
  smilesA: 'CC(=O)Oc1ccccc1C(=O)O',
  smilesB: 'OC(=O)c1ccccc1O'
})
console.log(
  `[chem-roundtrip] aspirin-vs-salicylic ${similarity.fingerprint} (${similarity.bits} bits): ` +
    `tanimoto=${similarity.tanimoto} dice=${similarity.dice} cosine=${similarity.cosine}`
)

const maccs = await call('chem_similarity', {
  smilesA: 'CC(=O)Oc1ccccc1C(=O)O',
  smilesB: 'OC(=O)c1ccccc1O',
  fingerprint: 'maccs'
})
console.log(
  `[chem-roundtrip] aspirin-vs-salicylic ${maccs.fingerprint} (${maccs.bits} bits): ` +
    `tanimoto=${maccs.tanimoto} dice=${maccs.dice} cosine=${maccs.cosine}`
)

await client.close()

const metricsPresent = (payload) =>
  ['tanimoto', 'dice', 'cosine'].every((key) => typeof payload[key] === 'number') &&
  payload.dice >= payload.tanimoto &&
  payload.cosine >= payload.dice
const ok =
  benzene.formula === 'C6H6' &&
  acid.matchCount === 1 &&
  similarity.fingerprint === 'morgan' &&
  similarity.bits === 2048 &&
  metricsPresent(similarity) &&
  maccs.fingerprint === 'maccs' &&
  maccs.bits === 167 &&
  metricsPresent(maccs)
console.log(`[chem-roundtrip] ${ok ? 'PASS' : 'FAIL'}`)
process.exit(ok ? 0 : 1)
