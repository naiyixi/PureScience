import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceTools, type FsLike, type PlanToolSeam } from './tools'
import type { ToolSpec } from './tool-registry'

const nodeFs: FsLike = {
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: async (path, contents) => {
    await writeFile(path, contents, 'utf8')
  },
  readdir: async (path) => {
    const entries = await readdir(path, { withFileTypes: true })
    const withSizes = await Promise.all(
      entries.map(async (entry) => {
        const info = entry.isDirectory()
          ? undefined
          : await stat(join(path, entry.name)).catch(() => undefined)
        return { name: entry.name, isDirectory: entry.isDirectory(), size: info?.size ?? 0 }
      })
    )
    return withSizes
  },
  stat: async (path) => {
    const info = await stat(path)
    return { isDirectory: info.isDirectory(), size: info.size }
  },
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
  realpath
}

let root = ''

const tools = (
  overrides: Partial<Parameters<typeof createWorkspaceTools>[0]> = {}
): Map<string, ToolSpec> => {
  const specs = createWorkspaceTools({ root, fs: nodeFs, ...overrides })
  return new Map(specs.map((spec) => [spec.name, spec]))
}

const run = async (
  name: string,
  arguments_: Record<string, unknown>,
  overrides: Partial<Parameters<typeof createWorkspaceTools>[0]> = {}
): Promise<{ text: string; meta?: Record<string, unknown> }> => {
  const output = await tools(overrides)
    .get(name)!
    .run(arguments_, { token: { cancelled: false } as never, turn: 1 })
  // A spec may answer with a bare string; dispatch normalizes that to `{ text }` before the model sees it,
  // so this helper mirrors the same step instead of letting the test disagree with the real path.
  return typeof output === 'string' ? { text: output } : output
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ps-tools-'))
  await writeFile(join(root, 'notes.csv'), 'a,b\n1,2\n', 'utf8')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('workspace tools', () => {
  it('reads a file and reports its size', async () => {
    const result = await run('read', { path: 'notes.csv' })
    expect(result.text).toBe('a,b\n1,2\n')
    expect(result.meta).toMatchObject({ path: 'notes.csv', truncated: false })
  })

  it('says when it truncated instead of ending the file early', async () => {
    const result = await run('read', { path: 'notes.csv' }, { maxOutputBytes: 3 })
    expect(result.text).toContain('truncated: showing 3 of')
    expect(result.meta?.truncated).toBe(true)
  })

  it('points a directory read at the list tool', async () => {
    await mkdir(join(root, 'nested'))
    const failure = await run('read', { path: 'nested' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ kind: 'tool' })
    if (failure instanceof Error)
      expect(String((failure as { detail?: string }).detail)).toContain('use the list tool')
  })

  it('refuses an absolute path', async () => {
    await expect(run('read', { path: '/etc/hosts' })).rejects.toMatchObject({ kind: 'tool' })
  })

  it('refuses a path that climbs out of the workspace', async () => {
    await expect(run('read', { path: '../elsewhere.txt' })).rejects.toThrow(/leaves the workspace/)
  })

  it('refuses a symlink that points outside the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ps-outside-'))
    await writeFile(join(outside, 'secret.txt'), 'not yours', 'utf8')
    await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'))

    await expect(run('read', { path: 'link.txt' })).rejects.toThrow(/link out of the workspace/)
    await rm(outside, { recursive: true, force: true })
  })

  it('creates parent directories when writing', async () => {
    await run('write', { path: 'deep/nested/out.txt', content: 'hello' })
    expect(await readFile(join(root, 'deep/nested/out.txt'), 'utf8')).toBe('hello')
  })

  it('refuses an edit whose target text is missing', async () => {
    await expect(run('edit', { path: 'notes.csv', oldText: 'zzz', newText: 'y' })).rejects.toThrow(
      /does not contain the text/
    )
  })

  it('refuses an ambiguous edit rather than guessing which occurrence', async () => {
    await writeFile(join(root, 'twice.txt'), 'x x', 'utf8')
    await expect(run('edit', { path: 'twice.txt', oldText: 'x', newText: 'y' })).rejects.toThrow(
      /appears more than once/
    )
  })

  it('edits exactly the one occurrence', async () => {
    await run('edit', { path: 'notes.csv', oldText: '1,2', newText: '3,4' })
    expect(await readFile(join(root, 'notes.csv'), 'utf8')).toBe('a,b\n3,4\n')
  })

  it('lists directories before files', async () => {
    await mkdir(join(root, 'adir'))
    await writeFile(join(root, 'zfile.txt'), 'z', 'utf8')

    const result = await run('list', {})

    expect(result.text.split('\n')[0]).toBe('adir/')
  })

  it('names a missing search backend instead of pretending there were no matches', async () => {
    await expect(run('search', { pattern: 'a' })).rejects.toThrow(/search is not available/)
  })

  it('returns a passing search result through the injected backend', async () => {
    const result = await run('search', { pattern: 'a' }, { search: async () => 'notes.csv:1:a,b' })
    expect(result.text).toContain('notes.csv:1:a,b')
  })

  it('reports a non-zero exit as a result, not an exception', async () => {
    const result = await run(
      'shell',
      { command: 'exit 2' },
      { runShell: async () => ({ exitCode: 2, stdout: '', stderr: 'boom', timedOut: false }) }
    )

    expect(result.text).toContain('exit 2')
    expect(result.text).toContain('boom')
    expect(result.meta).toMatchObject({ exitCode: 2 })
  })

  it('names a missing shell backend instead of failing obscurely', async () => {
    await expect(run('shell', { command: 'ls' })).rejects.toThrow(/shell is not available/)
  })

  it('names the shell the backend runs, so the model writes commands for it', () => {
    // On Windows the shell is cmd.exe: a model told only "run a shell command" writes `rm -rf` and spends a
    // turn discovering it is not a command there.
    const named = tools({
      runShell: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
      shellLabel: 'C:\\Windows\\System32\\cmd.exe'
    })
    expect(named.get('shell')!.description).toContain('C:\\Windows\\System32\\cmd.exe')
    const unnamed = tools({
      runShell: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false })
    })
    expect(unnamed.get('shell')!.description).toBe('Run a shell command in the workspace root')
  })

  it('names the check command verify will run, and what to declare when there is none', async () => {
    const stubShell = async (): Promise<{
      exitCode: number
      stdout: string
      stderr: string
      timedOut: boolean
    }> => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false })

    const configured = tools({ runShell: stubShell, verifyCommand: 'npm run check' })
    expect(configured.get('verify')!.description).toContain('npm run check')

    // H5 (2027-01-02): a workspace that declared nothing gets no `verify` tool, instead of one whose
    // every call answers "not configured" (16 such calls in 68 real sessions).
    const unconfigured = tools({ runShell: stubShell })
    expect(unconfigured.has('verify')).toBe(false)
  })

  it('reports a broken declaration as broken, not as missing', async () => {
    const broken = await run(
      'verify',
      {},
      {
        runShell: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
        verifyCommandProblem: '.purescience/verify.json is not valid JSON (Unexpected token)'
      }
    ).then(
      () => undefined,
      (error: unknown) => error as { message?: string; detail?: string }
    )
    expect(broken?.message).toBe('verify is not configured for this workspace')
    expect(broken?.detail).toContain('declaration is unusable')
    expect(broken?.detail).toContain('not valid JSON')
  })

  it('runs the declared command and hands back one line per problem', async () => {
    const result = await run(
      'verify',
      {},
      {
        verifyCommand: 'npm run check',
        runShell: async (command) => {
          expect(command).toBe('npm run check')
          return {
            exitCode: 1,
            stdout: "src/a.ts(12,5): error TS2322: Type 'x' is not assignable\n",
            stderr: '',
            timedOut: false
          }
        }
      }
    )
    expect(result.text).toContain('verify: npm run check — exit 1')
    expect(result.text).toContain("src/a.ts:12 Type 'x' is not assignable")
    expect(result.meta).toMatchObject({ exitCode: 1, diagnostics: 1 })
  })

  it('offers no image tool when the composition root wired no image seam', async () => {
    // A tool that can only fail teaches the model to keep trying it. The absence has to be at registration
    // time, not an error at call time.
    const specs = createWorkspaceTools({ root, fs: nodeFs })
    expect(specs.map((spec) => spec.name)).not.toContain('generate_image')
  })

  it('returns the artifacts of a generated image, never the bytes', async () => {
    const calls: Array<Record<string, unknown>> = []
    const result = await run(
      'generate_image',
      { prompt: '  a red panda on a lab bench  ', filename: 'panda' },
      {
        generateImage: async (arguments_) => {
          calls.push(arguments_)
          return {
            images: [{ artifact_id: 'a1', filename: 'panda.png', mime_type: 'image/png' }],
            model: 'img-model'
          }
        }
      }
    )

    // The prompt reaches the seam trimmed, and the caller's own arguments are not dropped.
    expect(calls[0]).toMatchObject({ prompt: 'a red panda on a lab bench', filename: 'panda' })
    expect(result.text).toBe('saved panda.png')
    expect(result.meta).toMatchObject({ model: 'img-model' })
    // No base64 in the transcript: the image is an artifact the window renders.
    expect(JSON.stringify(result)).not.toMatch(/[A-Za-z0-9+/]{200,}/)
  })

  it('counts the images when one call produces several', async () => {
    const result = await run(
      'generate_image',
      { prompt: 'four quadrants', count: 4 },
      {
        generateImage: async () => ({
          images: [
            { artifact_id: 'a1', filename: 'q-1.png', mime_type: 'image/png' },
            { artifact_id: 'a2', filename: 'q-2.png', mime_type: 'image/png' }
          ]
        })
      }
    )

    expect(result.text).toBe('saved 2 images (q-1.png, q-2.png)')
  })

  it('refuses an empty prompt before calling the vendor', async () => {
    let called = false
    await expect(
      run(
        'generate_image',
        { prompt: '   ' },
        {
          generateImage: async () => {
            called = true
            return { images: [] }
          }
        }
      )
    ).rejects.toThrow(/prompt/)
    expect(called).toBe(false)
  })

  it('offers no fetch tool when no web fetcher was wired', async () => {
    expect(tools().has('fetch')).toBe(false)
  })

  it('reports the fetched page as status, type, bytes and readable text', async () => {
    const seen: string[] = []
    const result = await run(
      'fetch',
      { url: ' https://example.org/notes ' },
      {
        fetchUrl: async (url) => {
          seen.push(url)
          return {
            url,
            status: 200,
            contentType: 'text/plain',
            bytes: 12,
            text: 'line one\nline'
          }
        }
      }
    )

    // The argument reaches the fetcher trimmed: a trailing space in a pasted URL is not a different page.
    expect(seen).toEqual(['https://example.org/notes'])
    expect(result.text).toBe(
      'fetched https://example.org/notes — HTTP 200, text/plain, 12 bytes\n\nline one\nline'
    )
    expect(result.meta).toMatchObject({
      url: 'https://example.org/notes',
      status: 200,
      contentType: 'text/plain',
      bytes: 12
    })
  })

  it('caps what a fetched page can put in the transcript, and says it did', async () => {
    const result = await run(
      'fetch',
      { url: 'https://example.org/long' },
      {
        fetchUrl: async (url) => ({
          url,
          status: 200,
          contentType: 'text/plain',
          bytes: 40_000,
          text: 'x'.repeat(40_000)
        }),
        maxOutputBytes: 1_000
      }
    )

    expect(result.text).toContain('[truncated: showing 1000 of')
  })

  // H5 (2027-01-02): a publisher page answers 401/403 (or resets the connection) to a plain HTML fetch.
  // The failure now carries the next move: take the DOI/PMID/title to the literature connectors.
  it('routes a paywalled publisher fetch to the literature connectors', async () => {
    const result = await run(
      'fetch',
      { url: 'https://www.sciencedirect.com/science/article/pii/S0000000000' },
      {
        fetchUrl: async (url) => ({
          url,
          status: 403,
          contentType: 'text/html',
          bytes: 900,
          text: 'Access Denied'
        })
      }
    )
    expect(result.text).toContain('Publisher paywall/anti-bot blocked raw HTML fetch')
    expect(result.text).toContain('connector_pubmed / connector_literature')

    // A 403 from a non-publisher host must not get the publisher advice.
    const other = await run(
      'fetch',
      { url: 'https://example.org/private' },
      {
        fetchUrl: async (url) => ({
          url,
          status: 403,
          contentType: 'text/html',
          bytes: 10,
          text: 'no'
        })
      }
    )
    expect(other.text).not.toContain('Publisher paywall')
  })

  it('gives the same connector advice when a publisher connection is reset', async () => {
    const failure = await run(
      'fetch',
      { url: 'https://www.nature.com/articles/s41586-020-0000-0' },
      {
        fetchUrl: async () => {
          throw new Error('ECONNRESET: socket hang up')
        }
      }
    ).then(
      () => undefined,
      (error: unknown) => error as { message?: string; detail?: string }
    )
    expect(failure?.detail).toContain('ECONNRESET')
    expect(failure?.detail).toContain('query connector_pubmed / connector_literature')
  })

  it('offers no plan tools when no Plan seam was wired', () => {
    const names = [...tools().keys()]
    expect(names).not.toContain('generate_plan')
    expect(names).not.toContain('update_step_status')
  })

  describe('plan tools', () => {
    const PLAN_CONTENT = {
      task_summary: 'Compare the two groups in the CSV',
      phases: [
        {
          name: 'Analysis',
          delegations: [
            { name: 'statistics', steps: [{ title: 'Load the CSV', description: 'read the file' }] }
          ]
        }
      ],
      desired_outputs: ['one figure'],
      feasibility: { confidence: 'high', rationale: 'small local file' }
    }

    // The seam is the boundary under test: what the tool hands it, and what it does with the answer.
    const seam = (): {
      plan: PlanToolSeam
      propose: ReturnType<typeof vi.fn>
      decide: ReturnType<typeof vi.fn>
      updateStep: ReturnType<typeof vi.fn>
    } => {
      const propose = vi.fn(async () => ({
        text: 'The user approved the plan (revision 1).',
        approval: 'approved' as const
      }))
      const decide = vi.fn(async () => ({
        text: 'The user rejected the plan.',
        approval: 'rejected' as const
      }))
      const updateStep = vi.fn(async () => ({
        text: 'Recorded "completed" for step "Load the CSV".',
        approval: 'approved' as const
      }))
      return { plan: { propose, decide, updateStep }, propose, decide, updateStep }
    }

    it('registers both tools and gives the approval wait a human-sized budget', () => {
      const { plan } = seam()
      const specs = tools({ plan })
      expect([...specs.keys()]).toEqual(
        expect.arrayContaining(['generate_plan', 'update_step_status'])
      )
      // Two minutes is the registry default; a person reading a plan takes longer, and a timeout here
      // would tell the model the tool failed while the card is still on screen.
      expect(specs.get('generate_plan')!.defaultTimeoutMs).toBe(30 * 60_000)
    })

    it('hands the plan content to the service and returns the verdict it got back', async () => {
      const { plan, propose } = seam()
      const result = await run('generate_plan', PLAN_CONTENT, { plan })

      expect(propose).toHaveBeenCalledTimes(1)
      expect(propose).toHaveBeenCalledWith(
        expect.objectContaining({
          task_summary: PLAN_CONTENT.task_summary,
          phases: PLAN_CONTENT.phases,
          desired_outputs: ['one figure']
        })
      )
      expect(result.text).toContain('approved the plan')
      expect(result.meta).toEqual({ approval: 'approved' })
    })

    it('records an unambiguous verdict without re-proposing the plan', async () => {
      const { plan, propose, decide } = seam()
      const result = await run('generate_plan', { decision: 'rejected' }, { plan })

      expect(propose).not.toHaveBeenCalled()
      expect(decide).toHaveBeenCalledWith('rejected')
      expect(result.meta).toEqual({ approval: 'rejected' })
    })

    it('refuses a decision that cannot be read as a verdict', async () => {
      const { plan, decide } = seam()
      await expect(run('generate_plan', { decision: 'maybe' }, { plan })).rejects.toThrow(
        /must be "approved" or "rejected"/
      )
      expect(decide).not.toHaveBeenCalled()
    })

    it('refuses a decision combined with plan content', async () => {
      const { plan, decide, propose } = seam()
      await expect(
        run('generate_plan', { ...PLAN_CONTENT, decision: 'approved' }, { plan })
      ).rejects.toThrow(/cannot be combined with plan content/)
      expect(decide).not.toHaveBeenCalled()
      expect(propose).not.toHaveBeenCalled()
    })

    it('refuses a call that carries neither content nor a decision', async () => {
      const { plan, propose } = seam()
      await expect(run('generate_plan', {}, { plan })).rejects.toThrow(/needs plan content/)
      expect(propose).not.toHaveBeenCalled()
    })

    it('refuses an empty task summary and a plan without phases', async () => {
      const { plan, propose } = seam()
      await expect(
        run('generate_plan', { ...PLAN_CONTENT, task_summary: '  ' }, { plan })
      ).rejects.toThrow(/task_summary" must not be empty/)
      await expect(run('generate_plan', { ...PLAN_CONTENT, phases: [] }, { plan })).rejects.toThrow(
        /phases" must be a non-empty array/
      )
      expect(propose).not.toHaveBeenCalled()
    })

    it('records a step status and drops an empty note instead of writing blank text', async () => {
      const { plan, updateStep } = seam()
      await run(
        'update_step_status',
        { title: 'Load the CSV', status: 'completed', notes: '   ' },
        { plan }
      )
      expect(updateStep).toHaveBeenCalledWith({ title: 'Load the CSV', status: 'completed' })

      const withNote = seam()
      await run(
        'update_step_status',
        { title: 'Load the CSV', status: 'in_progress', notes: '  rows read  ' },
        { plan: withNote.plan }
      )
      expect(withNote.updateStep).toHaveBeenCalledWith({
        title: 'Load the CSV',
        status: 'in_progress',
        notes: 'rows read'
      })
    })

    it('refuses a status the Plan service does not have', async () => {
      const { plan, updateStep } = seam()
      await expect(
        run('update_step_status', { title: 'Load the CSV', status: 'done' }, { plan })
      ).rejects.toThrow(/not a plan step status/)
      expect(updateStep).not.toHaveBeenCalled()
    })
  })
})
