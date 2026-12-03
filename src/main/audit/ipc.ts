import type { RecordSheetOutcome, RecordSheetRequest } from '../../shared/record-sheet'
import { ipcMainHandle } from '../ipc-handler-registry'
import type { RecordSheetPorts } from './record-sheet'
import { collectRecordSheet } from './record-sheet'

// Read-only: the sheet is assembled from stores that already exist, and the export itself is the window's
// job (it owns the save panel and the interface language the page is written in).
// One handler, no writing: asking for a record sheet can never change a record.
export type RecordSheetIpcDeps = { ports: RecordSheetPorts }

export const registerRecordSheetIpcHandlers = (deps: RecordSheetIpcDeps): void => {
  ipcMainHandle(
    'sessions:record-sheet',
    async (_event, request: RecordSheetRequest | undefined): Promise<RecordSheetOutcome> => {
      const { projectId, sessionId } = request ?? ({} as RecordSheetRequest)
      if (typeof projectId !== 'string' || typeof sessionId !== 'string') {
        return { status: 'session-missing' }
      }
      return collectRecordSheet({ projectId, sessionId }, deps.ports)
    }
  )
}
