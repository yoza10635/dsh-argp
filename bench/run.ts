/**
 * bench CLI。
 *
 * 用法：
 *   npm run bench:smoke                          # 全脚本化，1 题 × 4 臂 × 1 种子，CI 可跑
 *   npm run bench                                # 活体（BENCH_LLM_BASE / BENCH_LLM_MODEL / BENCH_TEMPERATURE）
 *   npm run bench:report -- --from <runs.jsonl>  # 从落盘重聚合出报告
 *
 * 产物：bench/out/<stamp>/runs.jsonl（每 run 一行，含 scores+analysis）+ report.md。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { runOne } from './lib/runner.ts'
import { analyzeRun } from './lib/analyze.ts'
import { scoreRun } from './lib/scorer.ts'
import type { ScoredRun } from './lib/aggregate.ts'
import { aggregate } from './lib/aggregate.ts'
import { renderReport } from './lib/report.ts'
import { deriveProfile } from './lib/types.ts'
import type { Arm, RunRecord } from './lib/types.ts'
import { buildEvidenceChainTasks } from './suites/evidence-chain/tasks.ts'

function argOf(name: string): string | undefined {
  const argv = process.argv
  // 容忍重复旗标（bench:report 脚本内嵌 --from 时，用户再传 `-- --from <path>` 不误读）：
  // 值位置是另一个旗标（-- 开头）就继续找下一个同名旗标。
  let i = argv.indexOf('--' + name)
  while (i >= 0 && (i + 1 >= argv.length || argv[i + 1]!.startsWith('--'))) {
    i = argv.indexOf('--' + name, i + 1)
  }
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}

async function resolveLive(): Promise<{ base: string; model: string; temperature: number; reasoningEffort: string; thinkingKwargs?: Record<string, unknown>; enforceWindow?: boolean } | null> {
  const base = process.env['BENCH_LLM_BASE'] ?? 'http://127.0.0.1:1234/v1'
  let model = process.env['BENCH_LLM_MODEL'] ?? ''
  if (model === '') {
    try {
      const res = await fetch(base.replace(/\/+$/, '') + '/models', { signal: AbortSignal.timeout(4000) })
      const body = await res.json() as { data?: { id?: string }[] }
      model = body.data?.[0]?.id ?? ''
    } catch {
      return null
    }
  }
  if (model === '') return null
  // 用户裁定（2026-11-28）：活体质量对照用贪心解码（temperature=0）——种子语义随之
  // 变为「端点非确定性的重复观测」（vLLM 批处理下 greedy 并非逐字节确定），不再承担
  // 采样方差估计；统计功效来自任务级配对，不来自种子数。
  const temperature = Number(process.env['BENCH_TEMPERATURE'] ?? '0')
  // 思考档位（用户裁定 2026-11-28：小窗下思考 token 会挤爆输出预算）：
  //  BENCH_REASONING=off  → 不发 reasoning_effort，端点模板侧关思考（Qwen 系 enable_thinking:false）
  //  BENCH_REASONING=low/…（默认 low）→ agent options + payload reasoning_effort 同值透传
  //  BENCH_THINKING_KWARGS（可选 JSON）逐字并入 payload，覆盖 off 的默认模板参数。
  const reasoning = (process.env['BENCH_REASONING'] ?? 'low').trim()
  const thinkingKwargsRaw = process.env['BENCH_THINKING_KWARGS'] ?? ''
  let thinkingKwargs: Record<string, unknown> | undefined
  if (thinkingKwargsRaw !== '') {
    try { thinkingKwargs = JSON.parse(thinkingKwargsRaw) as Record<string, unknown> } catch { /* 非法 JSON 按缺省走 */ }
  }
  // 忠实窗口仿真开关（用户 400 语义 2026-11-28）：prompt 超声明窗的请求本地 400，
  // 不发端点——缺省关（端点物理上限吸收 + 报告过窗列披露）。
  const enforceWindow = ['1', 'true'].includes((process.env['BENCH_ENFORCE_WINDOW'] ?? '').trim().toLowerCase())
  if (reasoning === 'off') {
    return { base, model, temperature, reasoningEffort: '', thinkingKwargs: thinkingKwargs ?? { enable_thinking: false }, enforceWindow }
  }
  return { base, model, temperature, reasoningEffort: reasoning, thinkingKwargs, enforceWindow }
}

async function main(): Promise<void> {
  const mode = (argOf('mode') ?? 'smoke') as 'smoke' | 'live'
  const taskCount = Number(argOf('tasks') ?? (mode === 'smoke' ? '1' : '20'))
  const seedCount = Number(argOf('seeds') ?? (mode === 'smoke' ? '1' : '5'))
  const arms = (argOf('arms') ?? 'B,C,C+,D').split(',') as Arm[]
  const from = argOf('from')
  // 窗口阶梯：--window 旗标 > BENCH_WINDOW env > 默认 16000。套件体积随窗线性标定
  // （suiteVolumes），轮位几何跨档不变——同任务族跨窗配对，臂差按档测量（见 §窗口阶梯）。
  const windowTokens = Number(argOf('window') ?? process.env['BENCH_WINDOW'] ?? '16000')
  // --task-ids ev-4,ev-14：按题号选跑（试水/复核用；题号必须落在 --tasks 构建面内，
  // 缺一个就抛——静默少跑会让成对批缺腿）。缺省全跑。
  const onlyIds = (argOf('task-ids') ?? '').split(',').map(s => s.trim()).filter(s => s !== '')
  const profile = deriveProfile(
    windowTokens,
    Number(process.env['BENCH_MAXTOK'] ?? '8192'),
    Number(process.env['BENCH_RETAIN'] ?? '1500'),
  )

  if (from !== undefined) {
    const lines = readFileSync(from, 'utf8').split('\n').filter(l => l.trim() !== '')
    const scored = lines.map(l => JSON.parse(l) as ScoredRun)
    const agg = aggregate(scored)
    const outDir = join(from, '..')
    const reportPath = join(outDir, 'report.md')
    writeFileSync(reportPath, renderReport(agg))
    console.log('[bench] report → ' + reportPath)
    return
  }

  const live = mode === 'live' ? await resolveLive() : null
  if (mode === 'live' && live === null) {
    console.error('[bench] 活体模式需要可达端点（BENCH_LLM_BASE，默认 http://127.0.0.1:1234/v1）')
    process.exit(2)
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = join('bench', 'out', stamp)
  mkdirSync(outDir, { recursive: true })
  const jsonlPath = join(outDir, 'runs.jsonl')

  const built = buildEvidenceChainTasks(taskCount, 20261128, windowTokens)
  const tasks = onlyIds.length > 0 ? built.filter(t => onlyIds.includes(t.id)) : built
  if (onlyIds.length > 0 && tasks.length !== onlyIds.length) {
    const missing = onlyIds.filter(id => !tasks.some(t => t.id === id))
    throw new Error('bench: --task-ids 有题号不在构建面内（缺 ' + missing.join(',') + '）——构建面 ' + built.map(t => t.id).join(','))
  }
  const scored: ScoredRun[] = []
  for (const task of tasks) {
    for (const arm of arms) {
      for (let seed = 1; seed <= seedCount; seed++) {
        const record = await runOne(task, arm, seed, { mode, profile, live: live ?? undefined })
        const analysis = analyzeRun(task, arm, record)
        record.analysis = analysis
        const scores = scoreRun(task, record)
        scored.push({ record, scores })
        writeFileSync(jsonlPath, JSON.stringify({ record, scores }) + '\n', { flag: 'a' })
        const anchors = analysis.probeAnchors.map(a => a.form + (a.anchorHold ? '✓' : '✗')).join(' ')
        console.log('[bench] ' + record.runId + (record.error !== undefined ? ' ERROR: ' + record.error : '')
          + ' probes=' + scores.probes.map(p => (p.correct ? '✓' : '✗')).join('')
          + ' anchors=' + anchors
          + ' tx=' + String(analysis.protocol.compactionEnds))
      }
    }
  }

  const agg = aggregate(scored)
  const reportPath = join(outDir, 'report.md')
  writeFileSync(reportPath, renderReport(agg))
  console.log('[bench] runs → ' + jsonlPath)
  console.log('[bench] report → ' + reportPath)
  console.log('[bench] sentinel: ' + (agg.sentinel.discriminated ? 'DISCRIMINATED' : 'NOT-DISCRIMINATED') + ' · ' + agg.sentinel.detail)
}

await main()
