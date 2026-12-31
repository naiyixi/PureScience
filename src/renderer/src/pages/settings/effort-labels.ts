import type { Translate } from '@/i18n'

// The reasoning-effort labels come from a shared module (`shared/reasoning-effort.ts`) as capitalized
// English (`Low`, `XHigh`, …) because main-process code uses the same list. A Chinese window therefore
// showed `Default / Low / Medium / High / XHigh / Max` (found by the S4 zh window sweep, 2026-12-31), so
// the renderer maps each level onto a dictionary key here instead of printing the shared English label.

const LEVEL_KEYS: Readonly<Record<string, Parameters<Translate>[0]>> = {
  none: 'settings.effortNone',
  minimal: 'settings.effortMinimal',
  low: 'settings.effortLow',
  medium: 'settings.effortMedium',
  high: 'settings.effortHigh',
  xhigh: 'settings.effortXHigh',
  max: 'settings.effortMax',
  ultra: 'settings.effortUltra'
}

/** Localized label for one effort level (`low` → `低`); unknown levels pass through verbatim. */
export const effortLevelLabel = (level: string | undefined, t: Translate): string => {
  const key = LEVEL_KEYS[(level ?? '').toLowerCase()]
  return key ? t(key) : (level ?? '')
}

/**
 * Localized label for a preset's `A / B / C` label string (shared module keeps the English form as the
 * source of the level list, so split it and localize each token).
 */
export const effortPresetLabel = (label: string, t: Translate): string =>
  label
    .split(' / ')
    .map((part) => effortLevelLabel(part, t))
    .join(' / ')
