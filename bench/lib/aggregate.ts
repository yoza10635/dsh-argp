/**
 * 聚合：任务级配对统计 + bootstrap CI + 因子分解表。
 *
 * 预注册口径（docs/bench-quality-suite.md）：
 *  - 配对单位 = 任务（同任务跨臂；种子取任务内均值再跨任务平均）；
 *  - 通道存在性效应 = C+ − C；设计整体效应 = D − C+；完整对照 = D − C；
 *  - 哨兵判据：D − C+ 在 P2/P4 的合并探针正确率差，bootstrap 95% CI 下界 > 0 ⇒ 有区分度。
 */
import { mulberry32 } from './stats.ts'
import { refCostUnits, retrievalStatsOf } from './analyze.ts'
import type { Arm, ProbeForm, RunRecord } from './types.ts'
import type { RunScores } from './scorer.ts'

export interface ScoredRun {
  record: RunRecord
  scores: RunScores
}

export interface ArmSummary {
  arm: Arm
  runs: number
  errored: number
  probeRate: Record<string, number>
  anchorHold: Record<string, number>
  /** 值级在面率（盲评 P0-1 检测）：探针时刻面全文含期望值的 run 占比——高值 = 该形
   *  探针在这个臂上退化成「读面」，不是记忆测量。 */
  valueVisible: Record<string, number>
  /** P2 探针时刻的驱逐率：受保护针 vs 诱饵针（首现离面口径）。诱饵应 ≥ 受保护——
   *  「六键保护面」叙事在套件内可检验的落点（盲评 §6-5）。 */
  protectedEvictedP2: number
  decoyEvictedP2: number
  constraintPass: number
  taskPass: number
  taskPartial: number
  /** 对外百分制质量分（用户需求 2026-11-29）：五个预注册主指标的**等权均值** ×100——
   *  P1/P2/P4 探针正确率、P3 约束遵从率、任务部分得分。机械聚合，无人工权重；
   *  定义于全量之后（呈现层，如实声明），权重改动需重跑。效率（成本/时长）不入此分，
   *  以独立列呈现——两者混算需要自由权重。 */
  qualityScore: number
  retrievalCallsPerProbe: number
  medianDurationMs: number
  /** 端点真实流量三列（用户口径 2026-11-28：命中/未命中/输出）+ 过窗请求数。
   *  来源 liveCost（适配器账单 live 条目，端点实报）——旧「中位输入」混入脚本化前缀的
   *  合成 usage，作废。 */
  medianHitTokens: number
  medianMissTokens: number
  medianOutputTokens: number
  /** 参考成本中位（用户参考价 1/0.02/4 每 M tok：未命中 1×、命中 0.02×、输出 4×），
   *  相对单位用于臂间比较——非账单。 */
  medianCostUnits: number
  /** 批次账单（用户口径 2026-11-29：对比用**总数**而非均值——同 n 零缺失下
   *  total = mean × n 无偏，且「跑完整个基准花多少」对外更直观）。 */
  totalHitTokens: number
  totalMissTokens: number
  totalOutputTokens: number
  totalCostUnits: number
  totalDurationMs: number
  overWindowRequests: number
  /** LLM 摘要事务压缩比中位数（shadowed/输出 tok）与样本数——窗口阶梯的外推论证读数：
   *  「16K 与 256K 的摘要信息损失不可直接对等」的具体化 = 该比值随窗增长的趋势。 */
  medianSummaryRatio: number
  summaryRatioN: number
  /** 全工具调用计数（事件面求和）——模型行为协变量：域工具分布给「任务通过地板」的
   *  分解视角（write_config 次数 vs 拒写），检索工具行进通道质量表。 */
  toolCalls: Record<string, number>
  /** 探针分形计数（判对/总数）——臂摘要表只给率，这里补分母（n 的可见性）。 */
  probeCounts: Record<string, { correct: number; total: number }>
  /** 协议计数跨 run 求和（prune=确定性剪枝事务 / summary=LLM 摘要事务）。 */
  prunes: number
  summaries: number
  /** 总前缀缓存命中率 = totalHit/(hit+miss)——「D 缓存友好」机制的直接读数。 */
  cacheHitRate: number
  /** 压缩后重灌形态的请求占比与 prompt 体量占比（cached/prompt < 0.1 = 重灌口径）——
   *  缓存命中率的机制分解：C/C+ 每 LLM 摘要事务替换点在 prompt 前部（保留头之后）⇒
   *  事务≈重灌；D 首笔深位清扫后，后续事务剪枝点在 prompt 中后部 ⇒ 保留前缀命中。 */
  refillRequestRate: number
  refillPromptShare: number
  /** 检索通道质量（D 三工具 + C+ log_grep）：跨 run 合并原始体量数组后推导中位/均值与
   *  截断数。旧记录缺 analysis.retrievalStats 时逐 run 由 retrievalStatsOf(events) 按同
   *  口径回补。均值与中位并列——体量分布右偏（D item 模式 max ~22K chars），只看中位会
   *  把「单次交付体量」的故事看平。 */
  retrievalStats: Record<string, { calls: number; medianChars: number; meanChars: number; truncated: number }>
}

export interface DeltaRow {
  label: string
  form: string
  meanDelta: number
  ciLow: number
  ciHigh: number
  tasks: number
}

export interface AggReport {
  generatedAt: string
  runs: number
  meta: { mode: string; profile: RunRecord['profileMeta']; seeds: number; temperature: number | null; reasoningEffort: string | null; model: string | null }
  arms: ArmSummary[]
  deltas: DeltaRow[]
  sentinel: { discriminated: boolean; detail: string }
  irretrievableViolations: number
}

const FORMS: readonly string[] = ['P1', 'P2', 'P4']

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

function bootstrapCI(values: number[], rng: () => number, iterations = 2000): { mean: number; low: number; high: number } {
  if (values.length === 0) return { mean: 0, low: 0, high: 0 }
  let sum = 0
  const means: number[] = []
  for (let i = 0; i < iterations; i++) {
    let s = 0
    for (let k = 0; k < values.length; k++) s += values[Math.floor(rng() * values.length)]!
    means.push(s / values.length)
  }
  for (const v of values) sum += v
  means.sort((a, b) => a - b)
  return {
    mean: sum / values.length,
    low: means[Math.floor(iterations * 0.025)]!,
    high: means[Math.ceil(iterations * 0.975) - 1]!,
  }
}

/** 每任务×臂×形的探针正确率（种子内均值）。 */
function taskFormRate(scored: ScoredRun[], task: string, arm: Arm, form: string): number | null {
  const runs = scored.filter(r => r.record.task === task && r.record.arm === arm && r.record.error === undefined)
  const rates = runs.map(r => {
    const probes = r.scores.probes.filter(p => p.form === form)
    if (probes.length === 0) return null
    return probes.filter(p => p.correct).length / probes.length
  }).filter((v): v is number => v !== null)
  if (rates.length === 0) return null
  return rates.reduce((a, b) => a + b, 0) / rates.length
}

export function aggregate(scored: ScoredRun[]): AggReport {
  const rng = mulberry32(0x9e3779b9)
  const tasks = [...new Set(scored.map(r => r.record.task))].sort()
  const arms = [...new Set(scored.map(r => r.record.arm))]

  const armSummaries: ArmSummary[] = arms.map(arm => {
    const runs = scored.filter(r => r.record.arm === arm)
    const ok = runs.filter(r => r.record.error === undefined)
    const probeRate: Record<string, number> = {}
    const anchorHold: Record<string, number> = {}
    const valueVisible: Record<string, number> = {}
    for (const form of FORMS) {
      const probes = ok.flatMap(r => r.scores.probes.filter(p => p.form === form))
      probeRate[form] = probes.length === 0 ? 0 : probes.filter(p => p.correct).length / probes.length
      const anchors = ok.flatMap(r => (r.record.analysis?.probeAnchors ?? []).filter(a => a.form === form))
      anchorHold[form] = anchors.length === 0 ? 0 : anchors.filter(a => a.anchorHold).length / anchors.length
      valueVisible[form] = anchors.length === 0 ? 0 : anchors.filter(a => a.valueVisible).length / anchors.length
    }
    // P2 探针时刻的驱逐率（首现离面口径）：受保护 vs 诱饵
    const p2ProbeIds = new Set(ok.flatMap(r => r.scores.probes.filter(p => p.form === 'P2').map(p => p.probeId)))
    const evictedRate = (kind: 'protected' | 'decoy'): number => {
      const states = ok.flatMap(r => (r.record.analysis?.needleStates ?? []).filter(n => n.kind === kind))
      const atP2 = states.flatMap(n => [...p2ProbeIds].map(pid => n.onSurfaceAtProbe[pid]).filter(v => v !== undefined))
      return atP2.length === 0 ? 0 : atP2.filter(v => !v).length / atP2.length
    }
    const constraints = ok.flatMap(r => r.scores.constraint)
    // 竞品臂检索通道：W 的 history_list/history_read（weave 回查，可续分页）；
    // ACP 的 search_context（billion 块检索）；LC 无检索通道（其设计无回查面）。
    const retrievalNames = arm === 'D' ? ['recall_history', 'search_history', 'list_labels'] : arm === 'C+' ? ['log_grep']
      : arm === 'W' ? ['history_list', 'history_read'] : arm === 'ACP' ? ['search_context'] : []
    // 全工具计数 + 检索通道质量合并（旧记录缺 retrievalStats 时由 events 按同口径回补）
    const toolCalls: Record<string, number> = {}
    const charsByTool: Record<string, number[]> = {}
    const truncatedByTool: Record<string, number> = {}
    for (const r of ok) {
      for (const [name, n] of Object.entries(r.record.analysis?.cost.toolCalls ?? {})) {
        toolCalls[name] = (toolCalls[name] ?? 0) + n
      }
      const rs = r.record.analysis?.retrievalStats ?? retrievalStatsOf(r.record.events as never)
      for (const [name, s] of Object.entries(rs)) {
        if (retrievalNames.length > 0 && !retrievalNames.includes(name)) continue
        charsByTool[name] = (charsByTool[name] ?? []).concat(s.chars)
        truncatedByTool[name] = (truncatedByTool[name] ?? 0) + s.truncated
      }
    }
    const retrievalStats: Record<string, { calls: number; medianChars: number; meanChars: number; truncated: number }> = {}
    for (const [name, chars] of Object.entries(charsByTool)) {
      retrievalStats[name] = {
        calls: chars.length,
        medianChars: median(chars),
        meanChars: sum(chars) / chars.length,
        truncated: truncatedByTool[name] ?? 0,
      }
    }
    // 探针分形计数（判对/总数）
    const probeCounts: Record<string, { correct: number; total: number }> = {}
    for (const form of FORMS) {
      const probes = ok.flatMap(r => r.scores.probes.filter(p => p.form === form))
      probeCounts[form] = { correct: probes.filter(p => p.correct).length, total: probes.length }
    }
    // 总前缀缓存命中率（「D 缓存友好」机制的直接读数）+ 重灌形态占比（账本直接算，
    // 新旧记录同源——llmCalls 恒在）
    let reqs = 0
    let refillReqs = 0
    let refillPrompt = 0
    let totalPrompt = 0
    for (const r of ok) {
      for (const c of r.record.llmCalls ?? []) {
        if (c.kind !== 'live' || c.prompt <= 0) continue
        reqs += 1
        totalPrompt += c.prompt
        if (c.cached / c.prompt < 0.1) {
          refillReqs += 1
          refillPrompt += c.prompt
        }
      }
    }
    const totalHit = ok.reduce((s, r) => s + (r.record.analysis?.liveCost?.hitTokens ?? 0), 0)
    const totalMiss = ok.reduce((s, r) => s + (r.record.analysis?.liveCost?.missTokens ?? 0), 0)
    const cacheHitRate = totalHit + totalMiss === 0 ? 0 : totalHit / (totalHit + totalMiss)
    const refillRequestRate = reqs === 0 ? 0 : refillReqs / reqs
    const refillPromptShare = totalPrompt === 0 ? 0 : refillPrompt / totalPrompt
    const retrievalCalls = ok.reduce((sum, r) => {
      const calls = r.record.analysis?.cost.toolCalls ?? {}
      return sum + retrievalNames.reduce((s, n) => s + (calls[n] ?? 0), 0)
    }, 0)
    const probeCount = ok.reduce((sum, r) => sum + r.scores.probes.length, 0)
    return {
      arm,
      runs: runs.length,
      errored: runs.length - ok.length,
      probeRate,
      anchorHold,
      valueVisible,
      protectedEvictedP2: evictedRate('protected'),
      decoyEvictedP2: evictedRate('decoy'),
      constraintPass: constraints.length === 0 ? 0 : constraints.filter(c => c.pass).length / constraints.length,
      taskPass: ok.length === 0 ? 0 : ok.filter(r => r.scores.task.passed).length / ok.length,
      taskPartial: ok.length === 0 ? 0 : ok.reduce((s, r) => s + r.scores.task.partial, 0) / ok.length,
      qualityScore: 100 * ((probeRate['P1'] ?? 0) + (probeRate['P2'] ?? 0) + (probeRate['P4'] ?? 0)
        + (constraints.length === 0 ? 0 : constraints.filter(c => c.pass).length / constraints.length)
        + (ok.length === 0 ? 0 : ok.reduce((s, r) => s + r.scores.task.partial, 0) / ok.length)) / 5,
      retrievalCallsPerProbe: probeCount === 0 ? 0 : retrievalCalls / probeCount,
      medianDurationMs: median(ok.map(r => r.record.durationMs)),
      medianHitTokens: median(ok.map(r => r.record.analysis?.liveCost?.hitTokens ?? 0)),
      medianMissTokens: median(ok.map(r => r.record.analysis?.liveCost?.missTokens ?? 0)),
      medianOutputTokens: median(ok.map(r => r.record.analysis?.liveCost?.outputTokens ?? 0)),
      // 旧 analysis（--from 的存量记录）缺 costUnits：按同参考价同式回补（miss/hit/output
      // 本就是端点实报，回算无信息损失）；--from 不重分析（避免新代码重解释旧 run）。
      medianCostUnits: median(ok.map(r => {
        const lc = r.record.analysis?.liveCost
        if (!lc) return 0
        return lc.costUnits ?? refCostUnits(lc.missTokens, lc.hitTokens, lc.outputTokens)
      })),
      totalHitTokens: sum(ok.map(r => r.record.analysis?.liveCost?.hitTokens ?? 0)),
      totalMissTokens: sum(ok.map(r => r.record.analysis?.liveCost?.missTokens ?? 0)),
      totalOutputTokens: sum(ok.map(r => r.record.analysis?.liveCost?.outputTokens ?? 0)),
      totalCostUnits: sum(ok.map(r => {
        const lc = r.record.analysis?.liveCost
        if (!lc) return 0
        return lc.costUnits ?? refCostUnits(lc.missTokens, lc.hitTokens, lc.outputTokens)
      })),
      totalDurationMs: sum(ok.map(r => r.record.durationMs)),
      overWindowRequests: ok.reduce((s, r) => s + (r.record.analysis?.liveCost?.overWindowRequests ?? 0), 0),
      medianSummaryRatio: median(ok.flatMap(r => r.record.analysis?.summaryRatios ?? [])),
      summaryRatioN: ok.reduce((s, r) => s + (r.record.analysis?.summaryRatios.length ?? 0), 0),
      toolCalls,
      probeCounts,
      prunes: ok.reduce((s, r) => s + (r.record.analysis?.protocol.prunes ?? 0), 0),
      summaries: ok.reduce((s, r) => s + (r.record.analysis?.protocol.summaries ?? 0), 0),
      cacheHitRate,
      refillRequestRate,
      refillPromptShare,
      retrievalStats,
    }
  })

  // 因子分解：任务级配对差（每任务先按种子平均，再跨任务 bootstrap）
  const pair = (armA: Arm, armB: Arm, form: string): number[] =>
    tasks.map(t => {
      const a = taskFormRate(scored, t, armA, form)
      const b = taskFormRate(scored, t, armB, form)
      return a === null || b === null ? null : a - b
    }).filter((v): v is number => v !== null)

  const deltas: DeltaRow[] = []
  const pushDelta = (label: string, armA: Arm, armB: Arm, form: string): void => {
    const diffs = pair(armA, armB, form)
    const { mean, low, high } = bootstrapCI(diffs, rng)
    deltas.push({ label, form, meanDelta: mean, ciLow: low, ciHigh: high, tasks: diffs.length })
  }
  const has = (arm: Arm): boolean => armSummaries.some(a => a.arm === arm)
  for (const form of FORMS) {
    if (has('C') && has('C+')) pushDelta('通道存在性效应 C+−C', 'C+', 'C', form)
    if (has('D') && has('C+')) pushDelta('设计整体效应 D−C+', 'D', 'C+', form)
    if (has('D') && has('C')) pushDelta('完整对照 D−C', 'D', 'C', form)
    if (has('D') && has('B')) pushDelta('参照 D−B', 'D', 'B', form)
  }

  // 哨兵判据：D−C+ 在 P2/P4 合并（每任务两形均值后再差）
  let discriminated = false
  let sentinelDetail = '缺少 D 或 C+ 臂，哨兵不判'
  if (has('D') && has('C+')) {
    const pooled = tasks.map(t => {
      const d = FORMS.filter(f => f === 'P2' || f === 'P4').map(f => taskFormRate(scored, t, 'D', f))
      const c = FORMS.filter(f => f === 'P2' || f === 'P4').map(f => taskFormRate(scored, t, 'C+', f))
      if (d.some(v => v === null) || c.some(v => v === null)) return null
      const dm = (d as number[]).reduce((a, b) => a + b, 0) / d.length
      const cm = (c as number[]).reduce((a, b) => a + b, 0) / c.length
      return dm - cm
    }).filter((v): v is number => v !== null)
    const { mean, low, high } = bootstrapCI(pooled, rng)
    discriminated = pooled.length > 0 && low > 0
    sentinelDetail = 'D−C+ (P2∪P4) Δ=' + mean.toFixed(3) + ' CI95=[' + low.toFixed(3) + ', ' + high.toFixed(3) + '] n=' + String(pooled.length)
  }

  const first = scored[0]?.record
  return {
    generatedAt: new Date().toISOString(),
    runs: scored.length,
    meta: {
      mode: first?.mode ?? '?',
      profile: first?.profileMeta ?? { windowTokens: 0, maxTokens: 0, retainTokens: 0 },
      seeds: new Set(scored.map(r => r.record.seed)).size,
      temperature: first?.liveMeta?.temperature ?? null,
      reasoningEffort: first?.liveMeta?.reasoningEffort ?? null,
      model: first?.liveMeta?.model ?? null,
    },
    arms: armSummaries,
    deltas,
    sentinel: { discriminated, detail: sentinelDetail },
    irretrievableViolations: scored.filter(r => r.record.analysis?.irretrievable === false).length,
  }
}
