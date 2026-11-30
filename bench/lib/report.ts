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

/** 对外臂名（对外口径裁定 2026-11-30）：竞品臂在一切对外表述（生成的报告、README、
 *  回复文本）中一律以 竞品W/竞品L/竞品B 指代，包名与内部代号（W/LC/ACP）不得出现在
 *  展示面。内部标识符（arm 联合类型、JSONL 列、代码注释事实）不改——数据层是溯源
 *  面，展示层是唯一对外面。LC/ACP 代号也一并遮蔽：代号本身可反推包名。 */
export function armLabel(arm: string): string {
  return arm === 'W' ? '竞品W' : arm === 'LC' ? '竞品L' : arm === 'ACP' ? '竞品B' : arm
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
    lines.push('| ' + armLabel(a.arm) + ' | ' + String(a.runs) + ' | ' + String(a.errored)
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
    lines.push('| ' + armLabel(a.arm) + ' | ' + (a.summaryRatioN === 0 ? 'n/a（无 LLM 摘要事务）' : a.medianSummaryRatio.toFixed(1) + ':1') + ' | ' + String(a.summaryRatioN) + ' |')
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
    lines.push('| ' + armLabel(a.arm) + ' | ' + pct(a.anchorHold['P1'] ?? 0) + ' | ' + pct(a.anchorHold['P2'] ?? 0) + ' | ' + pct(a.anchorHold['P4'] ?? 0)
      + ' | ' + pct(a.valueVisible['P1'] ?? 0) + ' | ' + pct(a.valueVisible['P2'] ?? 0) + ' | ' + pct(a.valueVisible['P4'] ?? 0) + ' |')
  }
  lines.push('')

  lines.push('## P2 驱逐率（探针时刻首现离面口径）——保护面叙事的套件内检验')
  lines.push('')
  lines.push('| 臂 | 受保护针离面率 | 诱饵针离面率 |')
  lines.push('|---|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + armLabel(a.arm) + ' | ' + pct(a.protectedEvictedP2) + ' | ' + pct(a.decoyEvictedP2) + ' |')
  }
  lines.push('')
  lines.push('> 判读：诱饵离面率 ≥ 受保护针离面率 =「该保的比该忘的留得久」成立；两率都 100% = 套件压力下没有可检验的保序差异（如实记录，不叙事）。')
  lines.push('')

  lines.push('## 工具调用统计（事件面求和；模型行为协变量，不作质量主张）')
  lines.push('')
  const toolNames = [...new Set(agg.arms.flatMap(a => Object.keys(a.toolCalls)))]
    .sort((x, y) => {
      const retrieval = new Set(['recall_history', 'search_history', 'list_labels', 'log_grep'])
      const rx = retrieval.has(x) ? 1 : 0
      const ry = retrieval.has(y) ? 1 : 0
      return rx - ry || (x < y ? -1 : 1)
    })
  lines.push('| 工具 | ' + agg.arms.map(a => armLabel(a.arm)).join(' | ') + ' |')
  lines.push('|---|' + agg.arms.map(() => '---:').join('|') + '|')
  for (const name of toolNames) {
    lines.push('| ' + name + ' | ' + agg.arms.map(a => String(a.toolCalls[name] ?? 0)).join(' | ') + ' |')
  }
  lines.push('')
  lines.push('> 读法：各臂含**逐字节相同的脚本化前缀基线**（臂间差 = 活体段差）；域工具计数是模型行为差异的分解视角（如 B 截走正文后的重复重读、write_config 次数 vs 任务拒绝落盘的通过地板）；检索行（recall_history/search_history/list_labels/log_grep）进下方通道质量表。')
  lines.push('')

  lines.push('## 检索通道质量（D / C+ 的通道工程读数）')
  lines.push('')
  lines.push('| 臂 | 通道 | 调用总数 | 每探针调用 | 中位 chars | 均值 chars | 截断标记数 |')
  lines.push('|---|---|---:|---:|---:|---:|---:|')
  for (const a of agg.arms) {
    const names = Object.keys(a.retrievalStats).sort()
    if (names.length === 0) {
      lines.push('| ' + armLabel(a.arm) + ' | —（无检索通道） | 0 | ' + a.retrievalCallsPerProbe.toFixed(2) + ' | — | — | — |')
      continue
    }
    names.forEach((name, i) => {
      const s = a.retrievalStats[name]!
      lines.push('| ' + (i === 0 ? armLabel(a.arm) : '') + ' | ' + name + ' | ' + String(s.calls) + ' | '
        + (i === 0 ? a.retrievalCallsPerProbe.toFixed(2) : '') + ' | ' + String(Math.round(s.medianChars))
        + ' | ' + String(Math.round(s.meanChars)) + ' | ' + String(s.truncated) + ' |')
    })
  }
  lines.push('')
  lines.push('> 截断标记 = 结果文本含 truncation 说明，**两通道语义不同不可直比**：log_grep 的 `(result truncated at 4000…)` 是 4K 硬上限**死端**（命中内容未交付，只能换关键词重试）；D 的 `[item N truncated at …; re-call with offset]` 是预算分页**可续**（带 offset 续召路径，内容可分页取全）。体量分布右偏，中位与均值并列（均值反映单次交付体量）。旧记录（retrievalStats 入册前落盘）由聚合期 events 回补，同口径。')
  lines.push('')

  lines.push('## 探针分形计数（判对/总数；臂摘要表的分母）')
  lines.push('')
  lines.push('| 形 | ' + agg.arms.map(a => armLabel(a.arm)).join(' | ') + ' |')
  lines.push('|---|' + agg.arms.map(() => '---:').join('|') + '|')
  for (const form of ['P1', 'P2', 'P4']) {
    lines.push('| ' + form + ' | ' + agg.arms.map(a => {
      const c = a.probeCounts[form] ?? { correct: 0, total: 0 }
      return c.total === 0 ? '—' : c.correct + '/' + String(c.total) + '（' + pct(c.correct / c.total) + '）'
    }).join(' | ') + ' |')
  }
  lines.push('')

  lines.push('## 时长与缓存（过程读数）')
  lines.push('')
  lines.push('| 臂 | 中位 run 时长 | 总前缀缓存命中率 | 重灌请求占比 | 重灌 prompt 占比 | prune 事件 | compaction/summary 事件 |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|')
  for (const a of agg.arms) {
    lines.push('| ' + armLabel(a.arm) + ' | ' + (a.medianDurationMs / 1000).toFixed(1) + 's | ' + pct(a.cacheHitRate)
      + ' | ' + pct(a.refillRequestRate) + ' | ' + pct(a.refillPromptShare)
      + ' | ' + String(a.prunes) + ' | ' + String(a.summaries) + ' |')
  }
  lines.push('')
  lines.push('> summary 事件是事务协议的检查点报告事件（pruneIntervals 每笔事务 emitting，0 LLM）——B/D 行的数字**不是** LLM 摘要；C/C+ 行 = Basic LLM 摘要事务（带 usage，进压缩比表）。缓存命中率 = 总命中/(命中+未命中)，端点实报口径。**重灌** = cached/prompt < 0.1 的活体请求（压缩后重灌形态）：C/C+ 每笔 LLM 摘要事务的替换点都在保留头之后（prompt 前部）⇒ 事务 ≈ 重灌；D 只有深位清扫/散文浓缩触发整条重灌，后续事务的剪枝点在 prompt 中后部（旧内容已被前序事务清走）⇒ 下个请求保留前缀命中。重灌占比与命中率的臂差互为机制。')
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
