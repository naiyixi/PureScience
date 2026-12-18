import { AgentRuntimeError, isAgentRuntimeError } from './errors'

// Cancellation for a run that can be half-way through a model stream or a tool call.
//
// Two properties matter and both have been observed missing in the external adapters:
//  1. Cancelling must reach the place that is actually working — a stream that keeps emitting after the
//     user pressed stop is worse than no stop button, because the transcript then disagrees with what
//     the user believes happened.
//  2. A cancel must be reported as a cancel, with the stage it interrupted. Collapsing it into a generic
//     error is how "I stopped it" becomes "it broke".
export class CancellationToken {
  private readonly controller = new AbortController()
  private reason: string | undefined

  get signal(): AbortSignal {
    return this.controller.signal
  }

  get cancelled(): boolean {
    return this.controller.signal.aborted
  }

  cancel(reason = 'cancelled by caller'): void {
    if (this.cancelled) return
    this.reason = reason
    this.controller.abort()
  }

  throwIfCancelled(stage: string): void {
    if (!this.cancelled) return
    throw new AgentRuntimeError('cancel', `cancelled during ${stage}`, {
      detail: this.reason ?? 'cancelled'
    })
  }

  // Wraps an await so a hung provider or tool cannot outlive the cancel. The listener is removed on
  // settle either way; a leaked listener on a long-lived token would keep a dead run's closure alive.
  async guard<T>(stage: string, work: Promise<T>): Promise<T> {
    this.throwIfCancelled(stage)
    if (this.signal.aborted === false) {
      let listener: (() => void) | undefined
      const aborted = new Promise<never>((_resolve, reject) => {
        listener = (): void => {
          reject(
            new AgentRuntimeError('cancel', `cancelled during ${stage}`, {
              detail: this.reason ?? 'cancelled'
            })
          )
        }
        this.signal.addEventListener('abort', listener, { once: true })
      })
      try {
        return await Promise.race([work, aborted])
      } finally {
        if (listener) this.signal.removeEventListener('abort', listener)
      }
    }
    return work
  }
}

export const isCancellation = (error: unknown): boolean =>
  isAgentRuntimeError(error) && error.kind === 'cancel'
