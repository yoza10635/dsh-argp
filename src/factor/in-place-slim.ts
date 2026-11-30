/**
 * 大原子原位瘦身（clip-hygiene 落地案；2026-11-30 定稿双案，同日随 D 两面成对批
 * 收敛为单案——**时机归落地**、决策归剪、表示归宿主）。pre-step 钩子对引擎活体
 * 期间**新落盘**的超阈值大 R 做原位头尾剪（宿主 tool-result-pruner 同款形态），
 * 与组剪解耦、独立成笔。原「时机归墙」随剪案（retention 态：组剪收尾追加瘦身
 * 事务）已退役——从未进配对判据（两面批 = arrived/off）也未跑过批，判据基座只
 * 留开/关单变量；本模块的几何/合法性根/双栖契约两案本就共享，随剪侧调用点删除。
 *
 * 与 C10 检查点承载形（clip-shape.ts，2.2.2 根修形态）的分工：
 *  - clip 形把被剪组的头尾预览写进**新 user 检查点**——D-clip 3v3 实锤其逐桩 handle
 *    绑定把内部标签命名空间带进模型可见面（`rel:` 路径发明 25/25），形已判死缺省关；
 *  - 本模块 = 原位形：R 本体在面上就地改成「头 + 标记线 + 尾」，**零新文本面**——
 *    不新增检查点、不携带 handle/标签/取回指引（召回语义全局在 VOCAB_NOTE_GUIDE、
 *    发现面在 label 目录），泄漏通道在结构上不存在；
 *  - 几何复用 CLIP_SHAPE 工具族模板（160–640）与 CLIP_MIN_SAVING_CHARS 收益下限：
 *    A/B 变量 = 时机与接线，不再是形状（宿主 8192/4096/1024 照搬即退化为宿主 pruner
 *    本身，argp 的增量恰在家族几何）。
 *
 * 合法性根（宿主 fold 实锤，dsh-session-format-v3-to-v4 Relationships.tool）：
 * 非 append 的 tool/result 只过 `requireTurn()`（开放轮内合法、**无步约束**）；轮间隙
 * （detectOpenTurn()===null，手动 /compact 实测形态）无合法表达 ⇒ 调用方必须拒发
 * （session-43df801e 案的根，旧 C10 tool/result 形态死于此）。
 *
 * 双栖契约（用户 2026-11-30 规格）：瘦身原子同时
 *  ①在上下文——以头尾形留在原位（callId 逐字保留，配对不破、投影不空转）；
 *  ②在召回池——原文照躺 append-only 日志（replace 只换代表面节点），原 seq 随本事务
 *    的 compaction/prune 进 shadowed 账 ⇒ 被剪账本 addPruned（在线逐枚 + 冷 resume
 *    重放同路）⇒ recall_history(原标签) 逐字全文；词表目录随事务收尾快照收录。
 *  桩文本自身不可按标签召回（宿主 pruner 同款口径；guide 的召回语义 + label 目录
 *  承载可达性，不依赖桩内信息）。
 *
 * 覆盖面纪律：只碰 R。A 面自然有界（T34 档案：单条最大 8,499 chars、>10K 零条），
 * 被定罪的 A 侧桩形态在本形中不存在。
 *
 * 文本族纪律：标记线非 `[elided` 族（consolidateTombstones 永不吞）；桩识别走
 * **结构判据**（atomize 的 replace 克隆旗标 / stubSeqs 的「root 已 shadowed」）——
 * 派生副本永不重新入候选、永不重新贴标（tagRsFromLog 排除 root≠自身的副本），
 * 不设文本前缀判据（2026-11-14 alpha3 教训：派生切片当活体 = 永久配重）。
 */
import { CLIP_MIN_SAVING_CHARS, CLIP_OVERHEAD_CHARS, CLIP_SHAPE, clipFamilyOf, type ClipFamily } from './clip-shape.ts'

/** 单次事务瘦身枚数上限（事务体量与延迟的硬界；最旧优先，配重越早卸越好）。 */
export const SLIM_MAX_PER_TX = 8

/**
 * 省略标记线（宿主 pruner `[... tool result middle pruned ...]` 的**样式**同款：
 * 纯标记、无 `ns:value`、无 handle、无调用形、非 STUB_PREFIX、非 `[elided` 合并族）。
 * ⚠️ 宿主包（dsh-compaction-tool-result-pruner）本机未装，逐字以 S4-D-14 记录 +
 * 审计条目为据；clip-hygiene 落地时以宿主源码逐字核对一次（§9 预注册脚注）。
 */
export const SLIM_MARKER_LINE = '[... tool result middle pruned ...]'

/** 工具族（与 clip 层同源名册，禁另立）。 */
export type SlimFamily = ClipFamily

export const slimFamilyOf = clipFamilyOf

/** 桩固定占用（头+尾+标记线+预留）：候选收益核算与「已是桩形」判定共用。 */
export function slimReserveChars(family: SlimFamily): number {
  const s = CLIP_SHAPE[family]
  return s.head + s.tail + SLIM_MARKER_LINE.length + CLIP_OVERHEAD_CHARS
}

/**
 * 瘦身替换文本；`null` = 尺寸不值得瘦身（含头尾重叠风险区 / 收益低于下限）。
 * 结构：`<head>\n<标记线 省略 N 字>\n<tail>`——除标记线外全部是原文逐字。
 */
export function slimResultText(tool: string, text: string): string | null {
  const s = CLIP_SHAPE[slimFamilyOf(tool)]
  const overhead = SLIM_MARKER_LINE.length + 2
  if (text.length <= s.head + s.tail + overhead) return null
  if (text.length - s.head - s.tail < CLIP_MIN_SAVING_CHARS) return null
  const elided = text.length - s.head - s.tail
  return text.slice(0, s.head) + '\n' + SLIM_MARKER_LINE + '〔省略 ' + elided + ' 字〕\n' + text.slice(-s.tail)
}

export interface SlimCandidateInput {
  seq: number
  turn: number
  tool: string
  /** 原事件逐字文本（rawEventText(root).text）。 */
  text: string
}

/**
 * 候选集（发射侧从当前表面筛完的存活 R 喂入）：文本收益判据 + 最旧优先 + 每事务上限。
 * 纯函数——面筛（stub/附件/已瘦/开轮）留在引擎侧，本模块只管「值不值得瘦、先瘦谁」。
 */
export function selectSlimCandidates(inputs: readonly SlimCandidateInput[]): SlimCandidateInput[] {
  const fits: SlimCandidateInput[] = []
  for (const i of inputs) {
    if (slimResultText(i.tool, i.text) !== null) fits.push(i)
  }
  fits.sort((a, b) => a.seq - b.seq)
  return fits.slice(0, SLIM_MAX_PER_TX)
}
