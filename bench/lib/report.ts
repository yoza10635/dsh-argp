/**
 * markdown 报告渲染：元数据块、臂摘要（含成本列）、因子分解表（通道效应 / 设计效应 /
 * 完整对照）、锚定前提成立率 + 值级在面率、哨兵判定。
 *
 * 诚实化纪律（盲评 P1-3/P1-4/P2-11）：smoke 模式必须在报告头声明「探针答案为脚本化
 * 构造值，质量列无测量意义」；「锚定」只叫**前提**成立率（几何前提检查，不是保持性
 * 测量——D 的散文浓缩一触发即判 P1 前提破，反直觉处必须显式写明）；成本列常驻。
 */
import type { AggReport } from './aggregate.ts'

function pct(v: number): string {
  return Math.round(v * 100) + '%'
}

function fmtDelta(d: AggReport['deltas'][number]): string {
  const sign = d.meanDelta >= 0 ? '+' : ''
  return '`' + sign + d.meanDelta.toFixed(3) + ' [' + d.ciLow.toFixed(3) + ', ' + d.ciHigh.toFixed(3) + ']`'
}

export function renderReport(agg: AggReport): string {
  const lines: string[] = []
  lines.push('# dsh-argp 质量基准报告')
  lines.push('')
  lines.push('- 生成于 ' + agg.generatedAt + ' · runs=' + String(agg.runs)
    + ' · 口径见 docs/bench-quality-suite.md（预注册，先写死后跑）')
  lines.push('- mode=' + agg.meta.mode + ' · 压力剖面 window=' + String(agg.meta.profile.windowTokens)
    + ' / retain=' + String(agg.meta.profile.retainTokens)
    + ' · 请求参数 maxTokens=' + String(agg.meta.profile.maxTokens) + '（输出预算上限，实际输出见成本列实报值）'
    + ' · seeds=' + String(agg.meta.seeds)
    + (agg.meta.temperature === null ? '' : ' · temperature=' + String(agg.meta.temperature))
    + (agg.meta.reasoningEffort === null || agg.meta.reasoningEffort === '' ? '' : ' · reasoning=' + agg.meta.reasoningEffort)
    + (agg.meta.model === null || agg.meta.model === undefined ? '' : ' · model=' + agg.meta.model))
  if (agg.meta.mode === 'smoke') {
    lines.push('')
    lines.push('> ⚠️ **smoke 模式：探针答案为脚本化构造值（四臂同答案），下列质量列不构成任何测量**——')
    lines.push('> 本报告只验证台架机制（锚定前提、事务形、通道活性）。质量主张只来自 live 模式。')
  }
  lines.push('')

  lines.push('## 臂摘要')
  lines.push('')
  lines.push('| 臂 | runs | 错误 | **质量分** | P1 | P2 | P4 | 约束遵从 | 任务通过 | 部分得分 | 每探针检索调用 | 总命中 tok | 总未命中 tok | 总输出 tok | 总参考成本 | 过窗请求 | 总时长 |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + a.arm + ' | ' + String(a.runs) + ' | ' + String(a.errored)
      + ' | **' + a.qualityScore.toFixed(1) + '**'
      + ' | ' + pct(a.probeRate['P1'] ?? 0) + ' | ' + pct(a.probeRate['P2'] ?? 0) + ' | ' + pct(a.probeRate['P4'] ?? 0)
      + ' | ' + pct(a.constraintPass) + ' | ' + pct(a.taskPass) + ' | ' + a.taskPartial.toFixed(2)
      + ' | ' + a.retrievalCallsPerProbe.toFixed(2)
      + ' | ' + (a.totalHitTokens / 1e6).toFixed(2) + 'M | ' + (a.totalMissTokens / 1e6).toFixed(2) + 'M | ' + (a.totalOutputTokens / 1e6).toFixed(2) + 'M'
      + ' | ' + a.totalCostUnits.toFixed(2)
      + ' | ' + String(a.overWindowRequests)
      + ' | ' + (a.totalDurationMs / 3600000).toFixed(2) + 'h |')
  }
  lines.push('')
  lines.push('**质量分口径**（对外百分制，0-100）：五个预注册主指标的**等权均值** ×100 = (P1 + P2 + P4 + 约束遵从 + 任务部分得分) / 5。机械聚合无人工权重；定义于 128K 全量之后（呈现层聚合，如实声明），权重改动需重跑。效率（参考成本/时长）不入此分，独立列呈现。')
  lines.push('')
  lines.push('**成本口径**（用户口径 2026-11-28/29）：命中/未命中/输出三列 = 适配器账单 live 条目的端点实报 usage（缓存命中单列；dsh-llm 契约 inputTokens 为未命中部分）。脚本化前缀轮不发端点请求、不入账——前缀上下文成本已含在活体请求 prompt 里。**对比口径用总数**（用户裁定 2026-11-29：批次账单，同 n 零缺失下 total = mean × n 无偏，对外比均值直观；中位数保留在数据层）。**总参考成本** = Σ(未命中×1 + 命中×0.02 + 输出×4)（用户参考价 1/0.02/4 每 M tok），相对单位用于臂间比较、非账单。**过窗请求** = prompt 超声明窗的请求数：端点按声明窗服务时这些请求会 400（摘要失败/step 死），本端点以 262,144 物理上限吸收（过窗暴露面见 §8-13/§10）。触发线度量基差异照旧披露：D = anchored（真实 usage + 面增量，不含工具 schema envelope）；B/C/C+ = TokenMeter（含 envelope）——只影响触发时机语义，不影响本表成本列。')
  lines.push('')
  lines.push('**摘要压缩比**（LLM 摘要事务：吞下 span tok / 吐出 summary tok；信息损失随窗增长的核心读数——跨窗档比较此值，而非直接外推臂差）：')
  lines.push('')
  lines.push('| 臂 | 中位压缩比 | 事务样本数 |')
  lines.push('|---|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + a.arm + ' | ' + (a.summaryRatioN === 0 ? 'n/a（无 LLM 摘要事务）' : a.medianSummaryRatio.toFixed(1) + ':1') + ' | ' + String(a.summaryRatioN) + ' |')
  }
  lines.push('')

  lines.push('## 因子分解（任务级配对，bootstrap 95% CI）')
  lines.push('')
  lines.push('| 效应 | 形 | Δ | CI95 | n |')
  lines.push('|---|---|---|---|---:|')
  for (const d of agg.deltas) {
    const caveat = d.form === 'P1' ? '（臂间不对称=被测差异本身，哨兵不含 P1）' : ''
    lines.push('| ' + d.label + ' | ' + d.form + caveat + ' | ' + fmtDelta(d) + ' |  | ' + String(d.tasks) + ' |')
  }
  lines.push('')

  lines.push('## 锚定**前提**成立率 + 值级在面率（事后核验；破裂 run 照记）')
  lines.push('')
  lines.push('> 「前提成立」= 设计锚定的几何前提在该 run 成立（P1：D 未散文浓缩且 ≥1 笔压缩 / C·C+ 已摘要 / B 已截走；P2：≥2 笔压缩；P4：≥1 笔压缩）——**不是**记忆保持率。')
  lines.push('> 值可见 = 探针时刻面全文含期望值：该 run 的该探针退化成「读面」（盲评 P0-1 检测器）。')
  lines.push('')
  lines.push('| 臂 | P1 前提 | P2 前提 | P4 前提 | P1 值可见 | P2 值可见 | P4 值可见 |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + a.arm + ' | ' + pct(a.anchorHold['P1'] ?? 0) + ' | ' + pct(a.anchorHold['P2'] ?? 0) + ' | ' + pct(a.anchorHold['P4'] ?? 0)
      + ' | ' + pct(a.valueVisible['P1'] ?? 0) + ' | ' + pct(a.valueVisible['P2'] ?? 0) + ' | ' + pct(a.valueVisible['P4'] ?? 0) + ' |')
  }
  lines.push('')

  lines.push('## P2 驱逐率（探针时刻首现离面口径）——保护面叙事的套件内检验')
  lines.push('')
  lines.push('| 臂 | 受保护针离面率 | 诱饵针离面率 |')
  lines.push('|---|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + a.arm + ' | ' + pct(a.protectedEvictedP2) + ' | ' + pct(a.decoyEvictedP2) + ' |')
  }
  lines.push('')
  lines.push('> 判读：诱饵离面率 ≥ 受保护针离面率 =「该保的比该忘的留得久」成立；两率都 100% = 套件压力下没有可检验的保序差异（如实记录，不叙事）。')
  lines.push('')

  lines.push('## 哨兵区分度判定')
  lines.push('')
  lines.push('- 判定：**' + (agg.sentinel.discriminated ? '有区分度（CI 下界 > 0）' : '无区分度——按预注册纪律加难或换形，不进全量结论') + '**')
  lines.push('- ' + agg.sentinel.detail)
  if (agg.irretrievableViolations > 0) {
    lines.push('- ⚠️ P4 环境不可再得性核验失败 ' + String(agg.irretrievableViolations)
      + ' run——内容仍可从域取回，P4 探针在这些 run 上无判别力')
  }
  lines.push('')
  return lines.join('\n')
}
