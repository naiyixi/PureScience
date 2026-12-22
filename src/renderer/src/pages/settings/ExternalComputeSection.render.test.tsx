// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CreateExternalComputeEndpointRequest } from '../../../../shared/compute'
import { ExternalComputeSection } from './ExternalComputeSection'

let container: HTMLDivElement
let root: Root
let captured: CreateExternalComputeEndpointRequest | undefined

const setInputValue = (input: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  captured = undefined
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  ;(window as unknown as { api: unknown }).api = {
    settings: {
      getExternalComputeEndpoints: vi.fn(async () => []),
      getCredentials: vi.fn(async () => []),
      setExternalComputeEndpoint: vi.fn(async (request: CreateExternalComputeEndpointRequest) => {
        captured = request
        return []
      }),
      deleteExternalComputeEndpoint: vi.fn(async () => [])
    }
  }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('ExternalComputeSection — Kubernetes endpoint', () => {
  it('offers a Kubernetes add button and renders namespace + image fields without a credential picker', async () => {
    act(() => {
      root.render(<ExternalComputeSection />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const addButton = container.querySelector('[data-slot="external-endpoint-add-k8s"]')
    expect(addButton).not.toBeNull()
    expect(addButton?.textContent).toContain('Add Kubernetes cluster')

    act(() => {
      addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const form = container.querySelector('[data-slot="external-endpoint-form-k8s"]')
    expect(form).not.toBeNull()
    expect(form?.textContent).toContain('Namespace')
    expect(form?.textContent).toContain('Container image')
    expect(container.querySelector('[data-slot="external-endpoint-credential"]')).toBeNull()
  })

  it('saves kind k8s with namespace and image and no stored credential', async () => {
    act(() => {
      root.render(<ExternalComputeSection />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      container
        .querySelector('[data-slot="external-endpoint-add-k8s"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const form = container.querySelector('[data-slot="external-endpoint-form-k8s"]')
    const alias = form?.querySelector<HTMLInputElement>('[data-slot="external-endpoint-alias"]')
    const namespace = form?.querySelector<HTMLInputElement>(
      '[data-slot="external-endpoint-base-url"]'
    )
    const image = form?.querySelector<HTMLInputElement>('[data-slot="external-endpoint-image"]')
    expect(alias && namespace && image).toBeTruthy()

    act(() => {
      setInputValue(alias as HTMLInputElement, 'kind-local')
      setInputValue(namespace as HTMLInputElement, 'ps-jobs')
      setInputValue(image as HTMLInputElement, 'busybox:1.36')
    })

    const save = form?.querySelector<HTMLButtonElement>('[data-slot="external-endpoint-save"]')
    await act(async () => {
      save?.click()
      await Promise.resolve()
    })

    expect(captured).toEqual({
      kind: 'k8s',
      alias: 'kind-local',
      credentialId: '',
      baseUrl: 'ps-jobs',
      image: 'busybox:1.36'
    })
  })
})
