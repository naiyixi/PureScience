// @vitest-environment jsdom
import { useState } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GenerateImageDialog } from './GenerateImageDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = (): boolean => false
  Element.prototype.setPointerCapture = (): void => {}
  Element.prototype.releasePointerCapture = (): void => {}
}
if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {
      /* no-op */
    }
    unobserve(): void {
      /* no-op */
    }
    disconnect(): void {
      /* no-op */
    }
  }
}

const generateImage = vi.hoisted(() => vi.fn())

beforeEach(() => {
  generateImage.mockReset()
  generateImage.mockResolvedValue({
    images: [{ artifactId: 'artifact-1', filename: 'sunset.png', mimeType: 'image/png' }],
    model: 'cogview-3-flash'
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { artifacts: { generateImage } }
  })
})

let container: HTMLDivElement
let root: Root

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const Harness = (): React.JSX.Element => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>
        reopen
      </button>
      <GenerateImageDialog
        open={open}
        projectId="project-1"
        sessionId="session-1"
        onOpenChange={setOpen}
      />
    </>
  )
}

const renderDialog = async (): Promise<void> => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(<Harness />)
    await Promise.resolve()
  })
}

const query = <T extends Element>(testId: string): T => {
  const element = document.body.querySelector<T>(`[data-testid="${testId}"]`)
  if (!element) throw new Error(`missing ${testId}`)
  return element
}

const setValue = (element: HTMLTextAreaElement | HTMLInputElement, value: string): void => {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  act(() => {
    if (setter) setter.call(element, value)
    else element.value = value
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('GenerateImageDialog', () => {
  it('opens with the prompt, filename, size and model fields and keeps submit disabled while the prompt is empty', async () => {
    await renderDialog()

    expect(query('generate-image-dialog')).toBeTruthy()
    expect(query<HTMLTextAreaElement>('generate-image-prompt').value).toBe('')
    expect(query<HTMLInputElement>('generate-image-filename')).toBeTruthy()
    expect(query<HTMLInputElement>('generate-image-size')).toBeTruthy()
    expect(query<HTMLInputElement>('generate-image-model')).toBeTruthy()
    // The model field is visible (not hidden behind an advanced section) and names an example model.
    expect(query<HTMLInputElement>('generate-image-model').placeholder).toContain('cogview-3-flash')
    expect(query<HTMLButtonElement>('generate-image-submit').disabled).toBe(true)

    setValue(query<HTMLTextAreaElement>('generate-image-prompt'), 'a mitochondrion, watercolor')
    expect(query<HTMLButtonElement>('generate-image-submit').disabled).toBe(false)
  })

  it('calls the preload API, closes the dialog and shows a success line naming the artifact', async () => {
    await renderDialog()
    setValue(query<HTMLTextAreaElement>('generate-image-prompt'), 'a mitochondrion, watercolor')
    setValue(query<HTMLInputElement>('generate-image-filename'), 'figure')
    setValue(query<HTMLInputElement>('generate-image-size'), '1024x1024')
    setValue(query<HTMLInputElement>('generate-image-model'), 'cogview-3-flash')

    await act(async () => {
      query<HTMLButtonElement>('generate-image-submit').click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(generateImage).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      prompt: 'a mitochondrion, watercolor',
      filename: 'figure',
      size: '1024x1024',
      model: 'cogview-3-flash'
    })
    expect(document.body.querySelector('[data-testid="generate-image-dialog"]')).toBeNull()
    expect(query('generate-image-success').textContent).toContain('sunset.png')
  })

  it('keeps the dialog open and shows the failure message inline when generation fails', async () => {
    generateImage.mockRejectedValue(
      new Error('Image generation failed: HTTP 401: Invalid API key.')
    )
    await renderDialog()
    setValue(query<HTMLTextAreaElement>('generate-image-prompt'), 'x')

    await act(async () => {
      query<HTMLButtonElement>('generate-image-submit').click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(query('generate-image-dialog')).toBeTruthy()
    expect(query('generate-image-error').textContent).toContain(
      'Image generation failed: HTTP 401: Invalid API key.'
    )
    expect(document.body.querySelector('[data-testid="generate-image-success"]')).toBeNull()
  })
})
