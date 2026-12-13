import {
  isAppIconVariant,
  isReasoningEffort,
  type AppIconVariant,
  type ExportAuthorKind,
  type ReasoningEffort
} from '../../shared/settings'
import type { CloseActionPreference } from '../../shared/window-controls'
import { isPermissionProfileId, type PermissionProfileId } from '../../shared/permission-profiles'

const readField = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Readonly<Record<string, unknown>>)[field]
    : undefined

const readNotificationsEnabled = (request: unknown): boolean => {
  const enabled = readField(request, 'enabled')
  if (typeof enabled !== 'boolean') {
    throw new Error(`Invalid notifications-enabled flag: ${String(enabled)}`)
  }
  return enabled
}

const readReasoningEffort = (request: unknown): ReasoningEffort => {
  const effort = readField(request, 'effort')
  if (!isReasoningEffort(effort)) {
    throw new Error(`Unknown reasoning effort: ${String(effort)}`)
  }
  return effort
}

const readConversationSkillImportEnabled = (request: unknown): boolean => {
  const enabled = readField(request, 'enabled')
  if (typeof enabled !== 'boolean') {
    throw new Error(`Invalid conversation-skill-import-enabled flag: ${String(enabled)}`)
  }
  return enabled
}

// Same shape as the Skill-import flag: a switch that reaches the runtime, so a truthy string must not
// be read as "on".
const readChemistryToolsEnabled = (request: unknown): boolean => {
  const enabled = readField(request, 'enabled')
  if (typeof enabled !== 'boolean') {
    throw new Error(`Invalid chemistry-tools-enabled flag: ${String(enabled)}`)
  }
  return enabled
}

const readClosePreference = (request: unknown): CloseActionPreference | undefined => {
  const preference = readField(request, 'preference')
  if (preference !== undefined && preference !== 'minimize' && preference !== 'quit') {
    throw new Error(`Invalid close preference: ${String(preference)}`)
  }
  return preference
}

const readAppIconVariant = (request: unknown): AppIconVariant => {
  const variant = readField(request, 'variant')
  if (!isAppIconVariant(variant)) {
    throw new Error(`Unknown app icon variant: ${String(variant)}`)
  }
  return variant
}

// A language tag, not prose: letters/digits/separators only, bounded to the longest BCP-47 tag. An
// empty report is ignored (the stored language is kept) rather than clearing it.
const UI_LANGUAGE_PATTERN = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/
// 导出署名/许可的入参校验：这是会逐字进入导出包的自由文本，所以裁掉首尾空白、拒绝控制字符、长度封顶
// （200 字符足够写下机构名或许可证标识）。空值返回 undefined = 清除。
const ATTRIBUTION_MAX_LENGTH = 200
const holdsControlCharacter = (text: string): boolean =>
  [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f || (code >= 0x202a && code <= 0x202e)
  })
// 会逐字进导出包的文本统一走这里：裁空白、长度封顶、拒控制字符。机构名与署名是同一种东西，
// 只是落到 JSON-LD 的不同位置，所以不该有两套规则。
const requireAttributionText = (value: string, what: string): string => {
  const trimmed = value.trim()
  if (trimmed.length > ATTRIBUTION_MAX_LENGTH) {
    throw new Error(`${what} is longer than ${ATTRIBUTION_MAX_LENGTH} characters`)
  }
  if (holdsControlCharacter(trimmed)) {
    throw new Error(`${what} contains control characters`)
  }
  return trimmed
}
const readAttributionValue = (request: unknown): string | undefined => {
  const value = readField(request, 'value')
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new Error(`Invalid export attribution value: ${String(value)}`)
  }
  const trimmed = requireAttributionText(value, 'Export attribution value')
  if (trimmed.length === 0) return undefined
  if (trimmed.length > ATTRIBUTION_MAX_LENGTH) {
    throw new Error(`Export attribution value is longer than ${ATTRIBUTION_MAX_LENGTH} characters`)
  }
  // 控制字符（换行、制表、RTL 覆盖符等）会把 JSON-LD 字段变成不可读甚至误导的文本。
  // 逐字符判断而不是用带 \u0000-\u001f 的正则：那条正则会触发 no-control-regex，而这里要的语义
  // 正是「有没有控制字符」，用 codePointAt 写反而更直白。
  const hasControlCharacter = [...trimmed].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f || (code >= 0x202a && code <= 0x202e)
  })
  if (hasControlCharacter) {
    throw new Error('Export attribution value contains control characters')
  }
  return trimmed
}

// 署名类型：只接受两个值。缺失/空表示「不改动已存的类型」——不是「按个人」。
const readExportAuthorKind = (request: unknown): ExportAuthorKind | undefined => {
  const kind = readField(request, 'authorKind')
  if (kind === undefined || kind === null) return undefined
  if (kind === 'person' || kind === 'organization') return kind
  throw new Error(`Invalid export author kind: ${String(kind)}`)
}

// 作者机构：与署名一样是自由文本，但多一个语义 —— 空串表示「用户清空了机构」，
// 而字段缺失表示「这次没提机构，保留已存的」。把两者折成同一个 undefined，清空就会失败。
const readExportAffiliation = (request: unknown): string | undefined => {
  const value = readField(request, 'affiliation')
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new Error(`Invalid export affiliation: ${String(value)}`)
  }
  return requireAttributionText(value, 'Export affiliation')
}

const readUiLanguage = (request: unknown): string | undefined => {
  const language = readField(request, 'language')
  if (language === undefined || language === null) return undefined
  if (typeof language !== 'string') {
    throw new Error(`Invalid interface language: ${String(language)}`)
  }
  const trimmed = language.trim()
  if (trimmed.length === 0) return undefined
  if (!UI_LANGUAGE_PATTERN.test(trimmed)) {
    throw new Error(`Invalid interface language: ${trimmed}`)
  }
  return trimmed
}

const readDefaultPermissionProfile = (request: unknown): PermissionProfileId => {
  const profile = readField(request, 'profile')
  if (!isPermissionProfileId(profile)) {
    throw new Error(`Unknown default permission profile: ${String(profile)}`)
  }
  return profile
}

const readIsolatedClaudeToken = (token: unknown): string => {
  if (typeof token !== 'string') {
    throw new Error('Claude sign-in token must be a string.')
  }
  return token
}

export {
  readAppIconVariant,
  readChemistryToolsEnabled,
  readClosePreference,
  readConversationSkillImportEnabled,
  readDefaultPermissionProfile,
  readIsolatedClaudeToken,
  readNotificationsEnabled,
  readReasoningEffort,
  readUiLanguage,
  readAttributionValue,
  readExportAffiliation,
  readExportAuthorKind
}
