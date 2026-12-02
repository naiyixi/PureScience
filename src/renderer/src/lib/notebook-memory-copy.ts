import type { Translate } from '@/i18n'
import {
  parseNotebookMemoryPressure,
  type NotebookMemoryRefusal
} from '../../../shared/notebook-memory'

// Turns the refusal main sends into the dialog's words. Main refuses with DATA (the level and the signal
// that reported it); the sentence lives here because only the renderer has nine dictionaries. The signal
// id stays visible verbatim next to the translated level for the same reason the risk card keeps its rule
// ids: a support bundle and the user must be able to name the same thing.

export type NotebookMemoryPrompt = {
  refusal: NotebookMemoryRefusal
  title: string
  body: string
  confirm: string
  cancel: string
}

const translateKey = (t: Translate, key: string): string => (t as (key: string) => string)(key)

/** Undefined when the message is not a memory refusal — the caller then shows it as an ordinary error. */
export const notebookMemoryPressurePrompt = (
  t: Translate,
  message: string
): NotebookMemoryPrompt | undefined => {
  const refusal = parseNotebookMemoryPressure(message)
  if (!refusal) return undefined

  const level = translateKey(
    t,
    refusal.level === 'critical'
      ? 'ws.notebookMemoryPressureCritical'
      : 'ws.notebookMemoryPressureWarn'
  )

  return {
    refusal,
    title: translateKey(t, 'ws.notebookMemoryPressureTitle'),
    body: translateKey(t, 'ws.notebookMemoryPressureBody')
      .replace('{level}', level)
      .replace('{signal}', refusal.reading.signal),
    confirm: translateKey(t, 'ws.notebookMemoryPressureRunAnyway'),
    cancel: translateKey(t, 'common.cancel')
  }
}
