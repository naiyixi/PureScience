/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 */
import {
  Component,
  memo,
  useEffect,
  useMemo,
  useState,
  type ErrorInfo,
  type ReactNode
} from 'react'
import { code } from '@streamdown/code'
import { cjk } from '@streamdown/cjk'
import { useLanguage } from '@/i18n'
import { createMathPlugin } from '@streamdown/math'
import { Streamdown, type Components, type DiagramPlugin, type LinkSafetyConfig } from 'streamdown'
import 'katex/dist/katex.min.css'

// Installed here rather than in main.tsx: this module only loads where markdown renders (workspace,
// settings), so the markdown/highlight/katex stack stays out of the bundle the home shell must parse
// before it answers. Installing at import time still beats the first render, because the chunk that
// imports this module is the chunk that renders with it.
import { installStreamdown } from './install-streamdown'

// Module load is also how node-environment tests import this file (via MarkdownPreview), and there is no
// document there — installStreamdown wires listeners on document at import time.
if (typeof document !== 'undefined') installStreamdown()

import { AGENT_ALLOWED_TAGS, AGENT_CONTROLS } from './streamdown-config'
import { LinkSafetyModal } from './LinkSafetyModal'
import { RemoteMediaImage } from './RemoteMediaImage'
import { SourceLink } from './SourceLink'
import { normalizeAgentMarkdown } from './normalize-agent-markdown'
import { cn } from '@/lib/utils'
import { countMarkdownRender } from '@/lib/perf/render-counter'

type AgentMarkdownProps = {
  content: string
  isAnimating?: boolean
  allowMedia?: boolean
  sessionLinks?: boolean
}

// Session links keep the legacy export name so existing callers and tests keep working; the
// implementation is the source-link renderer (in-app preview for HTTPS, safety modal otherwise).
const SessionMessageLink = SourceLink

// Every agent-rendered image goes through the hold-and-ask renderer: a remote source must not disclose
// the reader to a third-party host just because a message mentioned it. Session links add the source
// renderer on top, which is what the default-callers test below pins.
const agentMediaComponents = { img: RemoteMediaImage } satisfies Components
const sessionLinkComponents = { a: SourceLink, img: RemoteMediaImage } satisfies Components

// Import previews render untrusted Markdown. Removing every element that can initiate a media fetch
// prevents opening a candidate from disclosing viewer activity to an external host. `use` is
// included because an SVG use element may reference a remote document.
const NETWORK_FETCHING_MEDIA_ELEMENTS = [
  'img',
  'video',
  'audio',
  'source',
  'track',
  'iframe',
  'object',
  'embed',
  'use'
] as const

type AgentMarkdownErrorBoundaryProps = {
  content: string
  children: ReactNode
}

type AgentMarkdownErrorBoundaryState = {
  content: string
  hasError: boolean
}

type MermaidErrorPanelProps = {
  chart: string
  error: string
  retry: () => void
}

const MermaidErrorPanel = ({ chart, error, retry }: MermaidErrorPanelProps): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <div className="my-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] leading-5 text-amber-950 dark:border-amber-800/50 dark:bg-amber-950/20 dark:text-amber-100">
      <p className="font-medium">{t('home.mermaidNotRendered')}</p>
      <p className="mt-1 text-[12px] text-amber-900/90 dark:text-amber-200/90">{error}</p>
      <p className="mt-2 text-[12px] text-amber-800/80 dark:text-amber-300/80">
        Common causes: an xychart is missing the{' '}
        <code className="rounded bg-amber-100/80 px-1 dark:bg-amber-900/50">title</code> keyword,
        axis labels are not quoted, or{' '}
        <code className="rounded bg-amber-100/80 px-1 dark:bg-amber-900/50">y-axis</code> or{' '}
        <code className="rounded bg-amber-100/80 px-1 dark:bg-amber-900/50">bar/line</code> data
        rows are missing.
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer text-[12px] text-amber-900/90 dark:text-amber-200/90">
          {t('home.viewSource')}
        </summary>
        <pre className="mt-2 max-h-40 overflow-auto rounded-md border border-amber-200/80 bg-white/70 p-2 font-mono text-[11px] leading-relaxed text-[#1a1a1a] dark:border-amber-800/40 dark:bg-amber-950/40 dark:text-amber-100">
          {chart}
        </pre>
      </details>
      <button
        type="button"
        className="mt-2 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[12px] text-amber-950 hover:bg-amber-100/80 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-900/40"
        onClick={retry}
      >
        {t('common.retry')}
      </button>
    </div>
  )
}

const math = createMathPlugin({ singleDollarTextMath: true })

// The mermaid plugin drags the diagram renderers (mermaid + d3 + layout engines, ~1.5 MB) into whatever
// chunk imports this module, and this module is on the first-paint path for every message. Almost no
// message has a diagram, so it loads after mount instead: until it arrives a mermaid block renders
// through the existing fallback, then the plugin is swapped in. Both plugin maps are module constants so
// a re-render never hands Streamdown a new object identity for no reason.
const basePlugins = { code, math, cjk } as const
type MermaidPlugin = DiagramPlugin
let mermaidPlugin: MermaidPlugin | undefined
let mermaidLoad: Promise<MermaidPlugin> | undefined
let pluginsWithMermaid: (typeof basePlugins & { mermaid: MermaidPlugin }) | undefined

const loadMermaid = (): Promise<MermaidPlugin> =>
  (mermaidLoad ??= import('@streamdown/mermaid').then((module) => {
    mermaidPlugin = module.mermaid
    return module.mermaid
  }))

const pluginsWithMermaidNow = (): typeof basePlugins & { mermaid: MermaidPlugin } =>
  (pluginsWithMermaid ??= { ...basePlugins, mermaid: mermaidPlugin as MermaidPlugin })
const mermaidOptions = {
  config: { theme: 'default' as const },
  errorComponent: MermaidErrorPanel
}

const agentLinkSafety: LinkSafetyConfig = {
  enabled: true,
  renderModal: (props) => <LinkSafetyModal {...props} />
}

// Contains rich-renderer failures to one message and preserves its source as readable plain text.
class AgentMarkdownErrorBoundary extends Component<
  AgentMarkdownErrorBoundaryProps,
  AgentMarkdownErrorBoundaryState
> {
  state: AgentMarkdownErrorBoundaryState = {
    content: this.props.content,
    hasError: false
  }

  static getDerivedStateFromProps(
    props: AgentMarkdownErrorBoundaryProps,
    state: AgentMarkdownErrorBoundaryState
  ): AgentMarkdownErrorBoundaryState | null {
    if (props.content === state.content) return null

    // A changed message gets a fresh rich-render attempt instead of inheriting the previous failure.
    return { content: props.content, hasError: false }
  }

  static getDerivedStateFromError(): Partial<AgentMarkdownErrorBoundaryState> {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('Failed to render rich Markdown; showing plain text fallback.', error, errorInfo)
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <pre
          data-agent-markdown-fallback=""
          className="agent-markdown-root m-0 max-w-full min-w-0 whitespace-pre-wrap break-words font-sans text-inherit"
        >
          {this.props.content}
        </pre>
      )
    }

    return this.props.children
  }
}

// Renders agent markdown with Streamdown tuned for incremental AI output.
const RichAgentMarkdown = memo(
  ({
    content,
    isAnimating = false,
    allowMedia = true,
    sessionLinks = false
  }: AgentMarkdownProps): React.JSX.Element => {
    // No-op unless a perf spec installed the bucket (see lib/perf/render-counter).
    countMarkdownRender(content.length)
    const renderedContent = useMemo(() => normalizeAgentMarkdown(content), [content])
    // Starts false on purpose: the first paint must not wait for the diagram renderers. If a previous
    // mount already loaded them the module-level cache makes this true immediately.
    const [hasMermaid, setHasMermaid] = useState(mermaidPlugin !== undefined)
    useEffect(() => {
      if (hasMermaid) return
      let cancelled = false
      void loadMermaid().then(() => {
        if (!cancelled) setHasMermaid(true)
      })
      return () => {
        cancelled = true
      }
    }, [hasMermaid])
    const plugins = hasMermaid ? pluginsWithMermaidNow() : basePlugins

    return (
      <div
        className={cn(
          'agent-markdown-root max-w-full min-w-0',
          isAnimating && 'agent-markdown-streaming'
        )}
      >
        <Streamdown
          className="agent-markdown prose prose-sm prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-headings:my-2"
          plugins={plugins}
          controls={AGENT_CONTROLS}
          linkSafety={agentLinkSafety}
          components={sessionLinks ? sessionLinkComponents : agentMediaComponents}
          dir="auto"
          mode={isAnimating ? 'streaming' : 'static'}
          isAnimating={isAnimating}
          animated={false}
          parseIncompleteMarkdown={isAnimating}
          normalizeHtmlIndentation={!isAnimating}
          allowedTags={AGENT_ALLOWED_TAGS}
          disallowedElements={allowMedia ? undefined : NETWORK_FETCHING_MEDIA_ELEMENTS}
          shikiTheme={['github-light', 'github-light']}
          mermaid={mermaidOptions}
        >
          {renderedContent}
        </Streamdown>
      </div>
    )
  }
)

RichAgentMarkdown.displayName = 'RichAgentMarkdown'

// Keeps renderer-specific failures from unmounting the surrounding workspace.
const AgentMarkdown = memo(
  ({
    content,
    isAnimating = false,
    allowMedia = true,
    sessionLinks = false
  }: AgentMarkdownProps): React.JSX.Element => (
    <AgentMarkdownErrorBoundary content={content}>
      <RichAgentMarkdown
        content={content}
        isAnimating={isAnimating}
        allowMedia={allowMedia}
        sessionLinks={sessionLinks}
      />
    </AgentMarkdownErrorBoundary>
  )
)

AgentMarkdown.displayName = 'AgentMarkdown'

export { AgentMarkdown, SessionMessageLink }
