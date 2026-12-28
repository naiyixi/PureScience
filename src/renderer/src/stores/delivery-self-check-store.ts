import { create } from 'zustand'

import type { DeliverySelfCheckFinding } from '../../../shared/delivery-self-check'

// Ephemeral per-session findings from the built-in runtime's deterministic delivery self-check (PB-5/PB-7).
// The turn's `stop` event carries them; the notice above the composer renders what arrived, and a later
// clean built-in turn in the same session clears the list. Not persisted: they describe the last reply,
// and the durable record is the reviewer prompt / log line the main process wrote.
type DeliverySelfCheckStore = {
  findingsBySession: Record<string, DeliverySelfCheckFinding[]>
  setFindings: (sessionId: string, findings: readonly DeliverySelfCheckFinding[]) => void
}

export const useDeliverySelfCheckStore = create<DeliverySelfCheckStore>((set) => ({
  findingsBySession: {},
  setFindings: (sessionId, findings) =>
    set((state) => {
      if (findings.length === 0) {
        if (!(sessionId in state.findingsBySession)) return state
        const next = { ...state.findingsBySession }
        delete next[sessionId]
        return { findingsBySession: next }
      }
      return { findingsBySession: { ...state.findingsBySession, [sessionId]: [...findings] } }
    })
}))
