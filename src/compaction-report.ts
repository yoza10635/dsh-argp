/**
 * 用户可见的压缩回执文案（2026-11-27）。
 *
 * 原则：`compaction/summary.summary[].text` 会直接显示在会话 UI 的压缩节点上，读它的人
 * 是「装了插件的普通用户」，不是插件开发者。所以这里**只说人话**：
 *  - 不出现 §编号、墓碑、surface、原子、sourceEventSeqs、0-LLM 之类内部术语；
 *  - 数字统一走「万 / 千 / 个 token」，不给人看裸的 5-6 位数；
 *  - 永远带上「原文还在、可以逐字找回」这句——这是用户真正关心的安全感。
 *
 * 开发者要的精确口径（surface 记账 / 历史体量 / 区间数）留在 `host.log.info` 的 debug 行，
 * 不进 UI。
 */

import type { Session } from '@deepseek-ai/dsh-session'
import { rawEventFaces } from './log-access.js'
import { countCjkChars, estTokensFromStats } from './cjk.js'
import { DEFAULT_TOOLFACE_SHARE_THETA } from './factor/dispatch.js'

/** 压缩回执的事务类型（与 prune-tx 的 summaryKind 逐字对齐；in-place-slim = 大原子
 *  原位瘦身独立事务，不删节点只剪中段；原 kind 名 'retention-slim' 随随剪案退役更名，
 *  用户文案逐字未动）。1.x 图臂的 'graph-prune' 已随 factor-only 引擎退役——生产四个
 *  `pruneIntervals` 调用点全显式传 kind，该缺省不可达，故一并删除（历史日志里已落盘的
 *  回执是写死文本，无回读路径，不受影响）。 */
export type ReportKind = 'tombstone-merge' | 'factor-prune' | 'factor-prose' | 'injection-dedupe' | 'in-place-slim'

/** token 数的用户可读格式：>=1 万用「万」，>=1 千用「千」，否则原数。 */
export function formatTokenCount(n: number): string {
  const v = Math.max(0, Math.round(n))
  if (v >= 10_000) return (v / 10_000).toFixed(1) + ' 万 token'
  if (v >= 1_000) return (v / 1_000).toFixed(1) + ' 千 token'
  return v + ' token'
}

/**
 * 本次从可见上下文里拿掉的 token 量（**净释放**，CJK 自适应估算）。
 *
 * 口径说明（2026-11-27 rev-search 复核修正——原文档把因果说反了）：
 *  - 本函数 = 被替换节点的**全部文本面**（含 reasoning 与工具结果，`rawEventFaces` 口径）
 *    ÷ CJK 自适应密度，再**减去新检查点自身的回填价格**；
 *  - 它与**下一次真实 provider 请求的 prompt 降幅**同阶（实测：估算 ≈19.4 万 vs usage 实测
 *    194,285），因为 reasoning 与工具原文确实会从 prompt 里消失；
 *  - 它**不等于**压缩瞬间 UI「上下文使用量」的即时降幅——那个走宿主 token-meter 的
 *    `deltaTokens = 检查点价格 − shadowedTokenCount`（÷4、且 `iv.chars` 经 atomize 排除
 *    reasoning，`constants.ts:42`），要等下一发真实 usage 才回锚到我们这个量级。
 *  所以文案只能说"移出/释放了约 X 历史"，不能说"你的使用量会降 X"。
 */
export function estimateSurfaceRelease(session: Session, seqs: readonly number[], addedText = ''): number {
  let chars = 0
  let cjk = 0
  const seen = new Set<number>()
  for (const seq of seqs) {
    if (seen.has(seq)) continue
    seen.add(seq)
    for (const face of rawEventFaces(session, seq as never)) {
      chars += face.text.length
      cjk += countCjkChars(face.text)
    }
  }
  // 净释放：扣掉本次写回的占位文本（归并事务里 145 枚桩并成 31 枚，回填仍占位）。
  const addedCjk = countCjkChars(addedText)
  const net = estTokensFromStats(chars, cjk) - estTokensFromStats(addedText.length, addedCjk)
  return Math.max(0, Math.ceil(net))
}

export interface ReportStats {
  /** 事务涉及的原子/节点数（debug 口径；散文「段」也以它为准，已剔除检查点桩）。 */
  count: number
  /** 区间数（归并事务兼作"并成几条"）。 */
  intervals: number
  /** 工具调用次数 = R 原子数（组剪的用户计数；用 count 会把 A+R 一起数成 2 倍）。 */
  toolCalls?: number
  /** 本次释放的 token 净估算（estimateSurfaceRelease）。 */
  releaseTokens: number
  /** 手动 /compact 份额上下文（2026-12-08 裁定）：剪枝前一次性快照的工具面占比（0-1）。
   *  有值 = 手动回执，前导「工具内容占比 X%（低于/不低于 50%）」；缺省 = 自动路径，
   *  factor-prune/factor-prose 回执逐字节不变（份额判据是手动语义，自动文案不附会归因）。 */
  toolShare?: number
  /** 手动剪枝分母：事务开始时在面（非桩）工具调用总数，与 toolCalls 组成「已剪 N/TOTAL」
   *  ——回答「为什么才剪这些」（焦点/附件/硬保护仍在分母里）。 */
  toolCallsVisible?: number
}

/** 手动回执前导句（2026-12-08，用户裁定文案）：无份额上下文（自动路径）返回空串。
 *  比较词按**原值**判、显示位一位小数——49.6% 四舍五入成 50% 时不得渲染成「不低于」，
 *  θ=0.5 边界按 ≥ 归「不低于」（与 dispatch.ts 份额闸同判据）。 */
function shareLead(stats: ReportStats): string {
  if (stats.toolShare === undefined) return ''
  const cmp = stats.toolShare >= DEFAULT_TOOLFACE_SHARE_THETA ? '不低于' : '低于'
  return '工具内容占比 ' + (stats.toolShare * 100).toFixed(1) + '%（' + cmp + ' '
    + Math.round(DEFAULT_TOOLFACE_SHARE_THETA * 100) + '%），'
}

/**
 * 压缩回执的用户文案。句式统一为「做了什么 + 省了多少 + 原文还在」。
 *
 * 计数口径纪律（2026-11-27 rev-search 复核）：用户读到的"次/段/条"必须与他的心智模型同量纲
 * ——组剪的 atoms 含 1 枚 A + n 枚 R，直接报 atoms 会把一次调用说成"2 处工具调用"（约 2× 虚高），
 * 故组剪用 `toolCalls`（R 原子数）；散文 atoms 含被吞并的旧检查点，故由调用方剔除 X 后再传 count。
 */
export function compactionSummaryText(kind: ReportKind, stats: ReportStats): string {
  const amount = formatTokenCount(stats.releaseTokens)
  switch (kind) {
    case 'tombstone-merge':
      // 「重复的『已压缩』提示」= 此前每次压缩在原位留下的 user 检查点。文案必须点名用户真能
      // 看到的东西，否则「旧标记/墓碑」这类词本身又成了新黑话。
      return `已整理压缩记录：把 ${stats.count} 条重复的「已压缩」提示合并成 ${stats.intervals} 条（约再省 ${amount}）。原文仍在日志里，需要时可逐字找回。`
    case 'factor-prose':
      // 找回路径与组剪不同，必须点明：被浓缩的对话正文**没有标签**（贴标只作用于工具结果），
      // 所以走不了「按标签取回」那条路，只能让模型用 search_history 按内容关键词搜回原文
      // （命中受扫描上限约束、可续翻）。其余 kind 的「逐字找回」承诺由标签召回兑现，
      // 两者不是同一条路径——同一句话会让用户以为一样好找。
      // 手动（带份额，2026-12-08 用户裁定文案）：前导占比 + 「上下文已摘要」；安全感句不动。
      return stats.toolShare === undefined
        ? `已浓缩 ${stats.count} 段早期对话（约释放 ${amount}）。原文仍在日志里，需要时让模型用 search_history 按内容关键词逐字找回。`
        : shareLead(stats) + `上下文已摘要：浓缩 ${stats.count} 段早期对话（约释放 ${amount}）。原文仍在日志里，需要时让模型用 search_history 按内容关键词逐字找回。`
    case 'injection-dedupe':
      return `已清理 ${stats.count} 条重复的系统注入内容（约释放 ${amount}）。原文仍在日志里，需要时可逐字找回。`
    case 'factor-prune':
      // 手动（带份额，2026-12-08）：前导占比 + 「已剪 N/TOTAL」——份额 ≥50% 时这一句
      // 就是「没做摘要」的拒因（用户按了 /compact 只见剪工具，前导给出为什么）。
      // TOTAL=事务开始在面工具数（焦点/附件/硬保护仍在分母里，顺带回答「才剪这么点」）；
      // Math.max 防桩克隆把 N 顶过 TOTAL 的口径毛刺。
      if (stats.toolShare !== undefined) {
        const total = Math.max(stats.toolCallsVisible ?? 0, stats.toolCalls ?? 0)
        return shareLead(stats) + `已剪 ${stats.toolCalls ?? 0}/${total} 次工具调用及其返回内容（约释放 ${amount}）。原文仍在日志里，需要时可逐字找回。`
      }
      return `已压缩 ${stats.toolCalls ?? stats.count} 次工具调用及其返回内容（约释放 ${amount}）。原文仍在日志里，需要时可逐字找回。`
    case 'in-place-slim':
      // 原位瘦身=保留内容只剪中段：用户读到的必须与「离场压缩」区分开——内容还在原位，
      // 少的是中段。
      return `已精简 ${stats.toolCalls ?? stats.count} 条较长工具输出的中段（约释放 ${amount}，头尾保留在原位）。完整内容仍在日志里，需要时可逐字找回。`
    default:
      // 未知 kind 不套用任何现成句式：宁可当场暴露，也不要给出计数口径错误的用户文案。
      throw new Error('compaction-report: unknown report kind ' + JSON.stringify(kind))
  }
}

/** 开发者 debug 行（host.log.info）：保留精确口径，不进 UI。 */
export function compactionDebugLine(
  kind: ReportKind,
  stats: ReportStats,
  extra: { shadowedTokenCount: number; historyTokens: number; historyChars: number; originEvents: number; capped?: boolean },
): string {
  return '[argp] compaction ' + kind
    + `: nodes=${stats.count} intervals=${stats.intervals}`
    + ` surface_release_est=${stats.releaseTokens} host_shadow_tokens=${extra.shadowedTokenCount}`
    + ` history_tokens=${extra.historyTokens} history_chars=${extra.historyChars} origin_events=${extra.originEvents}`
    + (extra.capped === true ? ' history_capped=1' : '')
}
