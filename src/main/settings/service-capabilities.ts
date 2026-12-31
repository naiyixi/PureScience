import type { SettingsService } from './service'

// Transitional structural capabilities for callers that still consume the SettingsService façade.
// They keep integration modules independent of the concrete class while the façade remains available
// for compatibility through T3.
// The function-model pair travels together: the ACP layer asks what a function will use, and reports back
// what it did with it. Splitting them across two capabilities would let one exist without the other.
export type AcpSettingsCapabilities = Pick<
  SettingsService,
  | 'captureActiveAgentBackendSelection'
  | 'resolveAgentBackend'
  | 'resolveExplicitAgentBackend'
  | 'getVisionModelTarget'
  | 'recordFunctionModelEvent'
  | 'resolveFunctionModelTarget'
  | 'skillsNeedingForceLoad'
  | 'skillNudgeNamesForIds'
  // Skill bodies, for the backends that have no native skill loading (the built-in runtime).
  | 'skillBodiesForIds'
  | 'codexSkillDescriptorsForIds'
  | 'codexSkillCatalog'
  | 'getConversationSkillImportEnabled'
  // The answer language derives from the reported interface language, so the ACP turn path reads it
  // here rather than keeping a second copy that can drift from what the renderer shows.
  | 'getUiLanguage'
  // Built-in runtime: the switch, and the OpenAI-compatible target a PureBio-agent turn talks to.
  | 'getBuiltinAgentPreference'
  | 'resolveAuxiliaryChatTarget'
  | 'resolveVisionChatTarget'
  // Image generation for the built-in runtime's `generate_image` tool: the same resolution the window's
  // connector tool uses, so the two cannot disagree about which provider serves images.
  | 'resolveImageGenerationTarget'
  | 'listSpecialistSkillCatalog'
  | 'provisionedConnectorSkillNames'
>

export type WindowSettingsCapabilities = Pick<
  SettingsService,
  'getAppIconVariant' | 'getClosePreference' | 'setClosePreference'
>
