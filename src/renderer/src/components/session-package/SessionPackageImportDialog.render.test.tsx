// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SessionPackageImportDialog } from './SessionPackageImportDialog'

let container: HTMLDivElement
let root: Root
const previewPackage = vi.fn()
const importPackage = vi.fn()
const onImported = vi.fn()
const onClose = vi.fn()

const acceptedPreview = {
  accepted: true,
  packagePath: '/tmp/mpro.science',
  described: {
    formatVersion: 1,
    mode: 'full',
    session: { id: 'source-session', title: 'Mpro 模拟', projectId: 'source-project' },
    appVersion: '1.59.0',
    exportedAt: '2026-09-15T00:00:00.000Z',
    counts: { messages: 47, citations: 2, reviewFindings: 6, verificationRecords: 0, files: 31 },
    assertion: { origin: 'source-party', locallyVerified: false },
    notes: ['environment-lock-unavailable']
  }
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  ;(window as unknown as { api: unknown }).api = { sessions: { previewPackage, importPackage } }
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.clearAllMocks()
})

const render = (targetProjectId = 'target-project'): void => {
  act(() => {
    root.render(
      <SessionPackageImportDialog
        open
        targetProjectId={targetProjectId}
        onClose={onClose}
        onImported={onImported}
      />
    )
  })
}

const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find((element) =>
    element.textContent?.includes(label)
  )
  if (!found) throw new Error(`no button matching ${label}`)
  return found as HTMLButtonElement
}

const click = async (label: string): Promise<void> => {
  await act(async () => {
    button(label).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await settle()
}

describe('session package import dialog', () => {
  it('is a modal dialog to assistive tech, labelled by its own title, and Escape closes it', async () => {
    previewPackage.mockResolvedValue(acceptedPreview)
    render()

    // 共享外壳负责这些语义；这里断言它们真的到了 DOM 上，而不是假设 Radix 一定帮我们做了。
    const panel = document.body.querySelector('[role="dialog"]')
    expect(panel?.getAttribute('aria-modal')).toBe('true')
    const labelledBy = panel?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(document.getElementById(labelledBy ?? '')?.textContent).toBeTruthy()

    await act(async () => {
      panel?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('states the read-only posture before anything is imported', () => {
    render()
    const text = document.body.textContent ?? ''
    expect(text).toMatch(/read-only|只读/)
    // Nothing was imported by simply opening the dialog.
    expect(importPackage).not.toHaveBeenCalled()
    expect(previewPackage).not.toHaveBeenCalled()
  })

  it('previews, then imports the very file the preview described', async () => {
    previewPackage.mockResolvedValue(acceptedPreview)
    importPackage.mockResolvedValue({
      ok: true,
      sessionId: 'imported-session',
      posture: {
        readOnly: true,
        executeAllowed: false,
        continueAllowed: false,
        verificationLabel: 'source-party'
      },
      notes: []
    })
    render('target-project')

    await click('Choose a package')
    expect(previewPackage).toHaveBeenCalledTimes(1)
    const previewed = document.body.textContent ?? ''
    expect(previewed).toContain('Mpro 模拟')
    expect(previewed).toContain('47')
    expect(previewed).toMatch(/source party|来源方|sender/)
    expect(previewed).toContain('environment-lock-unavailable')

    await click('Import')
    expect(importPackage).toHaveBeenCalledWith({
      packagePath: '/tmp/mpro.science',
      confirm: { targetProjectId: 'target-project', acceptInvalidSignature: false }
    })
    expect(onImported).toHaveBeenCalledWith('imported-session')
    expect(document.body.textContent).toContain('imported-session')
  })

  it('names who signed the package, next to the bytes check', async () => {
    previewPackage.mockResolvedValue({
      ...acceptedPreview,
      integrity: {
        mode: 'record-integrity',
        verdict: 'intact',
        origin: 'source-party',
        files: [],
        reasons: []
      },
      signature: {
        status: 'valid',
        signerName: 'Able',
        signerIdentifier: 'able@lab.example',
        signedAt: '2026-09-15T00:01:00.000Z',
        keyId: 'a'.repeat(32)
      }
    })
    render()

    await click('Choose a package')

    const row = document.body.querySelector('[data-testid="package-signature"]')
    expect(row?.textContent).toContain('Able')
    expect(row?.textContent).toContain('able@lab.example')
    // 字节侧与作者侧是两行：一份包可以字节完好却出自他人之手。
    expect(document.body.querySelector('[data-testid="package-integrity"]')).not.toBeNull()
  })

  it('says an unsigned package is unsigned rather than passing it off as verified', async () => {
    previewPackage.mockResolvedValue({ ...acceptedPreview, signature: { status: 'unsigned' } })
    render()

    await click('Choose a package')

    const row = document.body.querySelector('[data-testid="package-signature"]')
    expect(row?.textContent ?? '').toMatch(/No signature|未签名|未簽名/)
  })

  it('shows a broken signature as broken, with the reason the verifier gave', async () => {
    previewPackage.mockResolvedValue({
      ...acceptedPreview,
      signature: {
        status: 'invalid',
        reason: 'payload-changed',
        detail: 'the manifest is not the one signed'
      }
    })
    render()

    await click('Choose a package')

    const row = document.body.querySelector('[data-testid="package-signature"]')
    expect(row?.textContent).toContain('payload-changed')
    expect(row?.className).toContain('text-destructive')
  })

  it('offers the unverified import as its own button, and only an explicit click passes the flag', async () => {
    previewPackage.mockResolvedValue({
      ...acceptedPreview,
      signature: { status: 'invalid', reason: 'payload-changed' }
    })
    importPackage.mockResolvedValue({ ok: false, reason: 'signature-invalid' })
    render()

    await click('Choose a package')

    // 警告在线，独立按钮也在：默认路径不替用户做这个决定。
    expect(document.body.querySelector('[data-testid="package-signature-warning"]')).not.toBeNull()
    const unverified = document.body.querySelector('[data-testid="package-import-unverified"]')
    expect(unverified).not.toBeNull()

    await click('Import')
    expect(importPackage).toHaveBeenLastCalledWith({
      packagePath: acceptedPreview.packagePath,
      confirm: { targetProjectId: expect.anything(), acceptInvalidSignature: false }
    })

    if (!(unverified instanceof HTMLElement)) throw new Error('missing unverified button')
    await act(async () => {
      unverified.click()
      await Promise.resolve()
    })
    expect(importPackage).toHaveBeenLastCalledWith({
      packagePath: acceptedPreview.packagePath,
      confirm: { targetProjectId: expect.anything(), acceptInvalidSignature: true }
    })
  })

  it('shows what the package’s evidence became here, and names the rows that did not land', async () => {
    previewPackage.mockResolvedValue(acceptedPreview)
    importPackage.mockResolvedValue({
      ok: true,
      sessionId: 'imported-session',
      posture: {
        readOnly: true,
        executeAllowed: false,
        continueAllowed: false,
        verificationLabel: 'source-party'
      },
      notes: [],
      landed: {
        citations: 2,
        reviews: 1,
        reviewFindings: 6,
        verificationRecords: 0,
        skipped: [{ kind: 'citations', reason: 'reference-key-taken', id: 'Zhang2023' }]
      }
    })
    render()

    await click('Choose a package')
    await click('Import')

    const landed = document.body.querySelector('[data-testid="package-landed"]')?.textContent ?? ''
    // The counts that landed are on screen (2 citations, 6 findings) rather than the package's own claim.
    expect(landed).toContain('2')
    expect(landed).toContain('6')
    // A row that did not land is named with its identity and reason — not folded into a generic message.
    expect(landed).toContain('Zhang2023')
    expect(landed).toContain('reference-key-taken')
  })

  it('reports a refused package by name and imports nothing', async () => {
    previewPackage.mockResolvedValue({ accepted: false, reason: 'required-evidence-missing' })
    render()

    await click('Choose a package')
    const alertText = document.body.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toMatch(/missing evidence|必需证据/)
    expect(button('Import').disabled).toBe(true)
    await click('Import')
    expect(importPackage).not.toHaveBeenCalled()
  })

  it('treats a closed picker as no choice at all, not as a refusal', async () => {
    previewPackage.mockResolvedValue(null)
    render()

    await click('Choose a package')
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/cannot be imported|不能导入/)
    expect(button('Import').disabled).toBe(true)
  })

  it('shows why an import was refused even after an accepted preview', async () => {
    previewPackage.mockResolvedValue(acceptedPreview)
    importPackage.mockResolvedValue({ ok: false, reason: 'write-failed' })
    render()

    await click('Choose a package')
    await click('Import')
    const alertText = document.body.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toMatch(/Writing failed|写入失败|write-failed/)
    expect(onImported).not.toHaveBeenCalled()
  })
})
