import { describe, it, expect, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ensureFigureStyleRc, figureStyleViolations } from './figure-style-contract'

// Real-machine check for the capture-side figure contract (#80). Gated like the other kernel
// integration test:
//   RUN_KERNEL=1 PURESCIENCE_TEST_PY_ENV=/path/to/env/bin/python \
//     npx vitest run src/main/notebook/figure-style-contract.integration.test.ts
//
// It asserts three things against a live python_loop.py, not against constants:
//   · with the shipped rc the kernel reports AA-safe colours and a CJK face, and a Chinese-labelled
//     figure renders with zero `missing from font` warnings;
//   · WITHOUT the rc the same cell does warn — the defect is real here, and the warning is what tells
//     "text present but no glyph" apart from "no text at all";
//   · a mutated colour (#777777, 4.48:1) makes the checker red.
const pyBin = process.env.PURESCIENCE_TEST_PY_ENV
const gate = process.env.RUN_KERNEL && pyBin ? describe : describe.skip

const LOOP = join(__dirname, '../../../resources/notebook/python_loop.py')

type LoopResponse = {
  req_id: string
  stdout: string
  stderr: string
  error: string | null
  figures: { mime: string; path: string }[]
}

const startLoop = (
  python: string,
  env: NodeJS.ProcessEnv
): {
  child: ChildProcessWithoutNullStreams
  send: (code: string) => Promise<LoopResponse>
  processStderr: () => string
} => {
  const child = spawn(python, [LOOP], { env: { ...process.env, ...env } })
  // Figure capture runs outside the per-request stderr redirect, so matplotlib's missing-glyph
  // warnings land on the LOOP PROCESS's stderr, not in the response. Collect it here — checking the
  // response alone would report "clean" for a figure full of tofu boxes.
  let processStderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    processStderr += chunk.toString()
  })
  const rl = createInterface({ input: child.stdout })
  const waiters = new Map<string, (v: LoopResponse) => void>()
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as LoopResponse & { started?: boolean }
      if (msg.started === true && msg.stdout === undefined) return
      const waiter = waiters.get(msg.req_id)
      if (waiter) {
        waiters.delete(msg.req_id)
        waiter(msg)
      }
    } catch {
      /* non-JSON loop noise */
    }
  })
  const send = (code: string): Promise<LoopResponse> =>
    new Promise((resolve) => {
      const reqId = randomUUID()
      waiters.set(reqId, resolve)
      child.stdin.write(`${JSON.stringify({ req_id: reqId, code })}\n`)
    })
  return { child, send, processStderr: () => processStderr }
}

const RCPARAMS_DUMP = [
  'import json, matplotlib',
  'print(json.dumps({k: (list(matplotlib.rcParams[k]) if k == "font.sans-serif"',
  '  else ("%s" % matplotlib.rcParams[k])) for k in (',
  '  "text.color", "axes.labelcolor", "axes.titlecolor", "xtick.color", "ytick.color",',
  '  "figure.facecolor", "font.sans-serif", "font.size")}))'
].join('\n')

const CHINESE_FIGURE = [
  'import matplotlib.pyplot as plt',
  'fig, ax = plt.subplots(figsize=(2.4, 1.6), dpi=144)',
  'ax.plot([1, 2, 3], [3, 2, 4])',
  'ax.set_title("图表示例")',
  'ax.set_xlabel("时间（小时）")',
  'ax.set_ylabel("数值")'
].join('\n')

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

gate('figure style contract against the live kernel', () => {
  it('renders Chinese labels with zero missing-glyph warnings and AA-safe colours', async () => {
    const rcDir = tempDir('ps-figure-rc-')
    const figuresDir = tempDir('ps-figure-figs-')
    const rcPath = ensureFigureStyleRc(rcDir)
    const { child, send, processStderr } = startLoop(pyBin as string, {
      MPLBACKEND: 'Agg',
      MATPLOTLIBRC: rcPath,
      PURESCIENCE_KERNEL_FIGURES_DIR: figuresDir
    })
    try {
      const dump = await send(RCPARAMS_DUMP)
      expect(dump.error).toBeNull()
      const params = JSON.parse(dump.stdout.trim().split('\n').pop() as string) as Record<
        string,
        string
      >
      expect(figureStyleViolations(params)).toEqual([])

      const plot = await send(CHINESE_FIGURE)
      expect(plot.error).toBeNull()
      expect(plot.stderr).not.toMatch(/missing from font/)
      expect(processStderr()).not.toMatch(/missing from font/)
      expect(plot.figures.length).toBeGreaterThan(0)
      const png = plot.figures[0].path
      expect(existsSync(png)).toBe(true)
      expect(statSync(png).size).toBeGreaterThan(1000)
      expect(readFileSync(png).subarray(1, 4).toString('ascii')).toBe('PNG')
    } finally {
      child.kill()
    }
  }, 120_000)

  it('without the contract the same cell does emit missing-glyph warnings', async () => {
    const figuresDir = tempDir('ps-figure-figs-')
    const { child, send, processStderr } = startLoop(pyBin as string, {
      MPLBACKEND: 'Agg',
      PURESCIENCE_KERNEL_FIGURES_DIR: figuresDir
    })
    try {
      const plot = await send(CHINESE_FIGURE)
      expect(plot.error).toBeNull()
      // The control: this is the defect the contract removes. If this ever stops warning, the font
      // stack stopped being the cause and this test needs re-reading rather than deleting.
      expect(processStderr()).toMatch(/missing from font/)
    } finally {
      child.kill()
    }
  }, 120_000)

  it('a colour one step below AA turns the checker red on live values', async () => {
    const rcDir = tempDir('ps-figure-rc-')
    const figuresDir = tempDir('ps-figure-figs-')
    const { child, send } = startLoop(pyBin as string, {
      MPLBACKEND: 'Agg',
      MATPLOTLIBRC: ensureFigureStyleRc(rcDir),
      PURESCIENCE_KERNEL_FIGURES_DIR: figuresDir
    })
    try {
      const mutated = await send(
        `import matplotlib\nmatplotlib.rcParams['text.color'] = '#777777'\n${RCPARAMS_DUMP}`
      )
      expect(mutated.error).toBeNull()
      const params = JSON.parse(mutated.stdout.trim().split('\n').pop() as string) as Record<
        string,
        string
      >
      const violations = figureStyleViolations(params)
      expect(violations.map((v) => v.rule)).toContain('figure_text_contrast')
      expect(violations.some((v) => v.message.includes('4.48:1'))).toBe(true)
    } finally {
      child.kill()
    }
  }, 120_000)
})
