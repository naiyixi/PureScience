import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The three analysis samples (samples/) are the inputs a reproduction grade is claimed against, so the
// thing that must not drift silently is the DATA. A sample whose input file was swapped (or trimmed)
// still runs, still prints numbers, and would make every later comparison meaningless — that is exactly
// the failure mode a "sample" is supposed to rule out. So the digests are pinned here, and the scripts
// are held to the properties that make them re-runnable: no network, no clock, no RNG.
//
// Deliberately NOT asserted here: the analysis readings themselves. Those come from a real interpreter
// run in the sample's environment (see samples/README.md); a unit test that recomputed them would be
// asserting this machine's numpy version, not the sample.

const ROOT = join(__dirname, '..', '..', 'samples')

const SAMPLES = [
  {
    dir: 'descriptive-stats',
    data: 'data/iris-raw.csv',
    sha256: 'f13ffa8fdd56fd8e6c8d16d4081a3fbd3114bcd0aae4256c43205169cd9d1449'
  },
  {
    dir: 'differential-expression',
    data: 'data/breast_cancer.csv',
    sha256: 'fed3eb72d0575ef6192293f5093c6e801b1476b577d0386bf4455504522172ed'
  },
  {
    dir: 'survival-analysis',
    data: 'data/lung.csv',
    sha256: '16ebd02c38bbb5708186d600cff80ad84d0764974619436f83ba4a605e77eb44'
  }
] as const

const digest = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex')

describe('analysis samples', () => {
  for (const sample of SAMPLES) {
    describe(sample.dir, () => {
      it('ships the input its README names, byte for byte', () => {
        expect(digest(join(ROOT, sample.dir, sample.data))).toBe(sample.sha256)
      })

      it('stays runnable without a network, a clock or a random source', () => {
        const script = readFileSync(join(ROOT, sample.dir, 'analysis.py'), 'utf8')
        for (const forbidden of [
          'requests',
          'urllib',
          'http://',
          'https://',
          'datetime.now',
          'time.time',
          'random.'
        ]) {
          expect(script, `${sample.dir} must not depend on ${forbidden}`).not.toContain(forbidden)
        }
        // A seed is only meaningful next to randomness; if a sample ever needs one it should say so here.
        expect(script).not.toContain('np.random')
      })
    })
  }

  it('keeps the data files small enough to live in the repo', () => {
    for (const sample of SAMPLES) {
      const bytes = readFileSync(join(ROOT, sample.dir, sample.data)).byteLength
      expect(bytes, `${sample.dir} input size`).toBeLessThan(512 * 1024)
    }
  })
})
