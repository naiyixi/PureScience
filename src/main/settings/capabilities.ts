import type { BuiltinAgentPreference } from '../../shared/builtin-agent'
import type { PackageMirror } from '../../shared/mirror'
import type { NotebookLanguage } from '../../shared/notebook'
import type { RuntimeEnablement, RuntimeSelection } from '../../shared/notebook-runtime'
import type { PermissionProfileId } from '../../shared/permission-profiles'
import type {
  AppIconVariant,
  ExportAuthorKind,
  ReasoningEffort,
  SetPackageMirrorRequest
} from '../../shared/settings'
import type { CloseActionPreference } from '../../shared/window-controls'

// A narrow, detached view of app preferences. The capability never exposes the mutable persisted
// Settings document; callers receive scalar values whose defaults have already been resolved.
export type SettingsPreferencesSnapshot = {
  onboardingCompletedAt?: number
  pathsNormalizedAt?: number
  legacyDataMovePromptDismissedAt?: number
  dataRoot?: string
  reasoningEffort: ReasoningEffort
  notificationsEnabled: boolean
  // Built-in runtime (PureBio-agent) preference; resolved against the default.
  builtinAgent: BuiltinAgentPreference
  conversationSkillImportEnabled: boolean
  // Whether sessions are handed the app-owned chemistry MCP server.
  chemistryToolsEnabled: boolean
  closePreference?: CloseActionPreference
  appIconVariant: AppIconVariant
  uiLanguage?: string
  // 导出署名与许可。undefined = 用户没填过；调用方必须保持「没填就不写进 crate」。
  exportAuthor?: string
  // 署名类型（个人/机构）。缺省由导出侧按个人处理，与历史行为逐字一致。
  exportAuthorKind?: ExportAuthorKind
  // 作者所在机构（导出里一个独立的 Organization 实体）。
  exportAffiliation?: string
  exportLicense?: string
  defaultPermissionProfile: PermissionProfileId
}

export interface SettingsPreferences {
  getSnapshot(): Promise<SettingsPreferencesSnapshot>
  markOnboardingComplete(): Promise<SettingsPreferencesSnapshot>
  markPathsNormalized(): Promise<SettingsPreferencesSnapshot>
  setDataRoot(path: string): Promise<SettingsPreferencesSnapshot>
  dismissLegacyDataMovePrompt(): Promise<SettingsPreferencesSnapshot>
  setReasoningEffort(effort: ReasoningEffort): Promise<SettingsPreferencesSnapshot>
  setNotificationsEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot>
  setBuiltinAgent(preference: BuiltinAgentPreference): Promise<SettingsPreferencesSnapshot>
  setConversationSkillImportEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot>
  setChemistryToolsEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot>
  setClosePreference(
    preference: CloseActionPreference | undefined
  ): Promise<SettingsPreferencesSnapshot>
  setAppIconVariant(variant: AppIconVariant): Promise<SettingsPreferencesSnapshot>
  setUiLanguage(language: string): Promise<SettingsPreferencesSnapshot>
  setExportAuthor(
    author: string | undefined,
    kind?: ExportAuthorKind,
    affiliation?: string
  ): Promise<SettingsPreferencesSnapshot>
  setExportLicense(license: string | undefined): Promise<SettingsPreferencesSnapshot>
  setDefaultPermissionProfile(profile: PermissionProfileId): Promise<SettingsPreferencesSnapshot>
}

// One language's complete persisted Notebook policy, projected as detached values. Package mirrors
// are process-global, while runtime selection, enablement, and manual interpreters are per-language.
export type NotebookRuntimeSettingsSnapshot = {
  language: NotebookLanguage
  runtimeSelection?: RuntimeSelection
  runtimeEnablement: RuntimeEnablement
  manualInterpreters: string[]
  packageMirror: PackageMirror
}

export interface NotebookRuntimeSettings {
  getSnapshot(language: NotebookLanguage): Promise<NotebookRuntimeSettingsSnapshot>
  getPackageMirror(): Promise<PackageMirror>
  setRuntimeSelection(
    language: NotebookLanguage,
    selection: RuntimeSelection | null
  ): Promise<RuntimeSelection | undefined>
  setEnvironmentEnabled(
    language: NotebookLanguage,
    envId: string,
    enabled: boolean
  ): Promise<RuntimeEnablement>
  setInstallAuthorized(
    language: NotebookLanguage,
    envId: string,
    authorized: boolean
  ): Promise<RuntimeEnablement>
  addManualInterpreter(language: NotebookLanguage, path: string): Promise<string[]>
  removeManualInterpreter(language: NotebookLanguage, path: string): Promise<string[]>
  setPackageMirror(request: SetPackageMirrorRequest): Promise<PackageMirror>
}
