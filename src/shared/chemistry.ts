// Names and descriptions for the chemistry MCP server. Kept in shared/ so the tool copy the agent sees
// and the server that implements it cannot drift apart.

export const CHEMISTRY_MCP_SERVER_NAME = 'purescience_chemistry'

export const CHEMISTRY_DESCRIPTORS_TOOL_NAME = 'chem_descriptors'
export const CHEMISTRY_SUBSTRUCTURE_TOOL_NAME = 'chem_substructure'
export const CHEMISTRY_SIMILARITY_TOOL_NAME = 'chem_similarity'

export const CHEMISTRY_DESCRIPTORS_TOOL_DESCRIPTION = `Compute standard molecular descriptors from a SMILES string with RDKit: canonical SMILES, molecular formula, molecular weight (g/mol), Crippen logP, TPSA (Å²), hydrogen-bond donors/acceptors, and rotatable bonds. Use it when a chemistry question needs the numbers rather than an estimate — reported values are computed, not recalled, so cite them as computed from the structure you passed.`

export const CHEMISTRY_SUBSTRUCTURE_TOOL_DESCRIPTION = `Test whether a SMILES structure contains a SMARTS pattern (substructure search) and return the match count plus matched atom indices. Use it to answer "does this molecule have a carboxylic acid / a sulfonamide / a nitro group" from the structure instead of guessing from the name.`

export const CHEMISTRY_SIMILARITY_TOOL_DESCRIPTION = `Compare two SMILES strings by fingerprint similarity. Fingerprints are Morgan (radius 2, 2048 bits) by default; pass fingerprint "maccs" for the 166 MACCS keys (RDKit's 167-bit vector). Three metrics are reported for the same fingerprint pair — Tanimoto, Dice (Sørensen–Dice) and cosine — each from 0 (no shared bits) to 1 (identical fingerprint), and the fingerprint name and bit-vector length come back so a reported number can be reproduced. They rank analogues the same way but are not interchangeable numbers (Dice is always ≥ Tanimoto for binary fingerprints), so say which one you report. Use it for analogue ranking; do not present any of them as a biological activity prediction.`

export const CHEMISTRY_FINGERPRINT_NAMES = ['morgan', 'maccs'] as const
export type ChemFingerprint = (typeof CHEMISTRY_FINGERPRINT_NAMES)[number]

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
  fingerprint: ChemFingerprint
  bits: number
  tanimoto: number
  dice: number
  cosine: number
}

export type ChemToolError = {
  error: string
}
