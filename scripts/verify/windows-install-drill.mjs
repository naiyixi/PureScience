/* eslint-disable @typescript-eslint/explicit-function-return-type */

// Windows 安装验证车道的两步选择逻辑：选「装哪个版本」、选「用哪个安装包」。
//
// 为什么从这里长出来：这两步原来写在 workflow 的 pwsh 里，本机跑不了、也没有断言，
// 于是选错了只能等 Windows 车道跑完才知道。2026-11-29 就是这么红的 ——
// 滚动发布的 `nightly` 预发布在 `releases?per_page=10` 里排第一，被当成了「新版」；
// 而旧版产物用子串 `*2.33.12*-win-x64-setup.exe` 去挑，正好也命中了
// `...-2.33.12-nightly.g4533bd4-win-x64-setup.exe`（`-` 排在 `w` 前面），
// 结果「装旧版」和「升级到新版」拿的是同一个文件，版本当然不会变。
//
// 两条判据，各自一份断言：
//   1. 只认已发布、非草稿、非预发布的 tag —— 滚动预发布不是版本；
//   2. 产物名按版本段**逐字锚定到结尾** —— 带后缀（nightly.g<sha>）的同基础版本不算。
//
// CLI（workflow 用它，输出写进 GITHUB_ENV）：
//   node scripts/verify/windows-install-drill.mjs resolve --releases releases.json [--old vX] [--new vY]
//   node scripts/verify/windows-install-drill.mjs pick --dir <下载目录> --version vX

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 滚动预发布的 tag —— 它每次都指向「最近一次主干构建」，不是一个可升级的版本。 */
const ROLLING_TAGS = new Set(['nightly'])

const SETUP_SUFFIX = '-win-x64-setup.exe'

/**
 * 选出这次演练的两端：先装的旧版本 → 升级到的新版本。
 * @param {{ releases?: Array<{tag_name?: string, draft?: boolean, prerelease?: boolean}>, oldVersion?: string, newVersion?: string }} input
 * @returns {{ oldVersion: string, newVersion: string, source: 'input' | 'repository', eligible: string[] }}
 */
export function resolveDrillVersions({ releases, oldVersion = '', newVersion = '' }) {
  const eligible = (Array.isArray(releases) ? releases : [])
    .filter((release) => release && !release.draft && !release.prerelease)
    .map((release) => String(release.tag_name ?? '').trim())
    .filter((tag) => tag.length > 0 && !ROLLING_TAGS.has(tag.toLowerCase()))

  const pinnedOld = String(oldVersion ?? '').trim()
  const pinnedNew = String(newVersion ?? '').trim()

  if (pinnedOld || pinnedNew) {
    const oldResolved = pinnedOld || eligible[1]
    const newResolved = pinnedNew || eligible[0]
    if (!oldResolved || !newResolved) {
      throw new Error(
        `need two published releases to drill an upgrade, found ${eligible.length} (${eligible.join(', ') || 'none'})`
      )
    }
    return { oldVersion: oldResolved, newVersion: newResolved, source: 'input', eligible }
  }

  if (eligible.length < 2) {
    throw new Error(
      `need two published releases to drill an upgrade, found ${eligible.length} (${eligible.join(', ') || 'none'})`
    )
  }
  return { oldVersion: eligible[1], newVersion: eligible[0], source: 'repository', eligible }
}

/**
 * 在下载到的产物名里挑出**属于这个版本**的安装包。
 * 匹配的是结尾 `-<version>-win-x64-setup.exe`，所以 `-2.33.12-nightly.g4533bd4-win-x64-setup.exe`
 * 对版本 2.33.12 不成立（它在版本号后面还有东西）。
 * @param {string[]} names
 * @param {string} version
 * @returns {string | null}
 */
export function pickSetupForVersion(names, version) {
  const bare = String(version ?? '')
    .trim()
    .replace(/^v/i, '')
  if (!bare) return null
  const target = `-${bare}${SETUP_SUFFIX}`.toLowerCase()
  const hits = (Array.isArray(names) ? names : [])
    .map((name) => String(name ?? ''))
    .filter((name) => name.toLowerCase().endsWith(target))
  if (hits.length > 1) {
    throw new Error(`ambiguous installers for ${version}: ${hits.join(', ')}`)
  }
  return hits[0] ?? null
}

/** 把一段 JSON 里的发布列表读成 resolveDrillVersions 要的形状（只取用得到的三个字段）。 */
export function releasesFromApiJson(value) {
  const list = Array.isArray(value) ? value : []
  return list.map((release) => ({
    tag_name: release?.tag_name,
    draft: release?.draft,
    prerelease: release?.prerelease
  }))
}

function parseArgs(argv) {
  const args = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) {
        args[key] = true
      } else {
        args[key] = next
        index += 1
      }
    } else {
      args._.push(token)
    }
  }
  return args
}

function runCli(argv) {
  const [command] = argv
  const args = parseArgs(argv.slice(1))

  if (command === 'resolve') {
    const jsonPath = typeof args.releases === 'string' ? args.releases : ''
    const releases = jsonPath ? releasesFromApiJson(JSON.parse(readFileSync(jsonPath, 'utf8'))) : []
    const resolved = resolveDrillVersions({
      releases,
      oldVersion: typeof args.old === 'string' ? args.old : '',
      newVersion: typeof args.new === 'string' ? args.new : ''
    })
    process.stderr.write(
      `[windows-install-drill] ${resolved.source}: ${resolved.oldVersion} -> ${resolved.newVersion} ` +
        `(eligible: ${resolved.eligible.join(', ') || 'none'})\n`
    )
    process.stdout.write(`OLD_VERSION=${resolved.oldVersion}\nNEW_VERSION=${resolved.newVersion}\n`)
    return 0
  }

  if (command === 'pick') {
    const dir = typeof args.dir === 'string' ? args.dir : ''
    const version = typeof args.version === 'string' ? args.version : ''
    if (!dir || !version) throw new Error('pick needs --dir and --version')
    const names = readdirSync(dir)
    const picked = pickSetupForVersion(names, version)
    if (!picked) {
      throw new Error(
        `no installer for ${version} in ${dir} (saw: ${names.join(', ') || 'nothing'})`
      )
    }
    process.stdout.write(join(dir, picked) + '\n')
    return 0
  }

  process.stderr.write('usage: windows-install-drill.mjs resolve|pick [options]\n')
  return 2
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]

if (invokedDirectly) {
  try {
    process.exitCode = runCli(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(
      `[windows-install-drill] ${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  }
}
