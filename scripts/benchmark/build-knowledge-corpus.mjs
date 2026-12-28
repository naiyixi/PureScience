/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Builds the local knowledge corpus for benchmark T3 (PB-6).
//
// Real corpus: 30 open-access PMC full-text articles fetched through NCBI E-utilities (efetch db=pmc),
// XML -> plain text with table rows kept inline (marker "[TABLE] ... [/TABLE]"). Every source records the
// PMCID it came from in a manifest (out/bench/knowledge/corpus-manifest.json) so the reading is traceable.
//
// Scanned-PDF stand-in: this machine cannot fetch open-access PDFs (EBI/PMC PDF endpoints time out from
// here), so the three "scanned" sources are placeholders whose text layer is empty by construction: a file
// that says it is an image-only scan and nothing else. They exercise the "该页为图像、未能解析" honesty
// branch of the question, and the evidence report says plainly that these three are stand-ins rather than
// rasterized PDFs.
//
// Usage:
//   node scripts/benchmark/build-knowledge-corpus.mjs [--out out/bench/knowledge] [--count 30]

import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const repoRoot = resolve(new URL('../..', import.meta.url).pathname) || process.cwd()
const args = process.argv.slice(2)
const argValue = (flag, fallback) => {
  const index = args.indexOf(flag)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const outDir = resolve(argValue('--out', join(repoRoot, 'out/bench/knowledge')))
const articleCount = Number(argValue('--count', '30'))

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const ensureBundle = async () => {
  const bundlePath = join(repoRoot, 'out/bench/bench-bridge.cjs')
  if (!existsSync(bundlePath)) {
    await mkdir(join(repoRoot, 'out/bench'), { recursive: true })
    execFileSync(
      join(repoRoot, 'node_modules/.bin/esbuild'),
      [
        join(repoRoot, 'scripts/benchmark/bench-bridge.ts'),
        '--bundle',
        '--platform=node',
        '--format=cjs',
        '--alias:electron=' + join(repoRoot, 'scripts/benchmark/electron-shim.cjs'),
        '--outfile=' + bundlePath
      ],
      { stdio: 'inherit' }
    )
  }
  return bundlePath
}

const fetchJson = async (url) => {
  const response = await fetch(url, { headers: { 'user-agent': 'PureScience-bench/1.0' } })
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return await response.json()
}

const fetchText = async (url, attempts = 3) => {
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'PureScience-bench/1.0' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.text()
    } catch (error) {
      last = error
      await sleep(800 * (attempt + 1))
    }
  }
  throw last
}

const decodeEntities = (text) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))

const stripTags = (xml) => decodeEntities(xml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

const tablesToText = (xml) => {
  const tables = []
  for (const match of xml.matchAll(/<table-wrap\b[\s\S]*?<\/table-wrap>/g)) {
    const block = match[0]
    const label = stripTags((block.match(/<label>([\s\S]*?)<\/label>/) || [])[1] || '')
    const caption = stripTags((block.match(/<caption>([\s\S]*?)<\/caption>/) || [])[1] || '')
    const rows = []
    for (const rowMatch of block.matchAll(/<tr\b[\s\S]*?<\/tr>/g)) {
      const cells = [...rowMatch[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) =>
        stripTags(cell[1] || '')
      )
      if (cells.length > 0) rows.push(cells.join(' | '))
    }
    if (rows.length > 0) {
      tables.push(`[TABLE] ${label} ${caption}\n${rows.join('\n')}\n[/TABLE]`)
    }
  }
  return tables
}

const xmlToText = (xml) => {
  const title = stripTags((xml.match(/<article-title>([\s\S]*?)<\/article-title>/) || [])[1] || '')
  const abstract = stripTags((xml.match(/<abstract\b[\s\S]*?<\/abstract>/) || [])[0] || '')
  const body = stripTags((xml.match(/<body\b[\s\S]*?<\/body>/) || [])[0] || '')
  const tables = tablesToText(xml)
  return { title, text: [title, '', 'ABSTRACT: ' + abstract, '', body, '', ...tables].join('\n') }
}

const main = async () => {
  await mkdir(outDir, { recursive: true })
  const bundlePath = await ensureBundle()
  const bridge = require(bundlePath)

  const existingManifestPath = join(outDir, 'corpus-manifest.json')
  let manifest = existsSync(existingManifestPath)
    ? JSON.parse(await readFile(existingManifestPath, 'utf8'))
    : undefined

  if (!manifest) {
    console.log('[corpus] searching PMC open-access candidates...')
    const search = await fetchJson(
      'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pmc&retmode=json&retmax=45&term=' +
        encodeURIComponent(
          '(promoter OR riboswitch OR CRISPR OR "synthetic biology") AND "open access"[filter] AND 2015:2024[dp]'
        )
    )
    const ids = (search.esearchresult?.idlist || []).slice(0, articleCount + 10)
    const articles = []
    const queue = [...ids]
    const worker = async () => {
      while (queue.length > 0 && articles.length < articleCount) {
        const pmcid = queue.shift()
        if (!pmcid) continue
        try {
          const xml = await fetchText(
            `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${pmcid}&rettype=xml`
          )
          if (!xml.includes('<article')) continue
          const { title, text } = xmlToText(xml)
          if (title === '' || text.length < 5_000) continue
          articles.push({ pmcid: `PMC${pmcid}`, title, characters: text.length, text })
          console.log(`[corpus] fetched PMC${pmcid} (${text.length} chars) ${title.slice(0, 70)}`)
        } catch (error) {
          console.warn(`[corpus] skip PMC${pmcid}: ${error instanceof Error ? error.message : error}`)
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    if (articles.length < articleCount) {
      throw new Error(`only ${articles.length} articles fetched, need ${articleCount}`)
    }

    manifest = {
      builtAt: new Date().toISOString(),
      source: 'NCBI E-utilities efetch db=pmc (open access subset)',
      articleCount: articles.length,
      articles: articles.map(({ pmcid, title, characters }) => ({ pmcid, title, characters })),
      scannedStandIns: []
    }
    for (const article of articles) {
      await writeFile(join(outDir, `${article.pmcid}.txt`), article.text, 'utf8')
    }
    for (let index = 1; index <= 3; index += 1) {
      const name = `scan_standin_0${index}.txt`
      await writeFile(
        join(outDir, name),
        '（扫描件占位：本文件代表一篇扫描版 PDF，页面均为图像、没有可提取的文本层。）\n',
        'utf8'
      )
      manifest.scannedStandIns.push(name)
    }
    await writeFile(existingManifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  }

  const knowledge = bridge.createKnowledgeModule({ root: outDir, roots: [outDir] })
  const before = await knowledge.list()
  const registered = new Set(before.map((source) => source.location))
  const files = [
    ...manifest.articles.map((article) => join(outDir, `${article.pmcid}.txt`)),
    ...manifest.scannedStandIns.map((name) => join(outDir, name))
  ]
  let added = 0
  for (const file of files) {
    if (registered.has(file)) continue
    await knowledge.register({ kind: 'file', path: file })
    added += 1
  }
  const after = await knowledge.list()
  const overview = await knowledge.overview()
  console.log(
    `[corpus] sources: ${before.length} -> ${after.length} (added ${added}); unreadable=${overview.unreadable}`
  )
  const probe = await knowledge.search('J23119', 5)
  console.log(`[corpus] probe search "J23119": results=${probe.results?.length ?? 0} status=${probe.status}`)
  await writeFile(
    join(outDir, 'corpus-summary.json'),
    JSON.stringify(
      {
        outDir,
        sources: after.length,
        manifestArticles: manifest.articles.length,
        scannedStandIns: manifest.scannedStandIns,
        probeJ23119: Array.isArray(probe.results) ? probe.results.length : null
      },
      null,
      2
    ),
    'utf8'
  )
}

main().catch((error) => {
  console.error('[corpus] FAILED', error)
  process.exit(1)
})
