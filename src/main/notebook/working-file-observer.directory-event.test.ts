import type { watch as watchFs } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { startWorkingFileObservation } from './working-file-observer'

// macOS FSEvents routinely coalesces "a directory and the files just written inside it" into ONE event
// for the directory (`rename: …/outputs`, no per-file events). Measured on the P11 analysis sample: the
// run listed the two copied inputs and neither of its two outputs, so the artifact's producer could not
// be identified. The real stream cannot be staged deterministically, so the watcher is replaced by one
// this file drives — the events below are exactly the ones the failing run delivered.

type WatchListener = (eventType: string, filename: string | Buffer | null) => void

const controlledWatch = (): {
  watchDirectory: typeof watchFs
  emit: (eventType: string, filename: string) => void
} => {
  let listener: WatchListener = () => undefined
  const watcher = {
    on: (): unknown => watcher,
    close: (): void => undefined
  }
  const watchDirectory = ((_path: string, _options: unknown, callback: WatchListener): unknown => {
    listener = callback
    return watcher
  }) as unknown as typeof watchFs
  return { watchDirectory, emit: (eventType, filename) => listener(eventType, filename) }
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'purescience-dir-event-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('working file observation of a coalesced directory event', () => {
  it('records the files a directory event stands for, even when other paths were seen too', async () => {
    await mkdir(join(root, 'inputs'), { recursive: true })
    await writeFile(join(root, 'inputs', 'analysis.py'), 'print(1)\n')

    const control = controlledWatch()
    const observation = await startWorkingFileObservation(
      { dataRoot: root, notebookSessionRoot: root },
      { watchDirectory: control.watchDirectory }
    )

    // A copy lands (so the path list is NOT empty) and, separately, a fresh directory with two outputs
    // whose own events never arrive: this is the shape that used to return a silently short list.
    await writeFile(join(root, 'inputs', 'analysis.py'), 'print(22)\n')
    control.emit('change', join('inputs', 'analysis.py'))
    await mkdir(join(root, 'outputs'), { recursive: true })
    await writeFile(join(root, 'outputs', 'descriptive.json'), '{"mean":5.8}\n')
    await writeFile(join(root, 'outputs', 'summary.json'), '{"n":150}\n')
    control.emit('rename', 'outputs')

    const result = await observation.finish()
    const paths = result.files.map((file) => file.relativePath).sort()

    expect(paths).toEqual([
      'inputs/analysis.py',
      'outputs/descriptive.json',
      'outputs/summary.json'
    ])
    // Nothing was dropped, so the list may claim to be complete.
    expect(result.capture).toEqual({ status: 'captured' })
  }, 20000)

  it('falls back to the bounded full diff when an expansion outstrips the path budget', async () => {
    const control = controlledWatch()
    const observation = await startWorkingFileObservation(
      { dataRoot: root, notebookSessionRoot: root },
      { watchDirectory: control.watchDirectory, maxChangedPaths: 2 }
    )

    await mkdir(join(root, 'outputs'), { recursive: true })
    for (const name of ['a.json', 'b.json', 'c.json']) {
      await writeFile(join(root, 'outputs', name), `{"name":"${name}"}\n`)
    }
    control.emit('rename', 'outputs')

    const result = await observation.finish()

    // The expansion could not finish inside the budget, so the list must not be the partial expansion:
    // the full diff is complete (and names its own failure if the tree is too big).
    expect(result.files.map((file) => file.relativePath).sort()).toEqual([
      'outputs/a.json',
      'outputs/b.json',
      'outputs/c.json'
    ])
    expect(result.capture).toEqual({ status: 'captured' })
  }, 20000)
})
