// Evidence Ledger summarizer for the built-in runtime's long-session compaction (PB-4).
//
// One narrow chat call through the same provider the turn uses, asked to merge the turns that are about to
// be folded into the four fixed Evidence Ledger sections. The compactor validates the sections and owns the
// deadline; this file only builds the prompt and streams the reply. Every failure path returns '' so the
// compactor falls back to its deterministic receipt instead of failing the turn — a ledger is an
// optimisation for long sessions, never a dependency of the turn loop.

import { CancellationToken } from '../agent-runtime/cancellation'
import {
  EVIDENCE_LEDGER_SECTIONS,
  EVIDENCE_LEDGER_TITLE,
  type TranscriptEntry
} from '../agent-runtime/compaction'
import { OpenAiCompatibleProvider } from '../agent-runtime/openai-provider'

// Matches `settingsService.resolveAuxiliaryChatTarget()` structurally; the key field is `key` there.
export type EvidenceLedgerTarget = {
  providerName?: string
  url: string
  model: string
  key?: string
}

// Slightly under the compactor's 20 s deadline so a slow vendor times out here with a clean stream abort
// rather than being rejected from outside while the socket is still open.
export const EVIDENCE_LEDGER_SUMMARIZE_TIMEOUT_MS = 20_000
const PROVIDER_TIMEOUT_MS = 18_000
const MAX_TRANSCRIPT_CHARS = 60_000
const MAX_ENTRY_CHARS = 4_000

export const EVIDENCE_LEDGER_SYSTEM_PROMPT = [
  '你是严谨的科研证据账本编辑。',
  '从给定对话片段中提炼科研证据，合并进账本；不得新增对话里没有的事实，不得改写数字或标识符。',
  '严格使用给定的四节标题（逐字保留编号与中文标题），每节下用短横线条目，每条一行并带上原始锚点（PMID / DOI / 端点 / 文件路径 / cell）。',
  '某一节没有内容时写「- (无)」，不要省略该节标题。',
  `总长度不超过 8000 字符；整体用 Markdown；首行为 \`${EVIDENCE_LEDGER_TITLE}\`。`
].join('\n')

export const buildEvidenceLedgerUserPrompt = (input: {
  foldedEntries: readonly TranscriptEntry[]
  existingLedger?: string
}): string => {
  const entryLines = input.foldedEntries.map((entry) => {
    const head = `[turn ${entry.turn} · ${entry.role}${entry.toolName ? ` · ${entry.toolName}` : ''}]`
    const body =
      entry.text.length > MAX_ENTRY_CHARS
        ? `${entry.text.slice(0, MAX_ENTRY_CHARS)}\n…[${entry.text.length - MAX_ENTRY_CHARS} chars omitted]`
        : entry.text
    return `${head}\n${body}`
  })
  const transcript = entryLines.join('\n\n')
  const cappedTranscript =
    transcript.length > MAX_TRANSCRIPT_CHARS
      ? `${transcript.slice(0, MAX_TRANSCRIPT_CHARS)}\n…[transcript truncated]`
      : transcript
  return [
    input.existingLedger
      ? `## 现有 Evidence Ledger（必须增量合并：保留仍然有效的条目，更新被新内容推翻的条目）\n${input.existingLedger}`
      : '## 现有 Evidence Ledger\n（尚无；这是第一次生成）',
    `## 即将被折叠的对话片段\n${cappedTranscript}`,
    [
      '## 输出要求',
      '只输出账本 Markdown，不要前后解释。固定四节标题（逐字）：',
      `\`${EVIDENCE_LEDGER_TITLE}\``,
      ...EVIDENCE_LEDGER_SECTIONS.map((section) => `\`## ${section}\``)
    ].join('\n')
  ].join('\n\n')
}

export const createEvidenceLedgerSummarizer = (
  target: EvidenceLedgerTarget
): ((input: {
  foldedEntries: readonly TranscriptEntry[]
  existingLedger?: string
  token?: CancellationToken
}) => Promise<string>) => {
  return async (input) => {
    try {
      const provider = new OpenAiCompatibleProvider({
        name: target.providerName ?? 'compaction-summarizer',
        baseUrl: target.url.replace(/\/chat\/completions$/, ''),
        model: target.model,
        apiKey: target.key ?? '',
        timeoutMs: PROVIDER_TIMEOUT_MS,
        // One attempt: the compactor already falls back to the receipt on any failure, and a retry loop
        // here would multiply the 20 s deadline budget for no gain.
        maxRetries: 0,
        streamUsage: false
      })
      const token = input.token ?? new CancellationToken()
      const userText = buildEvidenceLedgerUserPrompt({
        foldedEntries: input.foldedEntries,
        ...(input.existingLedger === undefined ? {} : { existingLedger: input.existingLedger })
      })
      let text = ''
      for await (const delta of provider.stream(
        {
          messages: [
            {
              id: 'ledger-system',
              role: 'system',
              text: EVIDENCE_LEDGER_SYSTEM_PROMPT,
              createdAt: 0
            },
            { id: 'ledger-user', role: 'user', text: userText, createdAt: 0 }
          ],
          tools: []
        },
        token
      )) {
        if (delta.kind === 'text') text += delta.text
      }
      return text
    } catch {
      // Compactor treats '' as summarizer-failed and keeps the deterministic receipt.
      return ''
    }
  }
}
