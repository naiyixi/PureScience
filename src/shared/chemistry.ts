// Names and descriptions for the chemistry MCP server. Kept in shared/ so the tool copy the agent sees
// and the server that implements it cannot drift apart.

export const CHEMISTRY_MCP_SERVER_NAME = 'purescience_chemistry'

export const CHEMISTRY_DESCRIPTORS_TOOL_NAME = 'chem_descriptors'
export const CHEMISTRY_SUBSTRUCTURE_TOOL_NAME = 'chem_substructure'
export const CHEMISTRY_SIMILARITY_TOOL_NAME = 'chem_similarity'

export const CHEMISTRY_DESCRIPTORS_TOOL_DESCRIPTION = `Compute standard molecular descriptors from a SMILES string with RDKit: canonical SMILES, molecular formula, molecular weight (g/mol), Crippen logP, TPSA (Å²), hydrogen-bond donors/acceptors, and rotatable bonds. Use it when a chemistry question needs the numbers rather than an estimate — reported values are computed, not recalled, so cite them as computed from the structure you passed.`

export const CHEMISTRY_SUBSTRUCTURE_TOOL_DESCRIPTION = `Test whether a SMILES structure contains a SMARTS pattern (substructure search) and return the match count plus matched atom indices. Use it to answer "does this molecule have a carboxylic acid / a sulfonamide / a nitro group" from the structure instead of guessing from the name.`

export const CHEMISTRY_SIMILARITY_TOOL_DESCRIPTION = `Compute the Tanimoto similarity (Morgan fingerprint, radius 2, 2048 bits) between two SMILES strings. Returns a number from 0 (no shared substructure features) to 1 (identical fingerprint). Use it for analogue ranking; do not present it as a biological activity prediction.`

export type ChemDescriptors = {
  canonicalSmiles: string
  formula: string
  molecularWeight: number
  logP: number
  tpsa: number
  hBondDonors: number
  hBondAcceptors: number
  rotatableBonds: number
}

export type ChemSubstructureResult = {
  matchCount: number
  matches: number[][]
}

export type ChemSimilarityResult = {
  tanimoto: number
}

export type ChemToolError = {
  error: string
}
