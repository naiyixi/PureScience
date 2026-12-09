import { readdir, readFile, realpath } from 'node:fs/promises'
import { evaluateSkillDescription } from '../skills/skill-eval-service'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import type {
  AgentHomeSkillRef,
  AgentHomeSkillSource,
  AgentHomeSkillView,
  CreateSkillRequest,
  DeleteSkillRequest,
  ForkImportedSkillRequest,
  ForkImportedSkillResult,
  ImportSkillRequest,
  ImportSkillResult,
  ImportAgentHomeSkillsRequest,
  ImportAgentHomeSkillsResult,
  ImportSkillZipBatchRequest,
  ImportSkillZipBatchResult,
  ImportSkillZipRequest,
  PreviewGitHubSkillRequest,
  PreviewAgentHomeSkillRequest,
  PreviewSkillZipRequest,
  ScanRepoRequest,
  ScanRepoResult,
  SetSkillEnabledRequest,
  SkillBundlePreviewResult,
  SkillDetailView,
  SkillImportPreviewContent,
  SkillSource,
  SkillView,
  UpdateSkillRequest
} from '../../shared/settings'
import { DEFAULT_AGENT_FRAMEWORK_ID, type AgentFrameworkId } from '../agent-framework'
import { codexStorageDir, codexSubscriptionStorageDir } from '../agent-framework/codex'
import {
  parseGitHubRepo,
  parseGitHubSkillUrl,
  searchGitHubSkillRepositories
} from '../skills/github-import'
import { decodeBoundedBase64, SKILL_IMPORT_LIMITS } from '../skills/import-limits'
import { ClaudeCodeSkillMaterializer, OS_SKILL_PREFIX } from '../skills/materializer'
import { withGitHubToken } from '../skills/github-fetch'
import type { FetchLike } from '../skills/github-import'
import { netFetch } from '../skills/net-fetch'
import { tryDecryptKey } from './crypto'
import { SkillRegistry, type BundledSkill } from '../skills/registry'
import {
  describeSkillTrust,
  isProvisionableSkill,
  isReusableWithoutReview
} from '../../shared/skill-provenance'
import { isSkillAlwaysOn, SkillAlwaysOnRefusal } from '../../shared/skill-activation'
import { readSkillFile } from '../skills/skill-files'
import { buildSkillExportArchive, type SkillExportArchive } from '../skills/export'
import { SAFE_SLUG, UserSkillRepository } from '../skills/user-skill-repository'
import { ABLATION_ENV, parseAblationArm, shouldStripContracts } from '../../shared/ablation'
import {
  provisionAppClaudeConfigDir,
  type ClaudeRuntimeModelConfig
} from './claude-config-provision'
import type { SettingsRepository } from './repository'
import type { StoredSettings } from './types'

import { createLogger } from '../logger'

const log = createLogger('skills')

type SkillCatalogEntry = {
  name: string
  description: string
  path: string
  source?: 'connector'
}
type AdditionalSkillCatalogEntry = Omit<SkillCatalogEntry, 'path'> & { directory: string }
type AdditionalSkillCatalogEntries =
  | readonly AdditionalSkillCatalogEntry[]
  | ((
      settings: StoredSettings
    ) => readonly AdditionalSkillCatalogEntry[] | Promise<readonly AdditionalSkillCatalogEntry[]>)
type AgentHomeSkillDir = { source: AgentHomeSkillSource; dir: string }
type DiscoveredAgentHomeSkill = {
  skill: AgentHomeSkillView
  realPath: string
  aliases: AgentHomeSkillRef[]
  fallbackAliases: AgentHomeSkillRef[]
  matchedFallbackSlugs: Set<string>
}

type SkillCatalogModuleOptions = {
  repository: SettingsRepository
  storageRoot: string
  userClaudeDir?: string
  userCodexDir?: string
  userAgentsDir?: string
  skillRegistry?: SkillRegistry
  userSkills?: UserSkillRepository
}

// Owns the installed Skill catalog and its filesystem rules. SettingsService remains a compatibility
// facade for existing Electron, Web, CLI, IPC, runtime, and Specialist callers.
class SkillCatalogModule {
  private readonly skillRegistry: SkillRegistry
  private readonly userSkills: UserSkillRepository

  constructor(private readonly options: SkillCatalogModuleOptions) {
    this.skillRegistry = options.skillRegistry ?? new SkillRegistry()
    this.userSkills = options.userSkills ?? new UserSkillRepository(options.storageRoot)
  }

  // GitHub fetch that carries the user's stored credential token when one exists (raises the API
  // rate limit and unlocks private-repo imports); falls back to anonymous netFetch otherwise.
  private async githubFetch(): Promise<FetchLike> {
    const settings = await this.options.repository.getSettings()
    const credential = (settings.credentials ?? []).find(
      (candidate) => candidate.serviceId === 'github'
    )
    const token = credential?.secretRef ? tryDecryptKey(credential.secretRef) : undefined
    return token ? withGitHubToken(netFetch, token) : netFetch
  }

  private async catalog(): Promise<BundledSkill[]> {
    const [featured, user] = await Promise.all([this.skillRegistry.list(), this.userSkills.list()])
    return [...featured, ...user]
  }

  async listSkills(): Promise<SkillView[]> {
    // Attribution instead of guessing: the 2.19.0 logs showed this channel at 662 ms median with a high
    // CPU share, while the same path costs ~50 ms cold / ~8 ms warm in-process. When it is slow in the
    // app, these three numbers say which half to look at (asar reads vs user dirs vs settings I/O).
    const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
      const started = performance.now()
      const value = await run()
      return [value, performance.now() - started]
    }
    const startedAt = performance.now()
    const [[featured, registryMs], [user, userMs], [settings, settingsMs]] = await Promise.all([
      timed(() => this.skillRegistry.list()),
      timed(() => this.userSkills.list()),
      timed(() => this.options.repository.getSettings())
    ])
    const skills = [...featured, ...user]
    const totalMs = performance.now() - startedAt
    if (totalMs > 150) {
      log.info('skill list attribution', {
        totalMs: Math.round(totalMs),
        registryMs: Math.round(registryMs),
        userMs: Math.round(userMs),
        settingsMs: Math.round(settingsMs),
        skills: skills.length
      })
    }
    const disabled = this.withoutAlwaysOnSkillIds(settings.disabledSkillIds ?? [], skills)
    const allowed = settings.trustedSkillIds ?? []
    return skills.map((skill) => this.toSkillView(skill, disabled, allowed))
  }

  async listSpecialistSkillCatalog(): Promise<
    Array<{
      id: string
      frameworkName: string
      displayName: string
      source: SkillSource
      mainEnabled: boolean
      available: boolean
      compatibility?: string
    }>
  > {
    const [skills, settings] = await Promise.all([
      this.catalog(),
      this.options.repository.getSettings()
    ])
    const disabled = this.withoutAlwaysOnSkillIds(settings.disabledSkillIds ?? [], skills)
    const allowed = settings.trustedSkillIds ?? []
    return skills.map((skill) => ({
      id: skill.id,
      frameworkName: skill.source === 'featured' ? skill.id : skill.name,
      displayName: skill.name,
      source: skill.source,
      mainEnabled:
        !disabled.has(skill.id) && isProvisionableSkill(skill.provenance, skill.id, allowed),
      // Catalog entries are installed skills, so they resolve to a present entry at dispatch time.
      available: true,
      ...(skill.compatibility ? { compatibility: skill.compatibility } : {})
    }))
  }

  async skillsNeedingForceLoad(ids: string[]): Promise<string[]> {
    const [skills, settings] = await Promise.all([
      this.catalog(),
      this.options.repository.getSettings()
    ])
    const disabled = this.withoutAlwaysOnSkillIds(settings.disabledSkillIds ?? [], skills)
    const allowed = settings.trustedSkillIds ?? []
    const byId = new Map(skills.map((skill) => [skill.id, skill]))
    // A withheld learnt skill counts as needing a forced load too: the specialist flow asks for it by
    // id, and the verification gate would otherwise silently drop it.
    return ids.filter(
      (id) => disabled.has(id) || !isProvisionableSkill(byId.get(id)?.provenance, id, allowed)
    )
  }

  // The built-in runtime has no native skill loading: the only thing that ever reached the model was the
  // skill's NAME (see session-presentation-policy `presentTurnSkills`). A real DeepSeek turn answered
  // "工作区是完全空的 … find 也没有找到任何技能/模板文件" — the chapters and placeholders it was asked to
  // follow were never in front of it. This returns the SKILL.md text so that turn can carry it. Capped,
  // because a skill body is prose for the model, not a document to paste wholesale into a 200k context.
  async skillBodiesForIds(ids: string[]): Promise<Array<{ name: string; body: string }>> {
    const byId = new Map((await this.catalog()).map((skill) => [skill.id, skill] as const))
    const perSkillLimit = 20_000
    const totalLimit = 40_000
    const result: Array<{ name: string; body: string }> = []
    let used = 0
    for (const id of [...new Set(ids)]) {
      const skill = byId.get(id)
      if (!skill) continue
      const raw = await readFile(join(skill.sourceDir, 'SKILL.md'), 'utf8').catch(() => undefined)
      if (!raw) continue
      const trimmed = raw.trim()
      if (trimmed.length === 0) continue
      const room = Math.min(perSkillLimit, totalLimit - used)
      if (room <= 0) break
      // SKILL.md says HOW to use a skill; the document a skill actually asks for lives in its own files.
      // A real model handed only SKILL.md answered that the template did not exist anywhere it could look,
      // so the files it references travel with it — inlined, capped, and named so the answer can cite them.
      const files = await this.inlineSkillFiles(skill.sourceDir, Math.max(0, room - trimmed.length))
      const composed = files ? `${trimmed}\n\n${files}` : trimmed
      const body =
        composed.length > room ? `${composed.slice(0, room)}\n\n… (skill body truncated)` : composed
      used += body.length
      result.push({ name: skill.source === 'featured' ? skill.id : skill.name, body })
    }
    return result
  }

  /**
   * `templates/*.md` first (that is what a document skill hands back), then any other `.md` one level down.
   * Returns '' when the skill has no such files, so a guidance-only skill keeps the previous text.
   */
  private async inlineSkillFiles(sourceDir: string, budget: number): Promise<string> {
    if (budget < 500) return ''
    const sections: string[] = []
    let remaining = budget
    for (const folder of ['templates', 'references'] as const) {
      const entries = await readdir(join(sourceDir, folder)).catch(() => [] as string[])
      for (const entry of entries.filter((name) => name.toLowerCase().endsWith('.md')).sort()) {
        if (remaining < 200) break
        const text = await readFile(join(sourceDir, folder, entry), 'utf8').catch(() => undefined)
        if (!text) continue
        const trimmed = text.trim()
        if (trimmed.length === 0) continue
        const slice =
          trimmed.length > remaining
            ? `${trimmed.slice(0, remaining)}\n… (file truncated)`
            : trimmed
        remaining -= slice.length
        sections.push(`### ${folder}/${entry}\n\n${slice}`)
      }
    }
    return sections.length > 0 ? `## Files this skill ships\n\n${sections.join('\n\n')}` : ''
  }

  async skillNudgeNamesForIds(ids: string[]): Promise<string[]> {
    const nameById = new Map(
      (await this.catalog()).map((skill) => [
        skill.id,
        skill.source === 'featured' ? skill.id : skill.name
      ])
    )
    return ids.map((id) => nameById.get(id)).filter((name): name is string => name !== undefined)
  }

  async codexSkillDescriptorsForIds(
    ids: string[],
    codexHome: string | undefined
  ): Promise<Array<{ name: string; path: string }>> {
    if (!codexHome || ids.length === 0) return []
    const skillsRoot = this.allowedCodexSkillsRoot(codexHome)
    if (!skillsRoot) return []
    const realRoot = await realpath(skillsRoot).catch(() => undefined)
    if (!realRoot) return []
    const rootWithSep = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
    const byId = new Map((await this.catalog()).map((skill) => [skill.id, skill] as const))
    const descriptors: Array<{ name: string; path: string }> = []
    for (const id of [...new Set(ids)]) {
      const skill = byId.get(id)
      if (!skill) continue
      const filePath = join(skillsRoot, `${OS_SKILL_PREFIX}${skill.id}`, 'SKILL.md')
      const realFile = await realpath(filePath).catch(() => undefined)
      if (!realFile || !realFile.startsWith(rootWithSep)) continue
      descriptors.push({
        name: skill.source === 'featured' ? skill.id : skill.name,
        path: filePath
      })
    }
    return descriptors
  }

  async codexSkillCatalog(
    codexHome: string | undefined,
    additionalEntries: AdditionalSkillCatalogEntries = []
  ): Promise<SkillCatalogEntry[]> {
    if (!codexHome) return []
    const skillsRoot = this.allowedCodexSkillsRoot(codexHome)
    if (!skillsRoot) return []
    const realRoot = await realpath(skillsRoot).catch(() => undefined)
    if (!realRoot) return []
    const rootWithSep = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
    const [skills, settings] = await Promise.all([
      this.catalog(),
      this.options.repository.getSettings()
    ])
    const extensions =
      typeof additionalEntries === 'function'
        ? await additionalEntries(settings)
        : additionalEntries
    const disabled = this.withoutAlwaysOnSkillIds(settings.disabledSkillIds ?? [], skills)
    const enabled: AdditionalSkillCatalogEntry[] = [
      ...skills
        .filter((skill) => !disabled.has(skill.id))
        .map((skill) => ({
          directory: `${OS_SKILL_PREFIX}${skill.id}`,
          name: skill.source === 'featured' ? skill.id : skill.name,
          description: skill.description
        })),
      ...extensions
    ]
    const nameCounts = new Map<string, number>()
    for (const item of enabled) nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1)
    const result: SkillCatalogEntry[] = []
    for (const item of enabled) {
      if (nameCounts.get(item.name) !== 1) continue
      const filePath = join(skillsRoot, item.directory, 'SKILL.md')
      const realFile = await realpath(filePath).catch(() => undefined)
      if (!realFile || !realFile.startsWith(rootWithSep)) continue
      result.push({
        name: item.name,
        description: item.description,
        path: filePath,
        ...(item.source ? { source: item.source } : {})
      })
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
  }

  async getSkillDetail(id: string): Promise<SkillDetailView> {
    const [skills, settings] = await Promise.all([
      this.catalog(),
      this.options.repository.getSettings()
    ])
    const skill = skills.find((entry) => entry.id === id)
    if (!skill) throw new Error(`Unknown skill: ${id}`)
    const { fields, body } = await readSkillFile(skill.sourceDir)
    const view = this.toSkillView(
      skill,
      this.withoutAlwaysOnSkillIds(settings.disabledSkillIds ?? [], skills),
      settings.trustedSkillIds ?? []
    )
    return {
      ...view,
      // For an imported skill this answers "is this still what I imported" from the signature recorded at
      // import time. A skill with nothing to compare against reports 'unverified' rather than 'ok'.
      integrity:
        view.source === 'imported' && this.options.userSkills
          ? await this.options.userSkills.contentIntegrity(skill.id)
          : undefined,
      body,
      metadata: Object.fromEntries(
        Object.entries(fields).filter(([key]) => key !== 'name' && key !== 'description')
      ),
      references: await this.listReferences(skill.sourceDir)
    }
  }

  async buildSkillExport(id: string): Promise<SkillExportArchive> {
    if ((await this.skillRegistry.list()).some((entry) => entry.id === id)) {
      throw new Error('Built-in Skills cannot be exported.')
    }
    const archive = await this.userSkills.withSkillReadLock(id, buildSkillExportArchive)
    if (!archive) throw new Error(`Unknown skill: ${id}`)
    return archive
  }

  async setSkillEnabled(request: SetSkillEnabledRequest): Promise<SkillView[]> {
    const skill = (await this.catalog()).find((entry) => entry.id === request.id)
    // A gatekeeper skill carries guarantees the rest of the workflow leans on, so it cannot be switched
    // off at all. Refusing the disable direction keeps the stored set honest instead of writing a record
    // that every reader then has to work around.
    if (request.enabled === false && skill && isSkillAlwaysOn(skill.source)) {
      throw new SkillAlwaysOnRefusal(request.id)
    }
    // Turning on a learnt-but-unverified skill has to mean "I allow this one": the verification gate
    // keeps such skills out of sessions, so "not disabled" alone would leave it invisible while the
    // catalog claimed it was on.
    const trusted =
      request.enabled === true &&
      skill?.provenance !== undefined &&
      !isReusableWithoutReview(skill.provenance)
    await this.options.repository.setSkillEnabled(request.id, request.enabled, trusted)
    return this.listSkills()
  }

  async createSkill(request: CreateSkillRequest): Promise<SkillView[]> {
    await this.userSkills.createPersonal(request, request.slug)
    return this.listSkills()
  }

  async updateSkill(request: UpdateSkillRequest): Promise<SkillView[]> {
    await this.userSkills.updatePersonal(request.id, {
      name: request.name,
      description: request.description,
      body: request.body,
      metadata: request.metadata,
      references: request.references
    })
    return this.listSkills()
  }

  // Copies an imported skill into a personal one. The new id is returned alongside the refreshed
  // catalog: the caller opens the copy for editing, and the id it is handed has to be the one the
  // catalog will show, not one derived again on the renderer side.
  async forkImportedSkill(request: ForkImportedSkillRequest): Promise<ForkImportedSkillResult> {
    const id = await this.userSkills.forkImported(request.id)
    return { id, skills: await this.listSkills() }
  }

  async deleteSkill(
    request: DeleteSkillRequest,
    guard?: (skillId: string) => Promise<void>
  ): Promise<SkillView[]> {
    await this.userSkills.delete(request.id, guard)
    await this.options.repository.setSkillEnabled(request.id, true)
    return this.listSkills()
  }

  async importSkill(request: ImportSkillRequest): Promise<ImportSkillResult> {
    const outcome = await this.userSkills.importFromGitHub(request.url, await this.githubFetch())
    return { ...outcome, skills: await this.listSkills() }
  }

  async importSkillZip(request: ImportSkillZipRequest): Promise<ImportSkillResult> {
    const zip = decodeBoundedBase64(request.dataBase64, SKILL_IMPORT_LIMITS.maxBundleBytes)
    const outcome = await this.userSkills.importFromZip(zip, {
      subPath: request.subPath,
      replaceId: request.replaceId
    })
    return { ...outcome, skills: await this.listSkills() }
  }

  async importSkillZipBatch(
    request: ImportSkillZipBatchRequest
  ): Promise<ImportSkillZipBatchResult> {
    const zip = decodeBoundedBase64(request.dataBase64, SKILL_IMPORT_LIMITS.maxBundleBytes)
    const outcomes = await this.importSkillArchiveBatch(zip, request.items)
    return {
      results: outcomes.map((entry) =>
        entry.outcome
          ? { subPath: entry.subPath, ...entry.outcome }
          : { subPath: entry.subPath, error: entry.error ?? 'Import failed.' }
      ),
      skills: await this.listSkills()
    }
  }

  async previewSkillZip(request: PreviewSkillZipRequest): Promise<SkillBundlePreviewResult> {
    return this.previewSkillArchive(
      decodeBoundedBase64(request.dataBase64, SKILL_IMPORT_LIMITS.maxBundleBytes)
    )
  }

  async previewSkillArchive(zip: Buffer): Promise<SkillBundlePreviewResult> {
    return this.userSkills.previewZip(zip)
  }

  async importSkillArchiveBatch(
    zip: Buffer,
    items: ImportSkillZipBatchRequest['items']
  ): ReturnType<UserSkillRepository['importFromZipBatch']> {
    return this.userSkills.importFromZipBatch(zip, items)
  }

  async previewGitHubSkill(request: PreviewGitHubSkillRequest): Promise<SkillImportPreviewContent> {
    const location = parseGitHubSkillUrl(request.url)
    if (!location) throw new Error('Not a recognizable GitHub URL.')
    const preview = await this.userSkills.previewGitHubSkill(request.url, await this.githubFetch())
    const suffix = location.path ? `/${location.path}` : ''
    const revision = location.ref ? `@${location.ref}` : ''
    return {
      ...preview,
      sourceLabel: `github.com/${location.owner}/${location.repo}${revision}${suffix}`
    }
  }

  async scanRepoSkills(request: ScanRepoRequest): Promise<ScanRepoResult> {
    const fetchLike = await this.githubFetch()
    if (parseGitHubRepo(request.repo)) {
      return { skills: await this.userSkills.scanRepo(request.repo, fetchLike) }
    }
    return {
      skills: [],
      repositories: await searchGitHubSkillRepositories(request.repo, fetchLike)
    }
  }

  async listAgentHomeSkills(): Promise<AgentHomeSkillView[]> {
    const settings = await this.options.repository.getSettings()
    const framework = settings.agentFrameworkId ?? DEFAULT_AGENT_FRAMEWORK_ID
    return (await this.discoverAgentHomeSkills(this.agentHomeDirs(framework))).map(
      (item) => item.skill
    )
  }

  private async discoverAgentHomeSkills(
    sources: AgentHomeSkillDir[]
  ): Promise<DiscoveredAgentHomeSkill[]> {
    const scanResults = await Promise.allSettled(
      sources.map(async ({ source, dir }) => {
        const skills = await this.userSkills.listAgentHomeSkills(dir, source)
        const visible: {
          skill: AgentHomeSkillView
          realPath: string
          alias: AgentHomeSkillRef
        }[] = []
        for (const skill of skills) {
          try {
            const realPath = await this.resolveAgentHomeSkillPath(source, skill.slug, sources)
            visible.push({
              realPath,
              alias: { source, slug: skill.slug },
              skill: {
                source,
                slug: skill.slug,
                name: skill.name,
                description: skill.description,
                alreadyImported: skill.alreadyImported
              }
            })
          } catch {
            continue
          }
        }
        return visible
      })
    )
    const groups = scanResults.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    const firstFailure = scanResults.find((result) => result.status === 'rejected')
    if (groups.every((group) => group.length === 0) && firstFailure?.status === 'rejected') {
      throw firstFailure.reason
    }

    const unique = new Map<string, DiscoveredAgentHomeSkill>()
    for (const item of groups.flat()) {
      const pathKey = process.platform === 'win32' ? item.realPath.toLowerCase() : item.realPath
      const existing = unique.get(pathKey)
      if (existing) {
        existing.aliases.push(item.alias)
        existing.skill.alreadyImported ||= item.skill.alreadyImported
      } else {
        unique.set(pathKey, {
          skill: item.skill,
          realPath: item.realPath,
          aliases: [item.alias],
          fallbackAliases: [],
          matchedFallbackSlugs: new Set()
        })
      }
    }

    const discovered = [...unique.values()]
    try {
      const matches = await this.userSkills.matchImportedAgentHomeSkills(
        discovered.map((item) => ({
          sourcePath: item.realPath,
          canonical: { source: item.skill.source, slug: item.skill.slug },
          aliases: item.aliases
        }))
      )
      for (const [index, match] of matches.entries()) {
        const item = discovered[index]
        if (!item) continue
        item.skill.alreadyImported = match.identityImported
        item.fallbackAliases.push(...match.fallbackAliases)
        if (match.identityMigrationNeeded) {
          try {
            await this.userSkills.importAgentHomeSkill(
              item.realPath,
              { source: item.skill.source, slug: item.skill.slug },
              {
                aliases: item.aliases,
                expectedSignature: match.matchedIdentitySignature,
                expectedImportedIdentity: match.matchedImportedIdentity
              }
            )
          } catch {
            item.skill.alreadyImported = false
          }
        }
      }
    } catch {
      // Keep readable rows when compatibility matching cannot inspect malformed legacy imports.
    }

    const fallbackBySlug = new Map<
      string,
      { item: DiscoveredAgentHomeSkill; alias: AgentHomeSkillRef }[]
    >()
    for (const item of discovered) {
      if (item.skill.alreadyImported) continue
      for (const alias of item.fallbackAliases) {
        const candidates = fallbackBySlug.get(alias.slug) ?? []
        candidates.push({ item, alias })
        fallbackBySlug.set(alias.slug, candidates)
      }
    }
    for (const [fallbackSlug, candidates] of fallbackBySlug) {
      for (const candidate of candidates) {
        candidate.item.skill.alreadyImported = true
        candidate.item.matchedFallbackSlugs.add(fallbackSlug)
      }
    }
    return discovered
  }

  async previewAgentHomeSkill(
    request: PreviewAgentHomeSkillRequest
  ): Promise<SkillImportPreviewContent> {
    const settings = await this.options.repository.getSettings()
    const framework = settings.agentFrameworkId ?? DEFAULT_AGENT_FRAMEWORK_ID
    const availableSources = this.agentHomeDirs(framework)
    const requestedSourcePath = join(
      availableSources.find((candidate) => candidate.source === request.source)?.dir ?? '',
      request.slug
    )
    const sourcePath = await this.resolveAgentHomeSkillPath(
      request.source,
      request.slug,
      availableSources
    )
    const canonical = await this.canonicalAgentHomeSkillRef(sourcePath, availableSources)
    if (!canonical) {
      throw new Error('Refusing to preview installed skill outside a top-level skill directory.')
    }
    const sourceRoot =
      canonical.source === 'agents'
        ? '~/.agents/skills'
        : canonical.source === 'claude'
          ? '~/.claude/skills'
          : '~/.codex/skills'
    const sourceLabel = `${sourceRoot}/${canonical.slug}`
    try {
      return {
        ...(await this.userSkills.previewAgentHomeSkill(sourcePath)),
        sourceLabel
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not preview the installed skill.'
      const redacted = [sourcePath, requestedSourcePath].reduce((value, hostPath) => {
        if (!hostPath) return value
        return value
          .split(`${hostPath}${sep}`)
          .join(`${sourceLabel}/`)
          .split(hostPath)
          .join(sourceLabel)
      }, message)
      throw new Error(redacted)
    }
  }

  async importAgentHomeSkills(
    request: ImportAgentHomeSkillsRequest
  ): Promise<ImportAgentHomeSkillsResult> {
    if (!request || !Array.isArray(request.skills)) {
      throw new Error('Installed skills must be an array.')
    }
    if (request.skills.length > SKILL_IMPORT_LIMITS.maxSkillsPerBundle) {
      throw new Error(
        `Cannot import more than ${SKILL_IMPORT_LIMITS.maxSkillsPerBundle} installed skills at once.`
      )
    }

    const settings = await this.options.repository.getSettings()
    const framework = settings.agentFrameworkId ?? DEFAULT_AGENT_FRAMEWORK_ID
    const availableSources = this.agentHomeDirs(framework)
    const discovered = await this.discoverAgentHomeSkills(availableSources).catch(
      () => [] as DiscoveredAgentHomeSkill[]
    )
    const discoveredByPath = new Map(
      discovered.map((item) => [
        process.platform === 'win32' ? item.realPath.toLowerCase() : item.realPath,
        item
      ])
    )
    const results: ImportAgentHomeSkillsResult['results'] = []

    for (const skill of request.skills) {
      const candidate =
        typeof skill === 'object' && skill !== null
          ? (skill as { source?: unknown; slug?: unknown })
          : undefined
      const ref: Partial<AgentHomeSkillRef> = {}
      if (
        candidate?.source === 'agents' ||
        candidate?.source === 'claude' ||
        candidate?.source === 'codex'
      ) {
        ref.source = candidate.source
      }
      if (typeof candidate?.slug === 'string') ref.slug = candidate.slug

      try {
        if (!ref.source || ref.slug === undefined) {
          throw new Error('Installed skill entries must include a valid source and slug.')
        }
        const validated: AgentHomeSkillRef = { source: ref.source, slug: ref.slug }
        const sourcePath = await this.resolveAgentHomeSkillPath(
          validated.source,
          validated.slug,
          availableSources
        )
        const canonical = await this.canonicalAgentHomeSkillRef(sourcePath, availableSources)
        if (!canonical) {
          throw new Error('Refusing to import installed skill outside a top-level skill directory.')
        }
        const pathKey = process.platform === 'win32' ? sourcePath.toLowerCase() : sourcePath
        const discoveredSkill = discoveredByPath.get(pathKey)
        const outcome = await this.userSkills.importAgentHomeSkill(sourcePath, canonical, {
          aliases: discoveredSkill?.aliases,
          fallbackSlugs: discoveredSkill ? [...discoveredSkill.matchedFallbackSlugs] : undefined
        })
        results.push({ ...validated, ...outcome })
      } catch (error) {
        results.push({
          ...ref,
          error: error instanceof Error ? error.message : 'Could not import the installed skill.'
        })
      }
    }
    return { results, skills: await this.listSkills() }
  }

  private agentHomeDirs(framework: AgentFrameworkId): AgentHomeSkillDir[] {
    const sources: AgentHomeSkillDir[] = [
      {
        source: 'agents',
        dir: join(this.options.userAgentsDir ?? join(homedir(), '.agents'), 'skills')
      }
    ]
    if (framework === 'claude-code') {
      sources.push({
        source: 'claude',
        dir: join(this.options.userClaudeDir ?? join(homedir(), '.claude'), 'skills')
      })
    } else if (framework === 'codex') {
      sources.push({
        source: 'codex',
        dir: join(this.options.userCodexDir ?? join(homedir(), '.codex'), 'skills')
      })
    }
    return sources
  }

  private async resolveAgentHomeSkillPath(
    source: AgentHomeSkillSource,
    slug: string,
    availableSources: AgentHomeSkillDir[]
  ): Promise<string> {
    const homeSkillsDir = availableSources.find((candidate) => candidate.source === source)?.dir
    if (!homeSkillsDir) {
      throw new Error(`Installed skill source "${String(source)}" is not available.`)
    }
    if (!SAFE_SLUG.test(slug)) {
      throw new Error(`Refusing to import installed skill with unsafe slug: ${slug}`)
    }
    const lexicalCandidate = resolve(homeSkillsDir, slug)
    const candidate = await realpath(lexicalCandidate).catch(() => lexicalCandidate)
    const allowedRoots = await Promise.all(
      availableSources.map(({ dir }) => realpath(dir).catch(() => resolve(dir)))
    )
    const withinAllowedRoot = allowedRoots.some((root) => {
      const rootWithSep = root.endsWith(sep) ? root : root + sep
      return candidate === root || candidate.startsWith(rootWithSep)
    })
    if (!withinAllowedRoot) {
      throw new Error(`Refusing to import installed skill outside its source: ${slug}`)
    }
    if (!(await this.canonicalAgentHomeSkillRef(candidate, availableSources))) {
      throw new Error(
        `Refusing to import installed skill outside a top-level skill directory: ${slug}`
      )
    }
    return candidate
  }

  private async canonicalAgentHomeSkillRef(
    realSkillPath: string,
    availableSources: AgentHomeSkillDir[]
  ): Promise<AgentHomeSkillRef | undefined> {
    for (const source of availableSources) {
      const realRoot = await realpath(source.dir).catch(() => resolve(source.dir))
      const child = relative(realRoot, realSkillPath)
      if (
        child &&
        !isAbsolute(child) &&
        child !== '..' &&
        !child.startsWith(`..${sep}`) &&
        !child.includes(sep) &&
        SAFE_SLUG.test(child)
      ) {
        return { source: source.source, slug: child }
      }
    }
    return undefined
  }

  // The gatekeeper skills the app ships with cannot be switched off, so a disable record naming one is
  // ignored wherever a disabled set is derived. The record can be stale (written before this policy
  // existed) or hand-edited into the settings file, and a gate only one path honours is worse than none:
  // listing, materialization and the agent-facing catalogs all ask here.
  private withoutAlwaysOnSkillIds(
    disabledIds: readonly string[],
    skills: readonly BundledSkill[]
  ): Set<string> {
    const alwaysOn = new Set(
      skills.filter((skill) => isSkillAlwaysOn(skill.source)).map((skill) => skill.id)
    )
    return new Set(disabledIds.filter((id) => !alwaysOn.has(id)))
  }

  // The skills no disabled set may hold, global or per-target. Exposed so the per-target gate uses the same
  // judgement as the global one instead of re-deriving it (a gate only one path honours is worse than none).
  async alwaysOnSkillIds(): Promise<Set<string>> {
    return new Set(
      (await this.catalog())
        .filter((skill) => isSkillAlwaysOn(skill.source))
        .map((skill) => skill.id)
    )
  }

  // Ids withheld by the verification gate: learnt skills nothing has verified and the user has not
  // allowed explicitly. One place computes this so listing, materialization and provisioning cannot
  // drift apart (a gate that only one path honours is worse than none).
  private async withheldSkillIds(allowedIds: readonly string[]): Promise<string[]> {
    return (await this.catalog())
      .filter((skill) => !isProvisionableSkill(skill.provenance, skill.id, allowedIds))
      .map((skill) => skill.id)
  }

  async materializeSkills(
    configRoot: string,
    disabledIds: readonly string[],
    forcedIds: ReadonlySet<string> = new Set(),
    allowedIds: readonly string[] = []
  ): Promise<void> {
    const skills = await this.catalog()
    const blocked = new Set([
      ...this.withoutAlwaysOnSkillIds(disabledIds, skills),
      ...(await this.withheldSkillIds(allowedIds))
    ])
    const disabled = new Set([...blocked].filter((id) => !forcedIds.has(id)))
    await new ClaudeCodeSkillMaterializer().sync(
      configRoot,
      skills.filter((skill) => !disabled.has(skill.id)),
      { stripContracts: shouldStripContracts(parseAblationArm(process.env[ABLATION_ENV])) }
    )
  }

  async provisionClaudeConfig(
    configDir: string,
    disabledSkillIds: string[],
    modelConfig?: ClaudeRuntimeModelConfig | null,
    allowedIds: readonly string[] = [],
    forcedIds: ReadonlySet<string> = new Set(),
    // Folders the agent's shell/file calls may reach, forwarded to the PreToolUse path guard. The
    // caller knows the install's data + config roots; without them the guard only allows the temp dir.
    pathScope?: { roots: readonly string[]; hint?: string }
  ): Promise<void> {
    const skills = await this.catalog()
    const blocked = new Set([
      ...this.withoutAlwaysOnSkillIds(disabledSkillIds, skills),
      ...(await this.withheldSkillIds(allowedIds))
    ])
    const disabled = [...blocked].filter((id) => !forcedIds.has(id))
    await provisionAppClaudeConfigDir(configDir, {
      skills,
      disabledSkillIds: disabled,
      stripContracts: shouldStripContracts(parseAblationArm(process.env[ABLATION_ENV])),
      ...(modelConfig === undefined ? {} : { modelConfig }),
      ...(pathScope ? { allowedRoots: pathScope.roots, allowedRootsHint: pathScope.hint } : {})
    })
  }

  private allowedCodexSkillsRoot(codexHome: string): string | undefined {
    const requested = resolve(codexHome)
    const allowed = new Set([
      resolve(codexStorageDir(this.options.storageRoot)),
      resolve(codexSubscriptionStorageDir(this.options.storageRoot))
    ])
    return allowed.has(requested) ? join(requested, 'skills') : undefined
  }

  private async listReferences(sourceDir: string): Promise<{ path: string }[]> {
    try {
      return (await readdir(join(sourceDir, 'references'), { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => ({ path: entry.name }))
        .sort((a, b) => a.path.localeCompare(b.path))
    } catch {
      return []
    }
  }

  private toSkillView(
    skill: BundledSkill,
    disabled: Set<string>,
    allowed: readonly string[] = []
  ): SkillView {
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      updatedAt: skill.updatedAt,
      enabled: !disabled.has(skill.id) && isProvisionableSkill(skill.provenance, skill.id, allowed),
      author: skill.author,
      license: skill.license,
      thirdParty: skill.thirdParty,
      // Scored at read time on the description as the loader sees it (a score that travelled with the file
      // would go stale the moment the description is edited). The list carries it too, so a user can see
      // which skills are worth opening instead of opening each one to find out.
      triggerQuality: evaluateSkillDescription(skill.description),
      // Surface the trust state so Settings can badge unverified learnt skills, and so the gate below
      // has one place to ask "may this be reused without review?".
      ...(skill.provenance
        ? {
            trust: {
              verification: skill.provenance.verification,
              kind: skill.provenance.kind,
              summary: describeSkillTrust(skill.provenance),
              ...(skill.provenance.originRunId
                ? { originRunId: skill.provenance.originRunId }
                : {}),
              ...(skill.provenance.evidence.length > 0
                ? { evidence: [...skill.provenance.evidence] }
                : {})
            }
          }
        : {})
    }
  }
}

export { SkillCatalogModule }
export type { AdditionalSkillCatalogEntry, SkillCatalogModuleOptions }
