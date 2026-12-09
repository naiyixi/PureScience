import { NOTEBOOK_SYSTEM_PROMPT_APPEND } from '../notebook/mcp-server'
import {
  SKILL_CREATE_SYSTEM_PROMPT_APPEND,
  SKILL_IMPORT_SYSTEM_PROMPT_APPEND
} from '../skills/mcp-server'
import { MEMORY_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/memory-mcp'
import { CONTEXT_SUMMARY_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/context-summary-mcp'
import { ROUTINE_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/routine'
import { GOAL_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/goal'
import { ENDPOINT_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/endpoint'
import { ANNOTATION_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/annotation'
import { PDF_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/pdf'
import { KNOWLEDGE_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/knowledge-mcp'
import { FIGURE_MCP_SYSTEM_PROMPT_APPEND } from '../../shared/figure'
import { HOST_QUERY_SYSTEM_PROMPT_APPEND } from '../../shared/host-query'
import type { AgentFramework, SessionSetup } from '../agent-framework/types'
import type { EffectiveSpecialistSkills, SpecialistProfileView } from '../../shared/specialist'
import type { AcpPromptRequest } from '../../shared/acp'

type AcpSessionToolingAvailability = Readonly<{
  artifacts: boolean
  notebook: boolean
  skillImport: boolean
  memory: boolean
  contextSummary: boolean
  routine: boolean
  goal: boolean
  endpoint: boolean
  annotation: boolean
  pdf: boolean
  knowledge: boolean
  figure: boolean
  query: boolean
}>

type AcpSessionSetupPresentationInput = Readonly<{
  framework: Pick<AgentFramework, 'id' | 'buildSessionSetup'>
  tooling: AcpSessionToolingAvailability
  backendSystemPromptAppends?: readonly string[]
  extraSystemPromptAppends?: readonly string[]
  persistentSystemPrompt?: string
  sessionOptions?: Record<string, unknown>
  specialistSkills?: EffectiveSpecialistSkills
}>

type AcpSessionSetupPresentation = Readonly<{
  metaArg: Readonly<{ _meta?: Readonly<Record<string, unknown>> }>
  promptPrefix?: string
  persistentSystemPrompt?: string
}>

type AcpSpecialistIdentityPresentation = Readonly<{
  append: string
  prefix: string
}>

type AcpTurnPromptPrefixInput = AcpSessionSetupPresentationInput &
  Readonly<{ specialistPrefix?: string; turnPromptReminders?: readonly string[] }>

type AcpCodexSkillInput = Readonly<{ name: string; path: string }>

type AcpTurnSkillPresentationInput = Readonly<{
  frameworkId: AgentFramework['id']
  text: string
  skillNames: readonly string[]
  // Body text for backends without native skill loading. Names alone proved insufficient: with the
  // built-in runtime a real model was told only the skill's name and answered that the workspace held no
  // such files. Empty here keeps the turn text byte-identical to before.
  skillBodies?: readonly { name: string; body: string }[]
  codexSkillInputs: readonly AcpCodexSkillInput[]
}>

type AcpTurnSkillPresentation = Readonly<{
  text: string
  codexSkillInputs: readonly AcpCodexSkillInput[]
}>

const immutableCopy = <Value>(value: Value): Value => {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => immutableCopy(entry))) as Value
  }
  if (value && typeof value === 'object') {
    return Object.freeze(
      Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, immutableCopy(entry)]))
    ) as Value
  }
  return value
}

const TURN_CONTINUITY_SYSTEM_PROMPT_APPEND = [
  '<purescience_turn_continuity_instructions>',
  'Do not describe a tool-backed action as future work and then end the turn. If you say you will download, install, run, edit, analyze, or otherwise perform an action that needs a tool, issue the corresponding tool call in this same turn.',
  'If a required tool cannot be used or its operation fails, do not promise another attempt. Clearly state that the turn has stopped, what prevented progress, and what the user can do next.',
  '</purescience_turn_continuity_instructions>'
].join('\n')

const ARTIFACT_FILE_SYSTEM_PROMPT_APPEND = [
  '<purescience_artifact_instructions>',
  'When this turn creates or saves local user-facing files such as images, documents, reports, data exports, XML, SVG, HTML, CSV, PDF, or archives, you MUST save them through the MCP tool `write_artifact_file` from the `purescience_artifacts` server.',
  'Do not save generated user-facing files directly into the workspace or current directory unless the user explicitly asks to modify project files.',
  'Pass the filename, MIME type, and either inline content or a local source path to `write_artifact_file`; the app assigns the project, session, Artifact run, and final message location.',
  'If a Notebook, REPL, or shell execution produced the file, also pass `producerRunId` with the exact `runId` returned by the execution that created or last modified it. Omit `producerRunId` only when no Notebook execution produced the file; never use the Artifact run ID as the producer.',
  'Only claim a generated file is available after `write_artifact_file` succeeds. If it fails or is denied, state that the local file may exist but was not saved as an Artifact, and do not present it as downloadable.',
  'After using the tool, mention the generated filename rather than an absolute filesystem path. The app will display the generated file list below your message.',
  'Never write files inside a skill directory — loaded skills are read-only; route any file a skill generates through `write_artifact_file`.',
  '</purescience_artifact_instructions>'
].join('\n')

// Delivered as a per-TURN reminder, not only a system-prompt append. Measured on a real install:
// with the append present but nothing said per turn, claude-code answered a data task in prose and
// called no tool at all (0 activities in three consecutive sessions, while the same model on the
// same machine called 85 tools in a Codex session); naming the two tools in the request made it run
// them immediately. A standing rule buried in a 5k-token system prompt is not enough for this model.
const DELIVERABLE_TOOL_REMINDER = [
  '<purescience_deliverable_reminder>',
  'Deliverables are produced with tools in this turn, not described in prose.',
  'Computation, data inspection or charts → `notebook_execute` (server `purescience_notebook`).',
  'Any user-facing file (report, CSV, image, archive) → `write_artifact_file` (server `purescience_artifacts`), passing the `runId` returned by the execution that produced it.',
  'An answer that reports numbers it never computed, or lists files it never saved, is a failed turn. If a call fails, say it failed.',
  '</purescience_deliverable_reminder>'
].join('\n')

const LARGE_DATA_FILE_SYSTEM_PROMPT_APPEND = [
  '<purescience_large_file_instructions>',
  'Large attached data files (CSV, TSV, TXT, JSON, FASTA/FASTQ, VCF, and similar tabular or text data) are provided as a file reference plus a short preview, not as full inline content.',
  'Never read, cat, or print such a file in its entirety — a single large read can exceed the request-size limit and break the conversation.',
  'Inspect structure first (columns, row count, a few sample rows), then read only the specific line ranges, rows, or columns you need.',
  'To analyze, filter, or aggregate over a large file, load it in the notebook (e.g. pandas) and compute there instead of reading its contents into the conversation.',
  '</purescience_large_file_instructions>'
].join('\n')

const SPECIALIST_IDENTITY_TAG = '[purescience:specialist-identity]'

// ARD-07 is a P0 pure-addition seam: later serialized Session and prompt leaves own Runtime
// integration. This policy owns neither Session state nor capabilities supplied by existing owners.
class AcpSessionPresentationPolicy {
  applicationSystemPromptAppends(tooling: AcpSessionToolingAvailability): readonly string[] {
    return Object.freeze([
      TURN_CONTINUITY_SYSTEM_PROMPT_APPEND,
      LARGE_DATA_FILE_SYSTEM_PROMPT_APPEND,
      ...(tooling.artifacts ? [ARTIFACT_FILE_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.notebook ? [NOTEBOOK_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.skillImport
        ? [SKILL_IMPORT_SYSTEM_PROMPT_APPEND, SKILL_CREATE_SYSTEM_PROMPT_APPEND]
        : []),
      ...(tooling.memory ? [MEMORY_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.contextSummary ? [CONTEXT_SUMMARY_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.routine ? [ROUTINE_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.goal ? [GOAL_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.endpoint ? [ENDPOINT_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.annotation ? [ANNOTATION_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.pdf ? [PDF_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.knowledge ? [KNOWLEDGE_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.figure ? [FIGURE_MCP_SYSTEM_PROMPT_APPEND] : []),
      ...(tooling.query ? [HOST_QUERY_SYSTEM_PROMPT_APPEND] : [])
    ])
  }

  buildSessionSetup(input: AcpSessionSetupPresentationInput): AcpSessionSetupPresentation {
    const skillWhitelist =
      input.specialistSkills?.kind === 'specialist'
        ? [...input.specialistSkills.frameworkNames]
        : input.specialistSkills?.kind === 'unavailable'
          ? []
          : undefined
    const setup = input.framework.buildSessionSetup({
      systemPromptAppends: this.systemPromptAppends(input),
      sessionOptions: input.sessionOptions,
      ...(skillWhitelist !== undefined ? { skillWhitelist } : {})
    })

    return this.immutableSessionSetup(setup, input.persistentSystemPrompt)
  }

  specialistIdentity(
    frameworkId: AgentFramework['id'],
    profile: Pick<SpecialistProfileView, 'name' | 'systemPrompt'>
  ): AcpSpecialistIdentityPresentation {
    const prompt = profile.systemPrompt.trim()
    if (!prompt) return Object.freeze({ append: '', prefix: '' })

    const append = [
      SPECIALIST_IDENTITY_TAG,
      `# Specialist identity — ${profile.name}`,
      '',
      '> The following overrides the Main Agent general identity description for this session.',
      '> App safety rules, tool rules, and workflow instructions still apply and are not replaced.',
      '',
      prompt
    ].join('\n')
    const prefix = [
      SPECIALIST_IDENTITY_TAG,
      `[Specialist: ${profile.name}]`,
      '(This overrides the Main Agent identity for this session.',
      ' App safety rules, tool rules, and workflow instructions still apply.)',
      '',
      prompt,
      '',
      '---',
      ''
    ].join('\n')

    return Object.freeze(
      frameworkId === 'claude-code' ? { append, prefix: '' } : { append: '', prefix }
    )
  }

  buildTurnPromptPrefix(input: AcpTurnPromptPrefixInput): string | undefined {
    const specialistSkillGuidance = this.specialistSkillGuidance(
      input.framework.id,
      input.specialistSkills
    )
    // The deliverable rule rides on every turn, not just the session's system prompt: measured on a
    // real install, claude-code ignored the standing version and answered in prose with zero tool
    // calls, then complied the moment the same two tools were named in the request.
    const deliverableReminder =
      input.tooling.artifacts || input.tooling.notebook ? [DELIVERABLE_TOOL_REMINDER] : []
    const setup = input.framework.buildSessionSetup({
      systemPromptAppends: this.systemPromptAppends(input),
      turnPromptReminders: [
        ...deliverableReminder,
        ...(specialistSkillGuidance ? [specialistSkillGuidance] : []),
        ...(input.turnPromptReminders ?? [])
      ],
      sessionOptions: input.sessionOptions
    })

    return (
      [input.specialistPrefix, setup.promptPrefix]
        .filter((segment): segment is string => Boolean(segment))
        .join('\n\n') || undefined
    )
  }

  continuationText(request: Pick<AcpPromptRequest, 'text' | 'continuation'>): string {
    const continuation = request.continuation
    if (!continuation) return request.text

    const outcome =
      continuation.completion.kind === 'returned'
        ? this.serializeHandoffValue(continuation.completion.value)
        : continuation.completion.errorMessage
    const outcomeLabel = continuation.completion.kind === 'returned' ? 'result' : 'error'
    const target = continuation.targetName ?? 'Main Agent'
    return [
      `Continue the original user task as ${target}. Do not repeat work already shown before the handoff.`,
      `Original user request:\n${request.text}`,
      `Captured outer tool ${outcomeLabel}:\n${outcome}`
    ].join('\n\n')
  }

  presentTurnSkills(input: AcpTurnSkillPresentationInput): AcpTurnSkillPresentation {
    if (input.frameworkId === 'codex') {
      return immutableCopy({
        text: input.text,
        codexSkillInputs: input.codexSkillInputs.map(({ name, path }) => ({ name, path }))
      })
    }

    // Only bodies that carry something are appended, so a backend that loads skills itself (or a skill
    // whose body could not be read) produces exactly the previous text.
    const sections = (input.skillBodies ?? [])
      .filter((entry) => entry.body.trim().length > 0)
      .map((entry) => `## Skill: ${entry.name}\n\n${entry.body.trim()}`)
    const skillSection = sections.length > 0 ? `${sections.join('\n\n')}\n\n` : ''
    const text =
      input.skillNames.length > 0
        ? `Use the following skill(s) for this task: ${input.skillNames.join(', ')}.\n\n${skillSection}${input.text}`
        : input.text
    return Object.freeze({ text, codexSkillInputs: Object.freeze([]) })
  }

  private immutableSessionSetup(
    setup: SessionSetup,
    installedPersistentSystemPrompt: string | undefined
  ): AcpSessionSetupPresentation {
    const persistentSystemPrompt = installedPersistentSystemPrompt ?? setup.persistentSystemPrompt
    return immutableCopy({
      metaArg: setup.meta ? { _meta: setup.meta } : {},
      ...(setup.promptPrefix ? { promptPrefix: setup.promptPrefix } : {}),
      ...(persistentSystemPrompt ? { persistentSystemPrompt } : {})
    })
  }

  private systemPromptAppends(input: AcpSessionSetupPresentationInput): string[] {
    if (input.persistentSystemPrompt) return [...(input.extraSystemPromptAppends ?? [])]
    return [
      ...this.applicationSystemPromptAppends(input.tooling),
      ...(input.backendSystemPromptAppends ?? []),
      ...(input.extraSystemPromptAppends ?? [])
    ]
  }

  private specialistSkillGuidance(
    frameworkId: AgentFramework['id'],
    skills: EffectiveSpecialistSkills | undefined
  ): string | undefined {
    if (frameworkId === 'claude-code' || skills?.kind !== 'specialist') return undefined
    return `Allowed Specialist Skills for this session:\n${skills.frameworkNames.map((name) => `- ${name}`).join('\n')}`
  }

  private serializeHandoffValue(value: unknown): string {
    if (typeof value === 'string') return value
    try {
      const serialized = JSON.stringify(value)
      // Preserve Runtime's template interpolation until the later behavior-neutral cutover.
      return serialized === undefined ? 'undefined' : serialized
    } catch {
      return String(value)
    }
  }
}

export { AcpSessionPresentationPolicy }
export type {
  AcpCodexSkillInput,
  AcpSessionSetupPresentation,
  AcpSessionSetupPresentationInput,
  AcpSessionToolingAvailability,
  AcpSpecialistIdentityPresentation,
  AcpTurnPromptPrefixInput,
  AcpTurnSkillPresentation,
  AcpTurnSkillPresentationInput
}
