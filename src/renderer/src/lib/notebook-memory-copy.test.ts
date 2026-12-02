import { describe, expect, it } from 'vitest'

import { notebookMemoryPressurePrompt } from './notebook-memory-copy'
import { en } from '../i18n/en'
import { zh } from '../i18n/zh'
import type { Translate } from '../i18n'

const message = (level: 'warn' | 'critical'): string =>
  `Error invoking remote method 'notebook:run-cell': NotebookMemoryPressureError: NOTEBOOK_MEMORY_PRESSURE ${JSON.stringify(
    { level, reading: { level, signal: 'macos-vm-pressure' } }
  )}`

const translateWith = (dictionary: Record<string, string>): Translate =>
  ((key: string) => dictionary[key] ?? key) as unknown as Translate

describe('notebookMemoryPressurePrompt', () => {
  it('turns a refusal into a question that keeps the machine signal visible', () => {
    const prompt = notebookMemoryPressurePrompt(translateWith(en), message('warn'))
    expect(prompt).toBeDefined()
    expect(prompt?.title).toBe(en['ws.notebookMemoryPressureTitle'])
    expect(prompt?.body).toContain(en['ws.notebookMemoryPressureWarn'])
    expect(prompt?.body).toContain('macos-vm-pressure')
    expect(prompt?.confirm).toBe(en['ws.notebookMemoryPressureRunAnyway'])
  })

  it('names the critical level when the kernel says so', () => {
    const prompt = notebookMemoryPressurePrompt(translateWith(en), message('critical'))
    expect(prompt?.body).toContain(en['ws.notebookMemoryPressureCritical'])
  })

  it('speaks the reader’s language, and not English in Chinese', () => {
    const prompt = notebookMemoryPressurePrompt(translateWith(zh), message('warn'))
    expect(prompt?.title).toBe(zh['ws.notebookMemoryPressureTitle'])
    expect(prompt?.title).not.toBe(en['ws.notebookMemoryPressureTitle'])
  })

  it('is undefined for every other failure', () => {
    expect(notebookMemoryPressurePrompt(translateWith(en), 'ENOENT: no such file')).toBeUndefined()
  })
})
