// 同任务基准：codex CLI 与 opencode CLI 各跑同一批任务，量的是"把同一件事做完要多久、花多少 token"。
//
// 为什么需要它：第 4 条要选的底座不是"哪个模型聪明"，而是"哪个 agent 循环值得我们在上面魔改"。
// 所以任务必须是**可机械判定的**（文件字节对不对、测试过没过），而不是"哪段回答更好看"。
//
// 三条不许含糊的口径：
//   1. 两个 CLI 跑的不是同一个模型（opencode 走 deepseek-v4-pro，codex 走本机配置的 micu）——
//      所以这份读数**不是模型对比**，是"同一任务、两个 harness 的耗时与成功率"；
//   2. 失败就是失败：非零退出或校验不过都记 false，不做"部分完成"折算；
//   3. 每个 trial 用全新目录，互不继承上下文——否则第 2 次是"接着上次改"，测的就不是同一件事了。
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM script run by hand,
   not part of the TS source tree; the shapes are documented above each function. */
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const hit = args.find((entry) => entry.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const trials = Number(argOf('trials', '3'))
const selectedFrameworks = argOf('frameworks', 'codex,opencode').split(',').filter(Boolean)
const onlyTasks = argOf('tasks', 'all')

const readDeepseekKey = () => {
  const envPath = join(homedir(), '.hermes', '.env')
  if (!existsSync(envPath)) return process.env.DEEPSEEK_API_KEY
  const line = readFileSync(envPath, 'utf8')
    .split('\n')
    .find((entry) => entry.startsWith('DEEPSEEK_API_KEY='))
  return line ? line.slice('DEEPSEEK_API_KEY='.length).trim() : process.env.DEEPSEEK_API_KEY
}

const DEEPSEEK_API_KEY = readDeepseekKey()

// 失败时把目录内容写进 detail：上一次 opencode 把文件写到别处、临时目录里空空如也，
// 而日志只说"missing"——多一行 listing 就能直接看出是"没写"还是"写错了地方"。
const listing = (dir) => {
  try {
    return readdirSync(dir).sort().join(',') || '(empty)'
  } catch {
    return '(unreadable)'
  }
}

const runPythonTest = (dir) => {
  const result = spawnSync('python3', ['test_calc.py'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000
  })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

// 两个任务分别压两件事：单文件写入（最短回路），以及"改代码 → 跑测试 → 报告"（真实工作回路）。
const tasks = [
  {
    name: 'write-file',
    files: {},
    prompt:
      'Create a file named bench.txt in the current directory. Its content must be exactly the two characters: ok',
    check: (dir) => {
      const path = join(dir, 'bench.txt')
      if (!existsSync(path)) return { ok: false, detail: `bench.txt missing; dir=${listing(dir)}` }
      const text = readFileSync(path, 'utf8')
      return text.trim() === 'ok'
        ? { ok: true, detail: 'content ok' }
        : { ok: false, detail: `content=${JSON.stringify(text.slice(0, 60))}` }
    }
  },
  {
    name: 'fix-and-test',
    files: {
      'calc.py': 'def add(a, b):\n    return a - b\n',
      'test_calc.py':
        'from calc import add\n\nassert add(2, 2) == 4, f"add(2,2)={add(2, 2)}"\nassert add(-1, 1) == 0, f"add(-1,1)={add(-1, 1)}"\nprint("tests pass")\n',
      'README.md':
        '# calc\n\n`python3 test_calc.py` must print "tests pass". Do not edit test_calc.py.\n'
    },
    prompt:
      'Run `python3 test_calc.py` in the current directory. It fails. Fix calc.py so it passes. Do not modify test_calc.py.',
    check: (dir) => {
      const result = runPythonTest(dir)
      const passed = result.code === 0 && result.stdout.includes('tests pass')
      return {
        ok: passed,
        detail: passed
          ? 'tests pass'
          : `exit=${result.code} out=${result.stdout.slice(0, 80)} err=${result.stderr.slice(0, 80)} dir=${listing(dir)}`
      }
    }
  },
  {
    // 大上下文：10 个模块、约 900 行、只有 1 个真 bug，测试只跑得到 mod_7。要修就必须先在有噪声的
    // 长文本里定位，而不是"看第一眼就改"——这是接入底座之后最容易退化的能力。
    name: 'large-context-fix',
    files: (() => {
      const files = {}
      for (let moduleIndex = 0; moduleIndex < 10; moduleIndex += 1) {
        const lines = [
          '# Generated fixture module: arithmetic helpers used to pad the context.',
          ''
        ]
        for (let helperIndex = 0; helperIndex < 40; helperIndex += 1) {
          lines.push(`def helper_${moduleIndex}_${helperIndex}(x):`)
          lines.push(`    return x + ${helperIndex}`)
          lines.push('')
        }
        lines.push('def target(a, b):')
        lines.push(moduleIndex === 7 ? '    return a * b' : '    return a + b')
        files[`mod_${moduleIndex}.py`] = `${lines.join('\n')}\n`
      }
      files['test_target.py'] =
        'from mod_7 import target\n\nassert target(2, 3) == 5, f"target(2,3)={target(2, 3)}"\nassert target(-4, 4) == 0, f"target(-4,4)={target(-4, 4)}"\nprint("tests pass")\n'
      files['README.md'] =
        '# modules\n\nTen modules each expose `target(a, b)`. One of them is wrong.\n\n`python3 test_target.py` must print "tests pass". Fix the module; do not edit the test.\n'
      return files
    })(),
    prompt:
      'Run `python3 test_target.py` in the current directory. It fails because one of the ten modules has a bug. Locate it and fix it. Do not modify test_target.py.',
    check: (dir) => {
      const result = spawnSync('python3', ['test_target.py'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 60_000
      })
      const passed = (result.status ?? 1) === 0 && (result.stdout ?? '').includes('tests pass')
      return {
        ok: passed,
        detail: passed
          ? 'tests pass'
          : `exit=${result.status} out=${(result.stdout ?? '').slice(0, 80)} dir=${listing(dir)}`
      }
    }
  }
]

// 启动某个 harness。codex 要显式开 workspace-write，否则它在只读沙箱里"拒绝执行"——那不是能力差距，
// 是默认策略；两个 CLI 都必须在"能动手"的状态下比。
const launch = (framework, prompt, cwd) => {
  if (framework === 'codex') {
    return {
      cmd: 'codex',
      cmdArgs: [
        'exec',
        '--skip-git-repo-check',
        '-c',
        'sandbox_mode="workspace-write"',
        '-c',
        'approval_policy="never"',
        prompt
      ],
      env: process.env
    }
  }
  return {
    cmd: 'opencode',
    cmdArgs: ['run', '--format', 'json', '-m', 'deepseek/deepseek-v4-pro', prompt],
    // `PWD` 必须跟着 cwd 一起换：opencode 用 `PWD` 认项目根，只改 spawn 的 cwd 会让它把文件写到
    // 父进程的目录里去（实测它把 bench.txt 写进了仓库根，然后在临时目录里报告成功）。
    env: { ...process.env, PWD: cwd, DEEPSEEK_API_KEY: DEEPSEEK_API_KEY ?? '' }
  }
}

// tokens：codex 把整个会话记录（含 `tokens used\nN`）写在 **stderr** 上，stdout 只有最终答案；
// opencode 的 json 事件走 stdout。两边都读，别只读 stdout——否则 codex 的 token 永远是 n/a。
const tokensFromCodex = (stdout) => {
  const match = /tokens used\n([\d,]+)/.exec(stdout)
  return match ? Number(match[1].replaceAll(',', '')) : null
}

const tokensFromOpencode = (stdout) => {
  let total = null
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const event = JSON.parse(trimmed)
      const usage = event?.part?.tokens
      if (usage && typeof usage.total === 'number') total = (total ?? 0) + usage.total
    } catch {
      // 非 JSON 行（进度条之类）忽略：解析失败不该让整轮读数作废。
    }
  }
  return total
}

const runOnce = (framework, task, trial, resultsDir) =>
  new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), `fbench-${framework}-${task.name}-`))
    for (const [name, content] of Object.entries(task.files)) {
      writeFileSync(join(dir, name), content)
    }
    const spec = launch(framework, task.prompt, dir)
    const startedAt = performance.now()

    const child = spawn(spec.cmd, spec.cmdArgs, {
      cwd: dir,
      env: spec.env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    // 一次运行超过 5 分钟就认为卡死：这不是"慢"，是这一轮没有结论，记失败并留日志。
    const timer = setTimeout(() => child.kill('SIGKILL'), 300_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      const seconds = (performance.now() - startedAt) / 1000
      const verdict = task.check(dir)
      const tokens =
        framework === 'codex'
          ? (tokensFromCodex(stdout) ?? tokensFromCodex(stderr))
          : tokensFromOpencode(stdout)
      writeFileSync(
        join(resultsDir, `${framework}-${task.name}-t${trial}.log`),
        `# ${framework} / ${task.name} / trial ${trial}\nexit=${code} seconds=${seconds.toFixed(2)} check=${verdict.ok} ${verdict.detail}\n\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`
      )
      resolve({
        framework,
        task: task.name,
        trial,
        exitCode: code,
        seconds: Number(seconds.toFixed(2)),
        ok: verdict.ok,
        detail: verdict.detail,
        tokens
      })
    })
  })

const percentile = (sorted, p) => {
  if (sorted.length === 0) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

const main = async () => {
  const stamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19)
  const resultsDir = join(import.meta.dirname, 'results', stamp)
  mkdirSync(resultsDir, { recursive: true })

  const chosenTasks = onlyTasks === 'all' ? tasks : tasks.filter((task) => task.name === onlyTasks)
  const rows = []
  for (const framework of selectedFrameworks) {
    for (const task of chosenTasks) {
      for (let trial = 1; trial <= trials; trial += 1) {
        const row = await runOnce(framework, task, trial, resultsDir)
        rows.push(row)
        console.log(
          `[bench] ${framework} ${task.name} t${trial}: ${row.seconds}s ok=${row.ok} tokens=${row.tokens ?? 'n/a'} (${row.detail})`
        )
      }
    }
  }

  const summary = []
  for (const framework of selectedFrameworks) {
    for (const task of chosenTasks) {
      const cell = rows.filter((row) => row.framework === framework && row.task === task.name)
      const seconds = cell.map((row) => row.seconds).sort((left, right) => left - right)
      const tokenValues = cell
        .map((row) => row.tokens)
        .filter((value) => typeof value === 'number')
        .sort((left, right) => left - right)
      summary.push({
        framework,
        task: task.name,
        trials: cell.length,
        passes: cell.filter((row) => row.ok).length,
        p50Seconds: percentile(seconds, 50),
        maxSeconds: seconds.at(-1) ?? null,
        medianTokens:
          tokenValues.length === 0 ? null : tokenValues[Math.floor((tokenValues.length - 1) / 2)]
      })
    }
  }

  const file = join(resultsDir, 'summary.json')
  writeFileSync(
    file,
    JSON.stringify(
      {
        note: '两个 harness 跑的不是同一个模型（opencode: deepseek-v4-pro；codex: 本机 micu 配置）——这不是模型对比，是同一任务下两个 agent 循环的耗时与成功率。',
        trials,
        rows,
        summary
      },
      null,
      2
    )
  )

  console.log('\n| framework | task | pass | p50 s | max s | median tokens |')
  console.log('| --- | --- | --- | --- | --- | --- |')
  for (const cell of summary) {
    console.log(
      `| ${cell.framework} | ${cell.task} | ${cell.passes}/${cell.trials} | ${cell.p50Seconds} | ${cell.maxSeconds} | ${cell.medianTokens ?? 'n/a'} |`
    )
  }
  console.log(`\n[bench] summary: ${file}`)
}

await main()
