import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import * as tar from 'tar'

import {
  createSupportBundle,
  listSupportBundleEntries,
  type SupportBundleInput
} from './support-bundle'
import { createStallRecordRing } from './stall-record-ring'
import { createSlowOperationRing } from './slow-operation-ring'
import { summarizeHostTimeline } from './host-stall-sampler'
import { createStartupStepsHolder } from './startup-steps-snapshot'
import { createComposeStepRecorder } from './compose-steps'
import { readShippedModelWeightManifest } from '../engines/model-weight-manifest-file'
import { createIpcChannelLatency } from './ipc-channel-latency'
import { createKernelCpuRing, createKernelMemoryRing } from '../notebook/kernel-idle-spin'

const roots: string[] = []

const createRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'support-bundle-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const HOME_DIR = '/Users/example-user'

const baseInput = async (root: string): Promise<SupportBundleInput> => {
  await mkdir(join(root, 'logs'), { recursive: true })
  await mkdir(join(root, 'out'), { recursive: true })
  return {
    logDir: join(root, 'logs'),
    outPath: join(root, 'out', 'purescience-support.tar.gz'),
    versions: { app: '1.75.0', electron: '43.7.5', chrome: '140.0.0.0', node: '22.22.3' },
    platform: 'darwin',
    arch: 'arm64',
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
    packaged: true,
    storageLocation: 'custom',
    localParsingModels: {
      source: 'packaged',
      present: true,
      state: 'usable',
      entryCount: 1,
      problems: []
    },
    stalls: createStallRecordRing().summary(),
    // Built by the producer rather than written by hand: a fixture that invents its own shape stops testing
    // the section the moment the summarizer changes.
    hostTimeline: summarizeHostTimeline({
      snapshot: { samples: [], paging: [] },
      intervalMs: 250,
      platform: 'darwin',
      nowMs: 0
    }),
    // Same rule for the startup window: the holder's own absent state is what a bundle exported before
    // composition closed carries, so that is the default fixture.
    startupSteps: createStartupStepsHolder().summary(),
    // Same rule again: the empty ring's own named state is what a bundle exported from a fast process carries.
    slowOperations: createSlowOperationRing().summary(),
    // And for the every-call window: its factory's own empty state, not a hand-written shape.
    ipcChannelLatency: createIpcChannelLatency().summary(),
    // The Web face's window is a second instance of the same factory, so its empty default comes from there
    // too — the fixture never invents the shape it is supposed to be testing.
    webRpcChannelLatency: createIpcChannelLatency().summary(),
    // The kernel cpu ring's own empty state: `monitor-not-started`, which is what a bundle exported before any
    // kernel spawned carries. Written by the factory, not by hand.
    notebookKernelCpu: createKernelCpuRing().summary(),
    // The memory ledger's own empty state, written by its factory for the same reason: a bundle exported
    // before any kernel spawned says `monitor-not-started`, which is a different answer from "holding nothing".
    notebookKernelMemory: createKernelMemoryRing().summary(),
    homeDir: HOME_DIR,
    userName: 'example-user',
    now: () => new Date('2026-09-28T00:00:00.000Z')
  }
}

const extractTo = async (bundlePath: string, target: string): Promise<void> => {
  await mkdir(target, { recursive: true })
  await tar.extract({ file: bundlePath, cwd: target })
}

const readFrom = async (target: string, relative: string): Promise<string> =>
  readFile(join(target, relative), 'utf8')

describe('support bundle', () => {
  it('writes the manifest, environment, runtime summary, readme and logs', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    await writeFile(join(root, 'logs', 'purescience.log'), 'boot ok\n', 'utf8')

    const result = await createSupportBundle(input)

    expect(result.entries).toEqual(
      expect.arrayContaining([
        'manifest.json',
        'environment.json',
        'runtime.json',
        'parsing-models.json',
        'README.txt'
      ])
    )
    expect(result.entries).toContain('logs/purescience.log')
    expect(result.bytes).toBeGreaterThan(0)

    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const manifest = JSON.parse(await readFrom(target, 'manifest.json'))
    expect(manifest).toMatchObject({
      generatedAt: '2026-09-28T00:00:00.000Z',
      application: '1.75.0',
      electron: '43.7.5',
      node: '22.22.3',
      platform: 'darwin',
      arch: 'arm64',
      timezone: 'Asia/Shanghai'
    })
  })

  it('carries the storage location class but never a path', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)
    const target = join(root, 'extracted')
    await extractTo(result.path, target)

    const runtime = await readFrom(target, 'runtime.json')
    expect(JSON.parse(runtime)).toMatchObject({ storageLocation: 'custom' })
    expect(runtime).not.toContain(HOME_DIR)
    expect(runtime).not.toContain('/')
  })

  it('carries the local-parsing-model reading, and never the path it was read from', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    // A real manifest on a real filesystem, read through the production entry point rather than a hand-built
    // literal: what the bundle carries is only as honest as the reader that produced it.
    const manifestDir = join(root, 'resources', 'model-weights')
    await mkdir(manifestDir, { recursive: true })
    await writeFile(
      join(manifestDir, 'manifest.json'),
      JSON.stringify({
        schema: 1,
        revision: '2026-10-16.1',
        entries: [
          {
            id: 'structure-recognition-primary',
            revision: 'zenodo-10.5281/zenodo.8300489',
            publisher: 'example publisher',
            url: 'https://example.invalid/weights/models.zip',
            sha256: 'a'.repeat(64),
            bytes: 298662033,
            license: 'CC-BY-4.0',
            kind: 'structure-recognition'
          }
        ]
      }),
      'utf8'
    )
    const reading = readShippedModelWeightManifest({ fromDir: join(root, 'out', 'main') })
    input.localParsingModels = reading.report

    const result = await createSupportBundle(input)
    const target = join(root, 'extracted')
    await extractTo(result.path, target)

    expect(JSON.parse(await readFrom(target, 'parsing-models.json'))).toEqual({
      source: 'dev',
      present: true,
      state: 'usable',
      entryCount: 1,
      problems: []
    })
    // The reader knows the path; the bundle must not. The temp root here is the stand-in for a home
    // directory, and it is exactly what this module exists to keep out of a file that leaves the device.
    for (const entry of result.entries) {
      const contents = await readFrom(target, entry)
      expect(contents).not.toContain(root)
    }
  })

  it('reports an invalid shipped manifest as invalid, by field, instead of as an empty listing', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const manifestDir = join(root, 'resources', 'model-weights')
    await mkdir(manifestDir, { recursive: true })
    await writeFile(
      join(manifestDir, 'manifest.json'),
      JSON.stringify({
        schema: 1,
        revision: '2026-10-16.1',
        // No digest: exactly the publisher error the shape rules exist to catch, and one the reader must not
        // present as "this build ships no models".
        entries: [
          { id: 'x', revision: 'r1', publisher: 'p', url: 'https://example.invalid/x', bytes: 1 }
        ]
      }),
      'utf8'
    )
    input.localParsingModels = readShippedModelWeightManifest({
      fromDir: join(root, 'out', 'main')
    }).report

    const result = await createSupportBundle(input)
    const target = join(root, 'extracted')
    await extractTo(result.path, target)

    const report = JSON.parse(await readFrom(target, 'parsing-models.json')) as {
      state: string
      reason?: string
      entryCount?: number
      problems: { field: string }[]
    }
    expect(report.state).toBe('invalid')
    expect(report.reason).toBe('failed-validation')
    expect(report.problems.map((problem) => problem.field)).toContain('sha256')
    // No count at all: the entries did not validate, so there is nothing to count.
    expect(report.entryCount).toBeUndefined()
  })

  it('scrubs the home directory, the user name and secret-shaped values out of copied logs', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    await writeFile(
      join(root, 'logs', 'purescience.log'),
      [
        `opened ${HOME_DIR}/work/project`,
        'stack at example-user/Library/Application Support',
        'provider api_key = "abcdef123456"',
        'Authorization: Bearer ghu_1234567890abcdef'
      ].join('\n'),
      'utf8'
    )

    const result = await createSupportBundle(input)
    expect(result.redactions).toBeGreaterThanOrEqual(3)

    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const log = await readFrom(target, 'logs/purescience.log')
    expect(log).not.toContain(HOME_DIR)
    expect(log).not.toContain('example-user')
    expect(log).not.toContain('abcdef123456')
    expect(log).not.toContain('ghu_1234567890abcdef')
    expect(log).toContain('<path>')
    expect(log).toContain('[REDACTED]')
  })

  it('refuses to produce a bundle when a leak survives scrubbing', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    await writeFile(join(root, 'logs', 'purescience.log'), `secret at ${HOME_DIR}\n`, 'utf8')

    // The scrubbing pass is disabled on purpose: the read-back check must still catch what would ship.
    await expect(createSupportBundle({ ...input, scrub: false })).rejects.toThrow(
      /Support bundle aborted/
    )
    await expect(stat(input.outPath)).rejects.toThrow()
  })

  it('defaults the scrub root to the account home when the app has no $HOME', async () => {
    // The Windows shape: a packaged app launched from the desktop usually has no HOME at all
    // (USERPROFILE is the native source, which os.homedir() reads). The old default read $HOME, so an
    // export there was assembled with no needles: the log went in unscrubbed and the read-back check
    // had nothing that could fail on it.
    const root = await createRoot()
    const input = await baseInput(root)
    const accountHome = homedir()
    await writeFile(
      join(root, 'logs', 'purescience.log'),
      `opened ${accountHome}/work/project\n`,
      'utf8'
    )

    const savedHome = process.env.HOME
    delete process.env.HOME
    try {
      const result = await createSupportBundle({
        ...input,
        homeDir: undefined,
        userName: undefined
      })
      expect(result.redactions).toBeGreaterThanOrEqual(1)

      const target = join(root, 'extracted')
      await extractTo(result.path, target)
      const log = await readFrom(target, 'logs/purescience.log')
      expect(log).not.toContain(accountHome)
    } finally {
      if (savedHome === undefined) delete process.env.HOME
      else process.env.HOME = savedHome
    }
  })

  it('refuses to write a bundle whose read-back check would have nothing to look for', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    await writeFile(join(root, 'logs', 'purescience.log'), 'boot ok\n', 'utf8')

    // Neither identity could be named: scrubbing could not remove a home path and the read-back check
    // would pass without looking. That ships a leak quietly, so the export fails by name instead.
    await expect(createSupportBundle({ ...input, homeDir: '', userName: '' })).rejects.toThrow(
      /nothing to look for/
    )
    await expect(stat(input.outPath)).rejects.toThrow()
  })

  it('scrubs a Windows home in the JSON-escaped and forward-slash spellings a log actually carries', async () => {
    // Windows logs are JSON lines: a path inside a record is written `C:\\Users\\name`, and some call sites
    // build `C:/Users/name`. The needles used to be the raw string only, so on the platform the default was
    // fixed for the path stayed in the log and the read-back check, looking for the same literal, called it clean.
    const root = await createRoot()
    const input = await baseInput(root)
    const windowsHome = 'C:\\Users\\totota'
    await writeFile(
      join(root, 'logs', 'purescience.log'),
      `${JSON.stringify({ path: `${windowsHome}\\work\\project`, forward: 'C:/Users/totota/work' })}\n`,
      'utf8'
    )

    const result = await createSupportBundle({ ...input, homeDir: windowsHome, userName: 'totota' })

    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const log = await readFrom(target, 'logs/purescience.log')
    expect(result.redactions).toBeGreaterThanOrEqual(1)
    expect(log).not.toContain('Users')
  })

  it('copies the newest logs first and stops at the byte cap', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const rotated = join(root, 'logs', 'purescience.1.log')
    const active = join(root, 'logs', 'purescience.log')
    await writeFile(rotated, 'old'.repeat(200), 'utf8')
    await writeFile(active, 'new'.repeat(200), 'utf8')
    // Ordering is by modification time, so the times are set explicitly: relying on two writes landing in a
    // different clock tick holds on one platform and not on another (Windows reports them equal, and this
    // test then failed there).
    const earlier = new Date('2026-09-27T00:00:00.000Z')
    const later = new Date('2026-09-28T00:00:00.000Z')
    await utimes(rotated, earlier, earlier)
    await utimes(active, later, later)

    // One log fits the cap, not two.
    const result = await createSupportBundle({ ...input, maxLogBytes: 700 })

    expect(result.entries).toContain('logs/purescience.log')
    expect(result.entries).not.toContain('logs/purescience.1.log')
  })

  it('prefers the active log when the filesystem cannot separate two writes', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const rotated = join(root, 'logs', 'purescience.1.log')
    const active = join(root, 'logs', 'purescience.log')
    await writeFile(rotated, 'old'.repeat(200), 'utf8')
    await writeFile(active, 'new'.repeat(200), 'utf8')
    // Identical times: without a tie-breaker the order is arbitrary, and here that would decide which log
    // survives the cap.
    const same = new Date('2026-09-28T00:00:00.000Z')
    await utimes(rotated, same, same)
    await utimes(active, same, same)

    const result = await createSupportBundle({ ...input, maxLogBytes: 700 })

    expect(result.entries).toContain('logs/purescience.log')
    expect(result.entries).not.toContain('logs/purescience.1.log')
  })

  it('lists the entries of a written bundle without extracting it', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)
    await expect(listSupportBundleEntries(result.path)).resolves.toEqual(
      expect.arrayContaining(['manifest.json', 'README.txt'])
    )
  })
})

describe('support bundle: trajectory section', () => {
  const trajectorySession = {
    id: 'session-1',
    status: 'completed',
    messages: [{ id: 'm1', role: 'user', content: '看看这份数据', artifactIds: ['v1'] }],
    providers: [{ id: 'p1', apiKey: 'sk-live-SHOULDNOTSHIP', keyRef: 'enc:v1:SHOULDNOTSHIP' }]
  }

  it('carries the redacted trajectory and leaves no credential in the archive', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const result = await createSupportBundle({
      ...input,
      trajectory: {
        productVersion: '2.19.0',
        sessionId: 'session-1',
        session: trajectorySession,
        artifacts: [{ artifactVersionId: 'v1' }]
      }
    })

    expect(result.entries).toContain('trajectory/session.json')
    expect(result.entries).toContain('trajectory/manifest.json')
    expect(result.entries).toContain('trajectory/checksums.sha256')

    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const session = await readFrom(target, 'trajectory/session.json')
    expect(session).toContain('REDACTED')
    expect(session).not.toContain('SHOULDNOTSHIP')
    // The archive-level leak check reads what actually shipped, so a bundle that kept a secret would not exist.
    const manifest = await readFrom(target, 'trajectory/manifest.json')
    expect(manifest).toContain('"toolCalls": "absent:not-collected"')
  })

  it('refuses to hand over a bundle whose trajectory still carries a secret', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    await expect(
      createSupportBundle({
        ...input,
        // The scrubber is bypassed on purpose: the read-back gate is what must refuse, not the scrubber.
        scrub: false,
        trajectory: {
          productVersion: '2.19.0',
          sessionId: 'session-1',
          session: trajectorySession,
          scrub: false
        }
      })
      // Separator-agnostic on purpose: the archive path is built with `join`, so a Windows runner reports
      // `trajectory\session.json` where POSIX reports `trajectory/session.json`. Pinning one separator is a
      // cross-platform red that has nothing to do with the behaviour under test.
    ).rejects.toThrow(/trajectory.*still contains a secret/u)

    // Nothing left behind: a refused bundle must not leave a half-written archive.
    await expect(stat(input.outPath)).rejects.toThrow()
  })

  it('carries the watchdog records, with the counters that say how much of the history is missing', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const ring = createStallRecordRing({
      capacity: 2,
      now: () => new Date('2026-10-25T08:00:00.000Z')
    })
    const record = {
      windowMs: 4_200,
      lateMs: 3_700,
      cpuMs: 3_900,
      cpuShare: 0.93,
      attribution: 'cpu-bound-in-process' as const,
      // The cause travels with the record into the bundle: a fixture without it would type-check as a record
      // that a reader could still read, which is the shape this field exists to rule out.
      cause: {
        kind: 'cpu-in-process' as const,
        basis: 'cpu-bound in this process, gc 0 ms in 0 pause(s), fs canary 1 ms with 0 in flight',
        gc: { status: 'measured' as const, pauseMs: 0, pauses: 0 },
        fs: { status: 'measured' as const, canaryMs: 1, inFlight: 0 }
      },
      stack: {
        status: 'profiled' as const,
        mainThreadMs: 3_800,
        unobservedMs: 0,
        samples: 76,
        reportedSamples: 76,
        filteredSamples: 0,
        frames: [{ frame: 'save (src/main/store/save.ts:42)', samples: 76 }],
        filtered: []
      },
      host: {
        status: 'sampled' as const,
        intervalMs: 250,
        stallMs: 4_200,
        samples: 16,
        expectedSamples: 17,
        continuity: 'kept-sampling' as const,
        freeMemMbMin: 84,
        pageouts: 0
      },
      freeMemMb: 96,
      loadAvg1m: 3.25
    }
    ring.record(record)
    ring.record({ ...record, windowMs: 6_000 })
    ring.record({ ...record, windowMs: 8_000 })
    await writeFile(join(root, 'logs', 'purescience.log'), 'boot ok\n', 'utf8')

    const result = await createSupportBundle({ ...input, stalls: ring.summary() })

    expect(result.entries).toContain('diagnostics/event-loop-stalls.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/event-loop-stalls.json')) as {
      capacity: number
      observed: number
      dropped: number
      status: string
      records: { windowMs: number; at: string; stack: { frames: { frame: string }[] } }[]
    }
    // Three stalls were seen, two are kept: the bundle must say both, or "we saw 16" becomes "we saw the
    // last 16".
    expect(summary.observed).toBe(3)
    expect(summary.dropped).toBe(1)
    expect(summary.capacity).toBe(2)
    expect(summary.status).toBe('records')
    expect(summary.records.map((entry) => entry.windowMs)).toEqual([6_000, 8_000])
    // The stack and the observation clock both survive the trip: the frame is what names the blocking code,
    // and `at` is what lets a maintainer line the record up with the logs.
    expect(summary.records[1].stack.frames[0].frame).toBe('save (src/main/store/save.ts:42)')
    expect(summary.records[0].at).toBe('2026-10-25T08:00:00.000Z')
    // The logs still ship next to it: the section is the machine-readable tail, not a replacement.
    expect(result.entries).toContain('logs/purescience.log')
  })

  it('writes the stall section even when nothing stalled, and names that state', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)

    // Present-and-empty rather than absent: a missing file would be indistinguishable from an export that
    // silently stopped carrying the section.
    expect(result.entries).toContain('diagnostics/event-loop-stalls.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/event-loop-stalls.json')) as {
      status: string
      observed: number
      records: unknown[]
    }
    expect(summary.status).toBe('no-stalls-observed')
    expect(summary.observed).toBe(0)
    expect(summary.records).toEqual([])
  })

  // The half the stall records cannot answer: no window, no threshold, just the machine over the last few
  // minutes. This is the section a "it was slow for an hour" report needs.
  it('carries the machine timeline itself, with the window and the counters it was read from', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const vmStat = (pageouts: number): string => `Pageouts:   ${pageouts}.\nSwapouts:   7.\n`

    const result = await createSupportBundle({
      ...input,
      hostTimeline: summarizeHostTimeline({
        snapshot: {
          samples: [
            { at: 1_000, cpuMs: 12, freeMemMb: 90, loadAvg1m: 3.5, rssMb: 210 },
            { at: 1_250, cpuMs: 40, freeMemMb: 61, loadAvg1m: 7.25, rssMb: 214 },
            { at: 1_500, cpuMs: 9, freeMemMb: 74, loadAvg1m: 5, rssMb: 216 }
          ],
          paging: [
            { at: 1_000, text: vmStat(900) },
            { at: 1_400, text: vmStat(940) }
          ],
          sampleCapacity: 1_200,
          pagingCapacity: 120,
          samplesDropped: 8_640,
          pagingDropped: 610
        },
        intervalMs: 250,
        platform: 'darwin',
        nowMs: Date.parse('2026-10-26T10:00:00.000Z')
      })
    })

    expect(result.entries).toContain('diagnostics/host-timeline.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const timeline = JSON.parse(await readFrom(target, 'diagnostics/host-timeline.json')) as {
      status: string
      capturedAt: string
      sampleCount: number
      samplesDropped: number
      sampleCapacity: number
      spanMs: number
      oldestAt: string
      newestAt: string
      samples: { at: string; cpuMs: number; freeMemMb: number }[]
      paging: {
        status: string
        dropped: number
        readings: { pageouts: number; swapouts: number }[]
      }
    }

    expect(timeline.status).toBe('timeline')
    expect(timeline.sampleCount).toBe(3)
    expect(timeline.spanMs).toBe(500)
    expect(timeline.oldestAt).toBe(new Date(1_000).toISOString())
    expect(timeline.newestAt).toBe(new Date(1_500).toISOString())
    // The two numbers that keep "the sampler has been up for days" from reading as "this is all it saw".
    expect(timeline.sampleCapacity).toBe(1_200)
    expect(timeline.samplesDropped).toBe(8_640)
    // Per-sample values survive the archive: free memory between readings is the whole point of a timeline.
    expect(timeline.samples.map((entry) => entry.freeMemMb)).toEqual([90, 61, 74])
    expect(timeline.paging.readings.map((entry) => entry.pageouts)).toEqual([900, 940])
    expect(timeline.paging.readings[0].swapouts).toBe(7)
  })

  // The question behind "the machine got slow and the fan never stopped": was a kernel still burning a core
  // after its cell returned? The log line that says so rotates; this section is the part that travels.
  it('carries the idle-kernel cpu windows, both the quiet and the spinning ones', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const ring = createKernelCpuRing({ now: () => new Date('2026-11-07T02:00:00.000Z') })
    ring.noteMonitorStarted()
    ring.record({
      key: 'python:default',
      kind: 'python',
      env: 'default',
      pid: 79142,
      cpuPercent: 3,
      windowMs: 15_000,
      thresholdPercent: 50
    })
    ring.record({
      key: 'python:default',
      kind: 'python',
      env: 'default',
      pid: 79142,
      cpuPercent: 97.6,
      windowMs: 15_000,
      thresholdPercent: 50
    })

    const result = await createSupportBundle({ ...input, notebookKernelCpu: ring.summary() })

    expect(result.entries).toContain('diagnostics/notebook-kernel-cpu.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const section = JSON.parse(await readFrom(target, 'diagnostics/notebook-kernel-cpu.json')) as {
      status: string
      monitor: string
      observed: number
      dropped: number
      latest: { pid: number; cpuPercent: number; spinning: boolean }[]
      records: { cpuPercent: number; spinning: boolean; windowMs: number }[]
    }
    expect(section.status).toBe('samples')
    expect(section.monitor).toBe('running')
    expect(section.observed).toBe(2)
    expect(section.dropped).toBe(0)
    // The quiet window is the comparison the spinning one needs; dropping it would leave 97.6% unexplained.
    expect(section.records.map((record) => record.cpuPercent)).toEqual([3, 97.6])
    expect(section.records.map((record) => record.spinning)).toEqual([false, true])
    expect(section.records[0].windowMs).toBe(15_000)
    expect(section.latest).toHaveLength(1)
    expect(section.latest[0]).toMatchObject({ pid: 79142, cpuPercent: 97.6, spinning: true })
  })

  it('carries what the idle kernels are holding, with the round counts that make the total readable', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    const ring = createKernelMemoryRing()
    ring.noteMonitorStarted()
    ring.recordRound({
      at: '2026-11-17T13:00:00.000Z',
      entries: [
        {
          key: 'python:default',
          kind: 'python',
          env: 'default',
          pid: 4201,
          reading: { status: 'observed', residentBytes: 430_000_000 }
        },
        {
          key: 'r:default',
          kind: 'r',
          env: 'default',
          pid: 4202,
          reading: { status: 'observed', residentBytes: 120_000_000 }
        },
        {
          key: 'repl:',
          kind: 'repl',
          env: '',
          pid: 4203,
          reading: { status: 'unmeasured', reason: 'probe-failed' }
        }
      ]
    })

    const result = await createSupportBundle({ ...input, notebookKernelMemory: ring.summary() })

    expect(result.entries).toContain('diagnostics/notebook-kernel-memory.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const section = JSON.parse(
      await readFrom(target, 'diagnostics/notebook-kernel-memory.json')
    ) as {
      status: string
      last: { kernels: number; measured: number; unmeasured: number; totalResidentBytes?: number }
      latest: { key: string; residentBytes: number }[]
      unmeasuredReasons: string[]
    }
    expect(section.status).toBe('samples')
    expect(section.latest.map((sample) => sample.key).sort()).toEqual([
      'python:default',
      'r:default'
    ])
    expect(section.latest.map((sample) => sample.residentBytes).sort((a, b) => a - b)).toEqual([
      120_000_000, 430_000_000
    ])
    // The total belongs to one round, and that round says two of its three kernels were measured: a reader
    // can see that 550 MB is not "what all three hold".
    expect(section.last).toMatchObject({
      kernels: 3,
      measured: 2,
      unmeasured: 1,
      totalResidentBytes: 550_000_000
    })
    expect(section.unmeasuredReasons).toEqual(['probe-failed'])
    // The README has to describe the section it ships, or a reader of the archive cannot know what the
    // absence of a total means.
    expect(await readFrom(target, 'README.txt')).toContain(
      'diagnostics/notebook-kernel-memory.json'
    )
  })

  it('names the state where no kernel cpu was ever looked at, instead of shipping an empty list', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)

    expect(result.entries).toContain('diagnostics/notebook-kernel-cpu.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const section = JSON.parse(await readFrom(target, 'diagnostics/notebook-kernel-cpu.json')) as {
      status: string
      monitor: string
      records: unknown[]
      latest: unknown[]
      unsampledReasons: string[]
    }
    // A bundle exported before any kernel spawned: nobody was watching, which is not the same answer as
    // "the kernels were quiet".
    expect(section.status).toBe('monitor-not-started')
    expect(section.monitor).toBe('never-started')
    expect(section.records).toEqual([])
    expect(section.latest).toEqual([])
    expect(section.unsampledReasons).toEqual([])
  })

  it('writes the timeline section when nothing was sampled, and names that state', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)

    // Present with a named empty state: an absent file and a section dropped by a bug would look identical,
    // and so would an empty list that meant "the machine was calm".
    expect(result.entries).toContain('diagnostics/host-timeline.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const timeline = JSON.parse(await readFrom(target, 'diagnostics/host-timeline.json')) as {
      status: string
      samples?: unknown[]
      paging: { status: string; reason: string }
    }
    expect(timeline.status).toBe('no-samples')
    expect(timeline.samples).toBeUndefined()
    expect(timeline.paging).toEqual({ status: 'unavailable', reason: 'no-counters-parsed' })
  })

  // The question a "startup takes forever" report asks, which the logs cannot answer: which step spent it.
  // The window here is built by the real recorder, so the arithmetic in the artifact is the product's own.
  it('carries the startup window step by step, with the numbers adding up', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    let clock = 0
    let cpu = { user: 0, system: 0 }
    const recorder = createComposeStepRecorder({
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      now: () => clock,
      cpuUsage: () => cpu
    })
    await recorder.step('read-stored-settings', () => {
      clock += 120
      cpu = { user: cpu.user + 90_000, system: cpu.system }
      return Promise.resolve(undefined)
    })
    // Time between two steps: module init no step can name, which is exactly what a reader would otherwise
    // compute by subtraction and then investigate.
    clock += 30
    await recorder.step('open-project-db', () => {
      clock += 210
      cpu = { user: cpu.user + 40_000, system: cpu.system }
      return Promise.resolve(undefined)
    })

    const holder = createStartupStepsHolder()
    holder.record(recorder.snapshot())
    const result = await createSupportBundle({ ...input, startupSteps: holder.summary() })

    expect(result.entries).toContain('diagnostics/startup-steps.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/startup-steps.json')) as {
      status: string
      totalMs: number
      stepMs: number
      gapMs: number
      steps: { name: string; durationMs: number; attribution: string; cpuMs: number }[]
    }
    expect(summary.status).toBe('recorded')
    expect(summary.steps.map((entry) => entry.name)).toEqual([
      'read-stored-settings',
      'open-project-db'
    ])
    expect(summary.steps.map((entry) => entry.durationMs)).toEqual([120, 210])
    // The halves travel with the duration: a step that spent no CPU here must not read as work.
    expect(summary.steps[0].attribution).toBe('cpu-bound-in-process')
    expect(summary.steps[0].cpuMs).toBe(90)
    expect(summary.stepMs + summary.gapMs).toBe(summary.totalMs)
    expect(summary.gapMs).toBe(30)
    // The README has to describe the section, or the reader who opens the archive has to guess what it is.
    expect(await readFrom(target, 'README.txt')).toContain('diagnostics/startup-steps.json')
  })

  it('says the startup window was not recorded rather than shipping an empty step list', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)

    // Present-and-named: an absent file would be indistinguishable from a section that silently stopped
    // shipping, and `steps: []` would read as "startup took no time".
    expect(result.entries).toContain('diagnostics/startup-steps.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/startup-steps.json')) as {
      status: string
      reason: string
      steps?: unknown[]
    }
    expect(summary.status).toBe('not-recorded')
    expect(summary.reason).toBe('composition-not-finished')
    expect(summary.steps).toBeUndefined()
  })

  it('carries the slow calls with the held split, and the counters that say what is missing', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    let at = 0
    // Built by the producer, not written by hand: a fixture that invents its own shape stops testing this
    // section the moment the ring changes (same rule as the other sections).
    const ring = createSlowOperationRing({
      capacity: 2,
      now: () => new Date(1_790_000_000_000 + at)
    })
    // Three records into a two-record ring: the newest two are kept, and `dropped` is what stops a short list
    // from reading as "only two calls were slow".
    ring.record({
      kind: 'ipc',
      name: 'sessions:save-session',
      surface: 'renderer',
      location: 'workbench',
      durationMs: 2_400,
      cpuMs: 40,
      cpuShare: 0.017,
      attribution: 'no-cpu-in-process',
      heldMs: 2_300,
      ownMs: 100
    })
    at = 1_000
    ring.record({
      kind: 'command',
      name: 'storage:get-info',
      code: 'slow-handler',
      durationMs: 900,
      cpuMs: 850,
      cpuShare: 0.944,
      attribution: 'cpu-bound-in-process',
      // The one state that must survive normalisation: the split was needed and the windows were gone.
      heldUnmeasured: 'windows-dropped'
    })
    at = 2_000
    ring.record({
      kind: 'command',
      name: 'settings:list-skills',
      code: 'handler-rejected',
      durationMs: 120
    })

    const result = await createSupportBundle({ ...input, slowOperations: ring.summary() })

    expect(result.entries).toContain('diagnostics/slow-operations.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/slow-operations.json')) as {
      status: string
      capacity: number
      observed: number
      dropped: number
      oldestAt?: string
      newestAt?: string
      records: {
        kind: string
        name: string
        code?: string
        durationMs: number
        heldMs?: number
        ownMs?: number
        heldUnmeasured?: string
        cpuShare?: number
        at: string
      }[]
    }
    expect(summary.status).toBe('records')
    expect(summary.capacity).toBe(2)
    expect(summary.observed).toBe(3)
    expect(summary.dropped).toBe(1)
    // Oldest first: the tail has to read as a timeline.
    expect(summary.records.map((entry) => entry.name)).toEqual([
      'storage:get-info',
      'settings:list-skills'
    ])
    // An unmeasurable split stays named, and does not turn into a zero that reads as "the loop was free".
    expect(summary.records[0].heldUnmeasured).toBe('windows-dropped')
    expect(summary.records[0]).not.toHaveProperty('heldMs')
    expect(summary.records[0].cpuShare).toBe(0.944)
    // A rejected command's duration is still a duration; fields nobody measured are simply absent.
    expect(summary.records[1].code).toBe('handler-rejected')
    expect(summary.records[1]).not.toHaveProperty('cpuShare')
    // The README has to describe the section, or the reader who opens the archive has to guess what it is.
    expect(await readFrom(target, 'README.txt')).toContain('diagnostics/slow-operations.json')
  })

  it('says nothing was slow rather than shipping an empty list', async () => {
    const root = await createRoot()
    const input = await baseInput(root)

    const result = await createSupportBundle(input)

    // Present-and-named: for a process that served nothing this is the honest answer, and it is a different
    // sentence from "a file that stopped being written".
    expect(result.entries).toContain('diagnostics/slow-operations.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/slow-operations.json')) as {
      status: string
      observed: number
      records: unknown[]
    }
    expect(summary.status).toBe('no-slow-operations-observed')
    expect(summary.observed).toBe(0)
    expect(summary.records).toEqual([])
  })

  it('carries the ordinary-cost window per channel, which the slow ring never has', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    // Ten-to-fourteen-millisecond calls: every one of them below the ring's 50 ms threshold, so before this
    // section the only durable evidence of them anywhere in the product was nothing at all.
    const latency = createIpcChannelLatency()
    for (const durationMs of [10, 11, 12, 13, 14])
      latency.record('settings:get-settings', durationMs)

    const result = await createSupportBundle({ ...input, ipcChannelLatency: latency.summary() })

    expect(result.entries).toContain('diagnostics/ipc-channel-latency.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const summary = JSON.parse(await readFrom(target, 'diagnostics/ipc-channel-latency.json')) as {
      status: string
      capacity: number
      channelsObserved: number
      untrackedCalls: number
      channels: {
        channel: string
        observed: number
        windowSamples: number
        p50Ms: number
        p95Ms: number
      }[]
    }
    expect(summary.status).toBe('records')
    expect(summary.capacity).toBeGreaterThan(0)
    expect(summary.channelsObserved).toBe(1)
    expect(summary.untrackedCalls).toBe(0)
    expect(summary.channels[0]).toMatchObject({
      channel: 'settings:get-settings',
      observed: 5,
      windowSamples: 5,
      // Sorted 10..14 ⇒ nearest-rank median 12, p95 14.
      p50Ms: 12,
      p95Ms: 14
    })
    // The README has to describe the section, or the reader who opens the archive has to guess what it is.
    expect(await readFrom(target, 'README.txt')).toContain('diagnostics/ipc-channel-latency.json')
  })

  it('keeps the Web face in its own section, not blended into the desktop window', async () => {
    const root = await createRoot()
    const input = await baseInput(root)
    // One channel name, two transports. The desktop saw it in-process; the Web UI saw the same name over a
    // socket. Two sections are what lets a reader tell "slow everywhere" from "slow only across the socket";
    // one blended list would have averaged the 12 ms and the 140 ms into a median nobody could act on.
    const ipc = createIpcChannelLatency()
    for (const durationMs of [10, 11, 12]) ipc.record('notebook:state', durationMs)
    const web = createIpcChannelLatency()
    for (const durationMs of [130, 140, 150]) web.record('notebook:state', durationMs)

    const result = await createSupportBundle({
      ...input,
      ipcChannelLatency: ipc.summary(),
      webRpcChannelLatency: web.summary()
    })

    expect(result.entries).toContain('diagnostics/web-rpc-channel-latency.json')
    const target = join(root, 'extracted')
    await extractTo(result.path, target)
    const webSummary = JSON.parse(
      await readFrom(target, 'diagnostics/web-rpc-channel-latency.json')
    ) as { status: string; channels: { channel: string; observed: number; p50Ms: number }[] }
    const ipcSummary = JSON.parse(
      await readFrom(target, 'diagnostics/ipc-channel-latency.json')
    ) as { channels: { channel: string; observed: number; p50Ms: number }[] }
    expect(webSummary.status).toBe('records')
    expect(webSummary.channels[0]).toMatchObject({
      channel: 'notebook:state',
      observed: 3,
      p50Ms: 140
    })
    // The other section is untouched: the same channel name in one does not mean the same calls.
    // Nearest rank of three samples [10, 11, 12] is the second one: 11, not an interpolated 11.5.
    expect(ipcSummary.channels[0]).toMatchObject({
      channel: 'notebook:state',
      observed: 3,
      p50Ms: 11
    })
    // …and the README names this file too, for the same reason as the section above.
    const readme = await readFrom(target, 'README.txt')
    expect(readme).toContain('diagnostics/web-rpc-channel-latency.json')
    // The two lines a reader compares. Kept as an assertion so the README cannot describe a comparison the
    // archive does not actually support.
    expect(readme).toContain('slow only once it crosses the socket')
  })
})
