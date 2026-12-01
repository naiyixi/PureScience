import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

import { HighlightedCodeLines } from './HighlightedCodeLines'
import { canCopyText, copyText } from '@/lib/copy-text'
import { useLanguage } from '@/i18n'

const NotebookCodeBlock = ({
  code,
  language,
  highlightLine
}: {
  code: string
  language?: string
  highlightLine?: number
}): React.JSX.Element => {
  const [copied, setCopied] = useState(false)
  const { t } = useLanguage()

  const copyCode = (): void => {
    if (!canCopyText()) return

    void copyText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="group relative w-full bg-bg-200">
      <button
        type="button"
        className="absolute right-2 top-2 z-10 rounded bg-bg-300/80 p-1.5 text-text-300 opacity-60 backdrop-blur-sm transition-[background-color,color,opacity] duration-150 hover:bg-bg-300 hover:text-text-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:bg-bg-300 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none group-hover:opacity-100"
        aria-label={copied ? t('a11y.copied') : t('a11y.copyToClipboard')}
        disabled={!canCopyText()}
        onClick={copyCode}
      >
        {copied ? (
          <Check className="size-3.5" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
      </button>
      {/* A scroll container that only answers the wheel/trackpad leaves keyboard and screen-reader users
          unable to reach code past the fold; axe flags exactly that as `scrollable-region-focusable`.
          Making it a focusable, named region fixes it, and the ring shows a sighted keyboard user where
          focus went. */}
      <div
        className="overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        tabIndex={0}
        role="region"
        aria-label={t('a11y.scrollableCode')}
      >
        <pre className="m-0 w-max min-w-full p-4 font-mono text-[13px] leading-[1.5]">
          <code>
            <HighlightedCodeLines
              code={code}
              language={language}
              highlightLine={highlightLine}
              rowClassName="flex min-w-max"
              lineNumberClassName="inline-block pr-4"
              contentClassName="min-w-0 flex-1 whitespace-pre break-normal"
            />
          </code>
        </pre>
      </div>
    </div>
  )
}

export { NotebookCodeBlock }
