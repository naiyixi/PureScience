import { Dialog } from 'radix-ui'
import { AlertTriangle, LoaderCircle, Sparkles, X } from 'lucide-react'
import { useState } from 'react'

import { useLanguage } from '@/i18n'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { Button } from '@/components/ui/button'
import {
  dialogCloseButtonClassName,
  dialogDescriptionClassName,
  dialogFooterClassName,
  dialogHeaderClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type GenerateImageDialogProps = {
  open: boolean
  // The session whose Artifact lineage receives the generated image. Absent means no session is open.
  projectId?: string
  sessionId?: string
  onOpenChange: (open: boolean) => void
}

// The electron invoke rejection arrives as "Error invoking remote method 'artifacts:generate-image':
// Error: <message>"; the reader wants only <message>.
const readableError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error)
  return (
    raw.replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '').trim() ||
    raw.trim()
  )
}

// Explicit "Generate image" entry from the composer's + menu: posts the prompt to the configured
// provider through `artifacts.generateImage` and stores the result as a new Artifact Version of the
// active session. No agent turn is involved.
const GenerateImageDialog = ({
  open,
  projectId,
  sessionId,
  onOpenChange
}: GenerateImageDialogProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [prompt, setPrompt] = useState('')
  const [filename, setFilename] = useState('')
  const [size, setSize] = useState('')
  const [model, setModel] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const hasSession = Boolean(projectId && sessionId)
  const canSubmit = hasSession && prompt.trim().length > 0 && !submitting

  // The caller remounts this dialog for each opening (ConversationPanel keys it on an open epoch), so
  // a previous error or success line never survives into the next attempt.

  const handleOpenChange = (nextOpen: boolean): void => {
    if (submitting) return
    onOpenChange(nextOpen)
  }

  const handleSubmit = async (): Promise<void> => {
    const trimmedPrompt = prompt.trim()
    if (!canSubmit || !projectId || !sessionId || !trimmedPrompt) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await window.api.artifacts.generateImage({
        projectId,
        sessionId,
        prompt: trimmedPrompt,
        ...(filename.trim() ? { filename: filename.trim() } : {}),
        ...(size.trim() ? { size: size.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {})
      })
      const names = result.images.map((image) => image.filename).join(', ')
      setSuccess(t('ws.generateImageDone', { file: names }))
      onOpenChange(false)
    } catch (caught) {
      setError(readableError(caught) || t('ws.generateImageFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  // Opened from page state rather than a Dialog.Trigger, so the restore has to be explicit:
  // without it closing this dialog drops a keyboard user onto <body>.
  const focusRestore = useDialogFocusRestore(open)

  return (
    <>
      <Dialog.Root open={open} onOpenChange={handleOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className={dialogOverlayClassName} />
          <Dialog.Content
            data-testid="generate-image-dialog"
            onOpenAutoFocus={focusRestore.onOpenAutoFocus}
            onCloseAutoFocus={focusRestore.onCloseAutoFocus}
            className={dialogPanelClassName(
              'flex max-h-[min(720px,calc(100vh-2rem))] w-[min(560px,calc(100vw-2rem))] flex-col'
            )}
          >
            <div className={dialogHeaderClassName}>
              <div className="min-w-0">
                <Dialog.Title className={dialogTitleClassName}>
                  {t('ws.generateImageTitle')}
                </Dialog.Title>
                <Dialog.Description className={dialogDescriptionClassName}>
                  {t('ws.generateImageHint')}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className={dialogCloseButtonClassName}
                  aria-label={t('common.close')}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </Dialog.Close>
            </div>

            <div className="mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
              {!hasSession ? (
                <p className="text-xs text-warning-900">{t('ws.generateImageNeedsSession')}</p>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="generate-image-prompt"
                  className="text-xs font-medium text-text-100"
                >
                  {t('ws.generateImagePrompt')}
                </label>
                <Textarea
                  id="generate-image-prompt"
                  data-testid="generate-image-prompt"
                  className="min-h-24 resize-none text-[13px]"
                  placeholder={t('ws.generateImagePromptPlaceholder')}
                  value={prompt}
                  disabled={submitting}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="generate-image-filename"
                  className="text-xs font-medium text-text-100"
                >
                  {t('ws.generateImageFilename')}
                </label>
                <Input
                  id="generate-image-filename"
                  data-testid="generate-image-filename"
                  placeholder={t('ws.generateImageFilenamePlaceholder')}
                  value={filename}
                  disabled={submitting}
                  onChange={(event) => setFilename(event.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="generate-image-size"
                    className="text-xs font-medium text-text-100"
                  >
                    {t('ws.generateImageSize')}
                  </label>
                  <Input
                    id="generate-image-size"
                    data-testid="generate-image-size"
                    placeholder={t('ws.generateImageSizePlaceholder')}
                    value={size}
                    disabled={submitting}
                    onChange={(event) => setSize(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="generate-image-model"
                    className="text-xs font-medium text-text-100"
                  >
                    {t('ws.generateImageModel')}
                  </label>
                  <Input
                    id="generate-image-model"
                    data-testid="generate-image-model"
                    placeholder={t('ws.generateImageModelPlaceholder')}
                    value={model}
                    disabled={submitting}
                    onChange={(event) => setModel(event.target.value)}
                  />
                </div>
              </div>
              <p className="text-[11px] leading-4 text-text-300">
                {t('ws.generateImageModelHint')}
              </p>

              {error ? (
                <p
                  data-testid="generate-image-error"
                  role="alert"
                  className="flex items-start gap-1.5 text-xs text-danger-000"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{error}</span>
                </p>
              ) : null}
            </div>

            <div className={dialogFooterClassName}>
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => handleOpenChange(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                data-testid="generate-image-submit"
                disabled={!canSubmit}
                onClick={() => void handleSubmit()}
              >
                {submitting ? (
                  <LoaderCircle
                    className="mr-1.5 size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Sparkles className="mr-1.5 size-4" aria-hidden="true" />
                )}
                {submitting ? t('ws.generateImageWorking') : t('ws.generateImageSubmit')}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {success ? (
        <p
          data-testid="generate-image-success"
          role="status"
          className="px-2 text-xs text-text-100"
        >
          {success}
        </p>
      ) : null}
    </>
  )
}

export { GenerateImageDialog }
