import { FlaskConical } from 'lucide-react'

import { useLanguage } from '@/i18n'
import { useSettingsStore } from '@/stores/settings-store'
import { SettingsRow, SettingsSection, SettingsToggle } from './SettingsLayout'
import { SettingsPanelShell } from './SettingsPanelShell'

// The app-owned tool servers that ride a session's MCP surface. Chemistry is the only one shipped so
// far, so this is deliberately one row with an honest explanation of what turning it off means; a
// second server joins as another row rather than a second panel.
export const ToolsPanel = (): React.JSX.Element => {
  const { t } = useLanguage()
  const chemistryToolsEnabled = useSettingsStore((state) => state.chemistryToolsEnabled)
  const setChemistryToolsEnabled = useSettingsStore((state) => state.setChemistryToolsEnabled)

  return (
    <SettingsPanelShell>
      <SettingsSection
        title={t('settings.builtinTools')}
        description={t('settings.builtinToolsDescription')}
        aria-label={t('settings.builtinTools')}
        className="mb-4"
        contentClassName="mt-2"
      >
        <SettingsRow
          label={
            <span className="flex items-center gap-2">
              <FlaskConical className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('settings.chemistryTools')}
            </span>
          }
          description={
            <span className="line-clamp-3">{t('settings.chemistryToolsDescription')}</span>
          }
          className="min-h-0 py-2"
        >
          <div className="flex justify-end">
            <SettingsToggle
              enabled={chemistryToolsEnabled}
              aria-label={t('settings.toggleChemistryTools')}
              onToggle={() => void setChemistryToolsEnabled(!chemistryToolsEnabled)}
            />
          </div>
        </SettingsRow>
      </SettingsSection>
      <p className="text-xs leading-5 text-muted-foreground">
        {t('settings.builtinToolsAppliesToNextSession')}
      </p>
    </SettingsPanelShell>
  )
}

export default ToolsPanel
