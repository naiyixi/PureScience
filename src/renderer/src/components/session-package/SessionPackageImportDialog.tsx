import { FileUp } from 'lucide-react'
import { useState } from 'react'

import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import {
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { useLanguage } from '@/i18n'
import type {
  SessionPackageEvidenceLanding,
  SessionPackageImportPreview
} from '../../../../shared/session-package-import'

// Every refusal has a sentence in the reader's language; an unknown code is shown as itself rather than
// swallowed into a generic apology.
const REFUSAL_KEYS = {
  'not-a-package': 'sessions.packageImport.refusal.not-a-package',
  'manifest-invalid': 'sessions.packageImport.refusal.manifest-invalid',
  'unsupported-format-version': 'sessions.packageImport.refusal.unsupported-format-version',
  'required-evidence-missing': 'sessions.packageImport.refusal.required-evidence-missing',
  'entry-path-unsafe': 'sessions.packageImport.refusal.entry-path-unsafe',
  'entry-count-exceeded': 'sessions.packageImport.refusal.entry-count-exceeded',
  'entry-too-large': 'sessions.packageImport.refusal.entry-too-large',
  'package-too-large': 'sessions.packageImport.refusal.package-too-large',
  'not-confirmed': 'sessions.packageImport.refusal.not-confirmed',
  'no-target-project': 'sessions.packageImport.refusal.no-target-project',
  'write-failed': 'sessions.packageImport.refusal.write-failed'
} as const

type SessionPackageImportDialogProps = {
  open: boolean
  /**
   * The project an imported session lands in. Chosen by the caller — the package never picks its own
   * destination, and the session gets a new identity on arrival.
   */
  targetProjectId: string
  onClose: () => void
  onImported?: (sessionId: string) => void
}

// Two steps on purpose: a preview reads the package and shows what it holds (counts, the sender's own
// provenance claim, the reasons anything was left out), and only an explicit second action writes it.
// The read-only posture is stated before the user commits, not discovered afterwards.
/**
 * One line for the record-vs-bytes verdict. `intact` is stated as a match; `changed` and `unverifiable`
 * each name what went wrong rather than degrading to a generic failure — the reader has to know which of
 * the two it is before deciding whether to import anyway.
 */
type Translate = ReturnType<typeof useLanguage>['t']

/**
 * 作者侧那一行。三态各自成句，不合并成「已验证/未验证」两句：
 * 未签名说明没走这一步（处分：照常读，但作者未知），签名不成立说明被改过（处分：不引用）。
 * 把两者说成同一句，读者就无从判断该怀疑谁。
 */
const signatureLabel = (
  signature: NonNullable<SessionPackageImportPreview['signature']>,
  t: Translate
): string => {
  if (signature.status === 'valid') {
    const signer = signature.signerIdentifier
      ? `${signature.signerName} <${signature.signerIdentifier}>`
      : (signature.signerName ?? '')
    return t('sessions.packageImport.signatureValid')
      .replace('{signer}', signer)
      .replace('{signedAt}', signature.signedAt ?? '')
  }
  if (signature.status === 'invalid') {
    return t('sessions.packageImport.signatureInvalid').replace('{reason}', signature.reason ?? '')
  }
  return t('sessions.packageImport.signatureUnsigned')
}

const integrityLabel = (report: SessionPackageImportPreview['integrity'], t: Translate): string => {
  const files = String(report?.files.length ?? 0)
  const reasons = (report?.reasons ?? []).join('; ')
  if (report?.verdict === 'intact') {
    return t('sessions.packageImport.integrityIntact').replace('{files}', files)
  }
  if (report?.verdict === 'changed') {
    return t('sessions.packageImport.integrityChanged').replace('{reasons}', reasons)
  }
  return t('sessions.packageImport.integrityUnchecked').replace('{reasons}', reasons)
}

const SessionPackageImportDialog = ({
  open,
  targetProjectId,
  onClose,
  onImported
}: SessionPackageImportDialogProps): React.JSX.Element | null => {
  const { t } = useLanguage()
  const [preview, setPreview] = useState<SessionPackageImportPreview | undefined>(undefined)
  const [busy, setBusy] = useState<'idle' | 'previewing' | 'importing'>('idle')
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const [importedSessionId, setImportedSessionId] = useState<string | undefined>(undefined)
  const [landed, setLanded] = useState<SessionPackageEvidenceLanding | undefined>(undefined)

  // 钩子必须在任何提前返回之前调用：面板只在打开时挂载，但 React 的规则不看这一点。
  const focusRestore = useDialogFocusRestore(true)

  if (!open) return null

  const handlePick = async (): Promise<void> => {
    setBusy('previewing')
    setRefusal(undefined)
    setImportedSessionId(undefined)
    setLanded(undefined)
    setPreview(undefined)
    const result = await window.api.sessions.previewPackage({})
    setBusy('idle')
    // A closed picker is not a refused package, so nothing is reported as one.
    if (!result) return
    setPreview(result)
    if (!result.accepted) setRefusal(result.reason ?? 'not-a-package')
  }

  // `acceptInvalidSignature` 只在「用户点了那个明确的按钮」时为 true：默认调用不传，服务端就会拒。
  const handleImport = async (acceptInvalidSignature = false): Promise<void> => {
    const packagePath = preview?.packagePath
    if (!preview?.accepted || !packagePath) return
    setBusy('importing')
    setRefusal(undefined)
    setLanded(undefined)
    const result = await window.api.sessions.importPackage({
      packagePath,
      confirm: { targetProjectId, acceptInvalidSignature }
    })
    setBusy('idle')
    if (!result.ok) {
      setRefusal(result.reason)
      return
    }
    setImportedSessionId(result.sessionId)
    setLanded(result.landed)
    onImported?.(result.sessionId)
  }

  const refusalLabel = (reason: string): string => {
    const key = REFUSAL_KEYS[reason as keyof typeof REFUSAL_KEYS]
    return key ? t(key) : reason
  }

  const described = preview?.accepted ? preview.described : undefined

  return (
    // 这个面板一直是手写的浮层：读屏软件拿不到「对话框」这个语义，焦点也不会被关在里面，Escape 也不关。
    // 导出面板用的是共享外壳，导入面板不是 —— 两个同类面板不该有两种无障碍契约。改成同一个外壳之后，
    // 焦点陷阱、关闭后的焦点归位、Escape 都由外壳负责，这里只留下「正在读包时不关」这一条产品规则。
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && busy === 'idle') onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlayClassName} />
        <Dialog.Content
          // Radix 在这里不自己写 aria-modal（它靠焦点守卫），但对读屏软件来说这个面板确实把页面挡住了，
          // 所以显式声明：外壳负责陷阱与归位，语义由这里补上。
          aria-modal="true"
          className={dialogPanelClassName('w-full max-w-lg')}
          // 这个面板没有 Trigger（由菜单命令打开），关闭后焦点得靠这个钩子回到打开它的控件。
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <Dialog.Title className={dialogTitleClassName}>
            {t('sessions.packageImport.title')}
          </Dialog.Title>
          <Dialog.Description className={dialogDescriptionClassName}>
            {t('sessions.packageImport.readOnly')}
          </Dialog.Description>

          <div className="mt-3 flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy !== 'idle'}
              onClick={() => void handlePick()}
            >
              <FileUp className="size-4" aria-hidden="true" />
              {t('sessions.packageImport.pickFile')}
            </Button>
          </div>

          {described ? (
            <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-sm">{described.session.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('sessions.packageImport.contains')
                  .replace('{messages}', String(described.counts.messages))
                  .replace('{citations}', String(described.counts.citations))
                  .replace('{findings}', String(described.counts.reviewFindings))
                  .replace('{verifications}', String(described.counts.verificationRecords))
                  .replace('{files}', String(described.counts.files))}
              </p>
              <p className="mt-2 text-xs">{t('sessions.packageImport.sourceParty')}</p>
              {described.toolReadings ? (
                <p role="status" data-testid="package-tool-readings" className="mt-2 text-xs">
                  {described.toolReadings.state === 'included'
                    ? t('sessions.packageImport.toolReadings')
                        .replace('{rows}', String(described.toolReadings.rows))
                        .replace('{unnamed}', String(described.toolReadings.unnamed))
                    : described.toolReadings.state === 'absent:no-tool-calls'
                      ? t('sessions.packageImport.toolReadingsNone')
                      : t('sessions.packageImport.toolReadingsNotCarried')}
                </p>
              ) : null}
              {described.notes.length > 0 ? (
                <ul className="mt-2 list-disc pl-4 text-xs text-muted-foreground">
                  {described.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}

              {/* The package's own record, checked against the bytes it arrived with. Shown because an
                import that quietly took a patched package would be worse than one that refused it. */}
              {/* 作者侧，与字节侧并列：一份包可以字节完好却出自他人之手，也可以签名有效而文件被换。
                两个结论分别给出，读者才不会把其中一个当成另一个。 */}
              {preview?.signature ? (
                <p
                  role="status"
                  data-testid="package-signature"
                  className={
                    preview.signature.status === 'valid'
                      ? 'mt-2 text-xs text-muted-foreground'
                      : preview.signature.status === 'invalid'
                        ? 'mt-2 text-xs font-medium text-destructive'
                        : 'mt-2 text-xs text-muted-foreground'
                  }
                >
                  {signatureLabel(preview.signature, t)}
                </p>
              ) : null}

              {preview?.signature?.status === 'invalid' ? (
                <p
                  role="alert"
                  data-testid="package-signature-warning"
                  className="mt-2 text-xs font-medium text-destructive"
                >
                  {t('sessions.packageImport.invalidSignatureWarning')}
                </p>
              ) : null}

              {preview?.integrity ? (
                <p
                  role="status"
                  data-testid="package-integrity"
                  className={
                    preview.integrity.verdict === 'intact'
                      ? 'mt-2 text-xs text-muted-foreground'
                      : 'mt-2 text-xs font-medium text-destructive'
                  }
                >
                  {integrityLabel(preview.integrity, t)}
                </p>
              ) : null}
            </div>
          ) : null}

          {refusal ? (
            <p className="mt-3 text-xs" role="alert">
              {t('sessions.packageImport.refused').replace('{reason}', refusalLabel(refusal))}
            </p>
          ) : null}

          {importedSessionId ? (
            <p className="mt-3 text-xs text-muted-foreground" role="status" data-testid="package-imported-id">
              {importedSessionId}
            </p>
          ) : null}

          {/* What the package's evidence became here. A package can carry a row this machine will not
            land (a citation key the target project already uses, a block that is not in the transcript
            it arrived with), and the reader has to be able to tell that from a row that is simply not
            there — so the count that landed and the named refusals are both on screen. */}
          {landed ? (
            <div className="mt-2 text-xs text-muted-foreground" data-testid="package-landed">
              <p>
                {t('sessions.packageImport.landed')
                  .replace('{citations}', String(landed.citations))
                  .replace('{reviews}', String(landed.reviews))
                  .replace('{findings}', String(landed.reviewFindings))
                  .replace('{verifications}', String(landed.verificationRecords))}
              </p>
              {landed.skipped.length > 0 ? (
                <>
                  <p className="mt-1">
                    {t('sessions.packageImport.landedSkipped').replace(
                      '{count}',
                      String(landed.skipped.length)
                    )}
                  </p>
                  <ul className="mt-1 list-disc pl-4">
                    {landed.skipped.map((skip, index) => (
                      <li key={`${skip.kind}:${skip.id ?? index}:${skip.reason}`}>
                        {`${skip.kind}${skip.id ? ` ${skip.id}` : ''} — ${skip.reason}`}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('sessions.packageImport.cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy !== 'idle' || !preview?.accepted || !preview.packagePath}
              onClick={() => void handleImport()}
            >
              {t('sessions.packageImport.confirm')}
            </Button>
            {/* 签名不成立时给第二条路：收包的人可能明知如此仍要把它当未验证材料读。它单独一个按钮、
                单独一句警告，不把「我确认过这是未验证的」混进主按钮里。 */}
            {preview?.signature?.status === 'invalid' ? (
              <Button
                type="button"
                variant="destructive"
                disabled={busy !== 'idle' || !preview.accepted || !preview.packagePath}
                onClick={() => void handleImport(true)}
                data-testid="package-import-unverified"
              >
                {t('sessions.packageImport.confirmUnverified')}
              </Button>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export { SessionPackageImportDialog }
