// 中文临床文档骨架的守卫。
//
// 这四份骨架是**空白结构**：章节按公开框架排、每个要填的地方留占位、每条要挂的引文留位。它们最容易坏的方式
// 不是写错字，而是**悄悄变空**：少一章没人发现、占位写成别的形状、引文占位被顺手删掉 —— 成稿照样「看起来
// 完整」，而作者以为该提示他的地方已经提示过了。所以这里钉住的是四件事：
//   1. 技能真的被 SkillRegistry 列出来（走应用自己的读取路径，不是读文件猜）；
//   2. 中英文描述都在、且不是同一句（中文不是英文的复制）；
//   3. 结构契约（templates/contract.json，唯一来源）里每一章都还在骨架里；
//   4. 占位只有 `{{var:…}}` / `{{?var:…}}` / `{{cite:…}}` 三种写法，且引文占位数不少于契约要求。
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseFrontmatter } from './frontmatter'
import { SkillRegistry } from './registry'

const skillsRoot = join(process.cwd(), 'resources', 'skills')
const skillDir = join(skillsRoot, 'zh-clinical-documents')

type Contract = {
  version: number
  templates: {
    id: string
    template: string
    file: string
    title: string
    requiredSections: string[]
    minCitations: number
  }[]
}

const contract = JSON.parse(
  readFileSync(join(skillDir, 'templates', 'contract.json'), 'utf8')
) as Contract

const manifest = JSON.parse(readFileSync(join(skillsRoot, 'manifest.json'), 'utf8')) as {
  skills: { id: string; name: string; source: string; updatedAt: string }[]
}

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g
const allowedToken = (token: string): boolean =>
  /^\??var:[^\s{}]+$/.test(token) || /^cite:[^\s{}]+$/.test(token)

describe('zh-clinical-documents bundled skill', () => {
  it('is listed by the registry with a Chinese description that is not the English one', async () => {
    const skills = await new SkillRegistry(skillsRoot).list()
    const skill = skills.find((entry) => entry.id === 'zh-clinical-documents')
    expect(skill, 'registry did not list zh-clinical-documents').toBeDefined()
    expect(skill?.source).toBe('featured')
    expect(skill?.name).toBe('中文临床文档模板')
    expect(skill?.description.length ?? 0).toBeGreaterThan(80)
    expect(skill?.descriptionZh?.length ?? 0).toBeGreaterThan(40)
    // 中文描述不是英文的复制 —— 那是最容易发生的「翻译」。
    expect(skill?.descriptionZh).not.toBe(skill?.description)
  })

  it('has a manifest row that does not claim third-party attribution', () => {
    const row = manifest.skills.find((entry) => entry.id === 'zh-clinical-documents')
    expect(row, 'manifest row missing').toBeDefined()
    expect(row?.source).toBe('featured')
    expect((row as { thirdParty?: string }).thirdParty).toBeUndefined()
  })

  it('keeps every section the structure contract lists', () => {
    expect(contract.templates).toHaveLength(4)
    for (const entry of contract.templates) {
      const path = join(skillDir, 'templates', entry.file)
      expect(existsSync(path), `${entry.file} missing`).toBe(true)
      const text = readFileSync(path, 'utf8')
      const headings = new Set(
        text
          .split('\n')
          .filter((line) => line.startsWith('## '))
          .map((line) => line.slice(3).trim())
      )
      const missing = entry.requiredSections.filter((section) => !headings.has(section))
      expect(missing, `${entry.file} lost sections`).toEqual([])
    }
  })

  it('uses only the three documented placeholder shapes and keeps enough citations', () => {
    for (const entry of contract.templates) {
      const text = readFileSync(join(skillDir, 'templates', entry.file), 'utf8')
      const tokens = [...text.matchAll(PLACEHOLDER)].map((match) => match[1])
      const broken = tokens.filter((token) => !allowedToken(token))
      expect(broken, `${entry.file} has placeholder shapes nobody defined`).toEqual([])
      const citations = tokens.filter((token) => token.startsWith('cite:'))
      expect(citations.length).toBeGreaterThanOrEqual(entry.minCitations)
      const fields = tokens.filter((token) => token.includes('var:'))
      // 空白骨架也要逐处留位：一份「没有占位」的骨架等于一份假装完成了的文档。
      expect(fields.length).toBeGreaterThan(10)
    }
  })

  it('says in its own body what it will not do', () => {
    const { fields, body } = parseFrontmatter(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'))
    expect(fields.name).toBe('zh-clinical-documents')
    for (const template of contract.templates) {
      expect(body.includes(template.title), `body never names ${template.title}`).toBe(true)
    }
    expect(body).toContain('{{cite:')
    expect(body).toMatch(/不做|不提供|不替代/)
  })
})
