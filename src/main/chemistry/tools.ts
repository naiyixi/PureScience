// Chemistry tools backed by RDKit running in the app's Python runtime.
//
// Why a Python child instead of a JS port: the descriptors people cite (formula, MW, logP, TPSA) must come
// from the same implementation the field uses, and RDKit is it. There is no TypeScript crate that computes
// Crippen logP with the same numbers, and a "close enough" reimplementation would be worse than no tool at
// all — the whole point of this server is that the agent reports computed values instead of recalled ones.
//
// Contract: one JSON request in, one JSON response out, per call. Failures come back as `{ error }` rather
// than a rejected promise so the MCP layer always has something to show the agent.

import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

import type {
  ChemDescriptors,
  ChemFingerprint,
  ChemSimilarityResult,
  ChemSubstructureResult,
  ChemToolError
} from '../../shared/chemistry'

const execFileAsync = promisify(execFile)

// The whole RDKit surface these tools need, as one script. Kept as a string (not a bundled .py file) so it
// ships inside the same bundle as the server and cannot go missing when the app is packaged.
const CHEM_SCRIPT = String.raw`
import json, sys
from rdkit import Chem, RDLogger
from rdkit.Chem import Crippen, DataStructs, Descriptors, MACCSkeys, rdMolDescriptors, rdFingerprintGenerator

RDLogger.DisableLog('rdApp.*')

def _mol(smiles):
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise ValueError('invalid SMILES: ' + repr(smiles))
    return mol

def descriptors(smiles):
    mol = _mol(smiles)
    return {
        'canonicalSmiles': Chem.MolToSmiles(mol),
        'formula': rdMolDescriptors.CalcMolFormula(mol),
        'molecularWeight': round(Descriptors.MolWt(mol), 3),
        'logP': round(Crippen.MolLogP(mol), 3),
        'tpsa': round(Descriptors.TPSA(mol), 3),
        'hBondDonors': rdMolDescriptors.CalcNumHBD(mol),
        'hBondAcceptors': rdMolDescriptors.CalcNumHBA(mol),
        'rotatableBonds': rdMolDescriptors.CalcNumRotatableBonds(mol),
    }

def substructure(smiles, smarts):
    mol = _mol(smiles)
    pattern = Chem.MolFromSmarts(smarts)
    if pattern is None:
        raise ValueError('invalid SMARTS: ' + repr(smarts))
    matches = mol.GetSubstructMatches(pattern, uniquify=True)
    return {'matchCount': len(matches), 'matches': [list(match) for match in matches[:20]]}

def similarity(smilesA, smilesB, fingerprint='morgan'):
    molA, molB = _mol(smilesA), _mol(smilesB)
    if fingerprint == 'morgan':
        generator = rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=2048)
        fpA, fpB = generator.GetFingerprint(molA), generator.GetFingerprint(molB)
    elif fingerprint == 'maccs':
        fpA, fpB = MACCSkeys.GenMACCSKeys(molA), MACCSkeys.GenMACCSKeys(molB)
    else:
        raise ValueError('unknown fingerprint: ' + repr(fingerprint))
    return {
        'fingerprint': fingerprint,
        'bits': fpA.GetNumBits(),
        'tanimoto': round(DataStructs.TanimotoSimilarity(fpA, fpB), 6),
        'dice': round(DataStructs.DiceSimilarity(fpA, fpB), 6),
        'cosine': round(DataStructs.CosineSimilarity(fpA, fpB), 6),
    }

request = json.loads(sys.stdin.read())
try:
    op = request.pop('op')
    handlers = {'descriptors': descriptors, 'substructure': substructure, 'similarity': similarity}
    if op not in handlers:
        raise ValueError('unknown op: ' + repr(op))
    print(json.dumps({'ok': True, 'result': handlers[op](**request)}))
except Exception as error:
    print(json.dumps({'ok': False, 'error': str(error)}))
`

export type ChemPythonCommand = {
  command: string
  baseArgs: string[]
}

// Interpreter candidates, most specific first. `PURESCIENCE_CHEM_PYTHON` wins so the app can point this at
// its own managed runtime (the environment that actually ships RDKit); the bare names are for a user who
// installed RDKit into their system Python.
export const chemPythonCandidates = (
  platform: NodeJS.Platform,
  explicit?: string
): ChemPythonCommand[] => {
  const candidates: ChemPythonCommand[] = []
  if (explicit) candidates.push({ command: explicit, baseArgs: [] })
  if (platform === 'win32') {
    candidates.push({ command: 'py', baseArgs: ['-3'] })
    candidates.push({ command: 'python', baseArgs: [] })
  } else {
    candidates.push({ command: 'python3', baseArgs: [] })
    candidates.push({ command: 'python', baseArgs: [] })
  }
  return candidates
}

const probeHasRdkit = async ({ command, baseArgs }: ChemPythonCommand): Promise<boolean> => {
  try {
    await execFileAsync(command, [...baseArgs, '-c', 'import rdkit'], { timeout: 20_000 })
    return true
  } catch {
    return false
  }
}

// One resolved interpreter per explicit path (the stdio child uses the env var, the in-process HTTP host
// passes the managed runtime's path per registration): probing spawns a Python interpreter, and a server
// answers many calls.
const interpreterCache = new Map<string, ChemPythonCommand>()

export const resolveChemPython = async (
  platform: NodeJS.Platform = process.platform,
  explicit: string | undefined = process.env.PURESCIENCE_CHEM_PYTHON
): Promise<ChemPythonCommand | null> => {
  const cacheKey = explicit ?? ''
  const cached = interpreterCache.get(cacheKey)
  if (cached) return cached
  for (const candidate of chemPythonCandidates(platform, explicit)) {
    if (await probeHasRdkit(candidate)) {
      interpreterCache.set(cacheKey, candidate)
      return candidate
    }
  }
  return null
}

export const resetChemPythonCache = (): void => {
  interpreterCache.clear()
}

type ChemRequest =
  | { op: 'descriptors'; smiles: string }
  | { op: 'substructure'; smiles: string; smarts: string }
  | { op: 'similarity'; smilesA: string; smilesB: string; fingerprint?: ChemFingerprint }

type ChemResponse = { ok: true; result: unknown } | { ok: false; error: string }

// `execFile` has no stdin option, so the request is piped by hand: spawn, write, close, then read both
// streams. Killing on timeout matters — an RDKit call on a pathological structure should not hold the
// MCP tool open forever.
const runRequest = async (request: ChemRequest, pythonPath?: string): Promise<ChemResponse> => {
  const interpreter = await resolveChemPython(
    process.platform,
    pythonPath ?? process.env.PURESCIENCE_CHEM_PYTHON
  )
  if (!interpreter) {
    return {
      ok: false,
      error:
        'RDKit is not available: no Python interpreter with the rdkit module was found. Set PURESCIENCE_CHEM_PYTHON to an interpreter that has rdkit installed.'
    }
  }

  return new Promise<ChemResponse>((resolve) => {
    const child = spawn(interpreter.command, [...interpreter.baseArgs, '-c', CHEM_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error: Error) => {
      clearTimeout(timer)
      resolve({ ok: false, error: `chemistry compute failed: ${error.message}` })
    })
    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      const line = stdout.trim().split('\n').at(-1) ?? ''
      if (!line) {
        resolve({
          ok: false,
          error: `chemistry compute produced no output (exit ${code}): ${stderr.trim().slice(0, 400)}`
        })
        return
      }
      try {
        resolve(JSON.parse(line) as ChemResponse)
      } catch {
        resolve({ ok: false, error: `chemistry compute returned non-JSON: ${line.slice(0, 400)}` })
      }
    })

    child.stdin.on('error', () => {
      // EPIPE when the interpreter dies before reading: the close handler already reports the failure.
    })
    child.stdin.end(JSON.stringify(request))
  })
}

export const computeDescriptors = async (
  smiles: string,
  pythonPath?: string
): Promise<ChemDescriptors | ChemToolError> => {
  const response = await runRequest({ op: 'descriptors', smiles }, pythonPath)
  return response.ok ? (response.result as ChemDescriptors) : { error: response.error }
}

export const computeSubstructure = async (
  smiles: string,
  smarts: string,
  pythonPath?: string
): Promise<ChemSubstructureResult | ChemToolError> => {
  const response = await runRequest({ op: 'substructure', smiles, smarts }, pythonPath)
  return response.ok ? (response.result as ChemSubstructureResult) : { error: response.error }
}

export const computeSimilarity = async (
  smilesA: string,
  smilesB: string,
  pythonPath?: string,
  fingerprint?: ChemFingerprint
): Promise<ChemSimilarityResult | ChemToolError> => {
  const response = await runRequest(
    {
      op: 'similarity',
      smilesA,
      smilesB,
      ...(fingerprint === undefined ? {} : { fingerprint })
    },
    pythonPath
  )
  return response.ok ? (response.result as ChemSimilarityResult) : { error: response.error }
}
