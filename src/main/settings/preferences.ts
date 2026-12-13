import {
  DEFAULT_APP_ICON_VARIANT,
  DEFAULT_CHEMISTRY_TOOLS_ENABLED,
  DEFAULT_CONVERSATION_SKILL_IMPORT_ENABLED,
  DEFAULT_NOTIFICATIONS_ENABLED,
  DEFAULT_REASONING_EFFORT,
  type AppIconVariant,
  type ExportAuthorKind,
  type ReasoningEffort
} from '../../shared/settings'
import type { CloseActionPreference } from '../../shared/window-controls'
import {
  getDefaultPermissionProfile,
  type PermissionProfileId
} from '../../shared/permission-profiles'
import type { SettingsPreferences, SettingsPreferencesSnapshot } from './capabilities'
import type { SettingsRepository } from './repository'
import type { StoredSettings } from './types'
import { DEFAULT_BUILTIN_AGENT, type BuiltinAgentPreference } from '../../shared/builtin-agent'

// Project only the values owned by this module. Keeping the projection here lets the compatibility
// facade combine one repository read with its provider/runtime views without exposing StoredSettings
// through the capability interface.
const toSettingsPreferencesSnapshot = (settings: StoredSettings): SettingsPreferencesSnapshot => ({
  ...(settings.onboardingCompletedAt === undefined
    ? {}
    : { onboardingCompletedAt: settings.onboardingCompletedAt }),
  ...(settings.pathsNormalizedAt === undefined
    ? {}
    : { pathsNormalizedAt: settings.pathsNormalizedAt }),
  ...(settings.legacyDataMovePromptDismissedAt === undefined
    ? {}
    : { legacyDataMovePromptDismissedAt: settings.legacyDataMovePromptDismissedAt }),
  ...(settings.dataRoot === undefined ? {} : { dataRoot: settings.dataRoot }),
  reasoningEffort: settings.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
  notificationsEnabled: settings.notificationsEnabled ?? DEFAULT_NOTIFICATIONS_ENABLED,
  builtinAgent: settings.builtinAgent ?? DEFAULT_BUILTIN_AGENT,
  conversationSkillImportEnabled:
    settings.conversationSkillImportEnabled ?? DEFAULT_CONVERSATION_SKILL_IMPORT_ENABLED,
  chemistryToolsEnabled: settings.chemistryToolsEnabled ?? DEFAULT_CHEMISTRY_TOOLS_ENABLED,
  ...(settings.closePreference === undefined ? {} : { closePreference: settings.closePreference }),
  appIconVariant: settings.appIconVariant ?? DEFAULT_APP_ICON_VARIANT,
  ...(settings.uiLanguage === undefined ? {} : { uiLanguage: settings.uiLanguage }),
  ...(settings.exportAuthor === undefined ? {} : { exportAuthor: settings.exportAuthor }),
  ...(settings.exportAuthorKind === undefined
    ? {}
    : { exportAuthorKind: settings.exportAuthorKind }),
  ...(settings.exportAffiliation === undefined
    ? {}
    : { exportAffiliation: settings.exportAffiliation }),
  ...(settings.exportLicense === undefined ? {} : { exportLicense: settings.exportLicense }),
  defaultPermissionProfile: getDefaultPermissionProfile(settings)
})

class SettingsPreferencesModule implements SettingsPreferences {
  constructor(
    private readonly repository: SettingsRepository,
    private readonly now: () => number = Date.now
  ) {}

  async getSnapshot(): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.getSettings())
  }

  async markOnboardingComplete(): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.markOnboardingComplete(this.now()))
  }

  async markPathsNormalized(): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.markPathsNormalized(this.now()))
  }

  async setDataRoot(path: string): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setDataRoot(path))
  }

  async dismissLegacyDataMovePrompt(): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(
      await this.repository.markLegacyDataMovePromptDismissed(this.now())
    )
  }

  async setReasoningEffort(effort: ReasoningEffort): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setReasoningEffort(effort))
  }

  async setBuiltinAgent(preference: BuiltinAgentPreference): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setBuiltinAgent(preference))
  }

  async setNotificationsEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setNotificationsEnabled(enabled))
  }

  async setConversationSkillImportEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(
      await this.repository.setConversationSkillImportEnabled(enabled)
    )
  }

  async setChemistryToolsEnabled(enabled: boolean): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setChemistryToolsEnabled(enabled))
  }

  async setClosePreference(
    preference: CloseActionPreference | undefined
  ): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setClosePreference(preference))
  }

  async setAppIconVariant(variant: AppIconVariant): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setAppIconVariant(variant))
  }

  // Records the language the renderer is showing, so main-process prose can match it later.
  async setUiLanguage(language: string): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setUiLanguage(language))
  }

  async setExportAuthor(
    author: string | undefined,
    kind?: ExportAuthorKind,
    affiliation?: string
  ): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(
      await this.repository.setExportAuthor(author, kind, affiliation)
    )
  }

  async setExportLicense(license: string | undefined): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setExportLicense(license))
  }

  async setDefaultPermissionProfile(
    profile: PermissionProfileId
  ): Promise<SettingsPreferencesSnapshot> {
    return toSettingsPreferencesSnapshot(await this.repository.setDefaultPermissionProfile(profile))
  }
}

export { SettingsPreferencesModule, toSettingsPreferencesSnapshot }
