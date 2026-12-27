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
 *    不新增检查点、不携带 handle/内部标签（红线随 FAC-50 收窄：D-clip 判死的是
 *    handle/`rel:`/`ns:value` 这类**内部命名空间入面**；标记线内允许且必须携带
 *    工具名级找回提示 `recall_history`——公开工具名不属私有命名空间，#11 实锤
 *    无提示的桩被模型读成不可逆截断而重跑命令。具体措辞红线见 SLIM_MARKER_LINE
 *    注：无冒号、无 `→`、无 handle、无具体标签、不归因宿主）；
 *  - 几何两分（FAC-50，2026-12-23）：**arrived 通道**=统一宿主形 ARRIVED_GEOMETRY
 *    （8192 阈单参数，五形与收益闸均弃，probe7 数据门）；**wall/组剪**=CLIP_SHAPE
 *    工具族模板（160–640）+ CLIP_MIN_SAVING_CHARS 收益下限，字节不动。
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
import { SLIM_ARRIVED_HEAD_CHARS, SLIM_ARRIVED_THRESHOLD_CHARS, SLIM_ARRIVED_TAIL_CHARS } from '../constants.ts'

/** 单次事务瘦身枚数上限（事务体量与延迟的硬界；最旧优先，配重越早卸越好）。 */
export const SLIM_MAX_PER_TX = 8

/**
 * 省略标记线（FAC-50 归因桩+祈使指令，2026-12-24：**弃宿主同款样式谱系**——旧线
 * `[... tool result middle pruned ...]` 样式与宿主 pruner 逐字节同款，issue #11
 * 实锤模型把它读成宿主/工具的不可逆截断、17 枚 pwsh 调用零召回直接重跑命令。
 * 四要素=归因 dsh-argp（谁的行为谁负责）+ 公开找回通道 `recall_history`/
 * `search_history` + 祈使指令 `rather than rerun the tool call`（探针实测：祈使式
 * 找回率≈陈述式 2 倍且需指南语义在场，陈述式三变体间零差；摘工具面 0 编造安全降级）
 * + 可得性语 `the full original`（2026-12-26 探针：模型漏拍时自述「中段已剪、recall
 * 未必含」而转 grep/重跑——点明完整原文仍在，下一拍找回 Qwen 57%→77%、DeepSeek
 * 47%→64%；同批实测**指令不可挪离缺口位**：状态留中段、指令单独放结果末尾=42%，
 * 故状态与指令必须同处此线，禁拆成「中段状态 + 尾行指令」）。
 * 措辞红线（D-clip 判据 + SA1 卫生锁沿袭）：无冒号（不示范 `ns:value`）、无 `→`
 * （无 handle 绑定形态）、非 STUB_PREFIX、非 `[elided` 合并族、不含具体标签。
 * ⚠️ 宿主 pruner 自身的 marker 属宿主包（test/factor-native-prune 锁其原生行为），
 * 与本线无关、也不可改——宿主剪出的桩天然宿主归因，语义诚实。
 */
export const SLIM_MARKER_LINE = '[... middle pruned by dsh-argp, recall the full original with recall_history or search_history if needed rather than rerun the tool call ...]'

/**
 * 通道几何（FAC-50）：给出=统一宿主形（阈值单判据，族形与 min-saving 全弃）；
 * 缺省=null=CLIP_SHAPE 工具族模板 + 收益下限（wall/组剪原形）。
 */
export interface SlimChannelGeometry {
  readonly thresholdChars: number
  readonly headChars: number
  readonly tailChars: number
}

/** arrived 通道几何（固化值本体在 constants，此处为消费面别名）。 */
export const ARRIVED_GEOMETRY: SlimChannelGeometry = {
  thresholdChars: SLIM_ARRIVED_THRESHOLD_CHARS,
  headChars: SLIM_ARRIVED_HEAD_CHARS,
  tailChars: SLIM_ARRIVED_TAIL_CHARS,
}

/** 工具族（与 clip 层同源名册，禁另立）。 */
export type SlimFamily = ClipFamily

export const slimFamilyOf = clipFamilyOf

/** 桩固定占用（头+尾+标记线+预留）：候选收益核算与「已是桩形」判定共用。 */
export function slimReserveChars(family: SlimFamily): number {
  const s = CLIP_SHAPE[family]
  return s.head + s.tail + SLIM_MARKER_LINE.length + CLIP_OVERHEAD_CHARS
}

/**
 * 瘦身替换文本；`null` = 尺寸不值得瘦（几何判据）。
 * 结构：`<head>\n<标记线 省略 N 字>\n<tail>`——除标记线外全部是原文逐字。
 * `geo` 给出=统一宿主形（FAC-50 arrived 通道）：`text.length ≤ thresholdChars`
 * 判 null，**无 min-saving**（8192−5120−预留 恒 ≥2900，收益闸死文）；缺省=族形
 * 模板（wall/组剪：CLIP_SHAPE + 重叠区 + 收益下限三判据，字节沿旧）。
 */
export function slimResultText(tool: string, text: string, geo: SlimChannelGeometry | null = null): string | null {
  const overhead = SLIM_MARKER_LINE.length + 2
  if (geo !== null) {
    if (text.length <= geo.thresholdChars) return null
    const elided = text.length - geo.headChars - geo.tailChars
    if (elided <= overhead) return null // 防御：阈值配置被改到贴近保留量时 fail-closed
    return text.slice(0, geo.headChars) + '\n' + SLIM_MARKER_LINE + '〔省略 ' + elided + ' 字〕\n' + text.slice(-geo.tailChars)
  }
  const s = CLIP_SHAPE[slimFamilyOf(tool)]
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
 * `geo` 透传给 slimResultText（arrived 传 ARRIVED_GEOMETRY；wall 缺省=族形）。
 */
export function selectSlimCandidates(inputs: readonly SlimCandidateInput[], geo: SlimChannelGeometry | null = null): SlimCandidateInput[] {
  const fits: SlimCandidateInput[] = []
  for (const i of inputs) {
    if (slimResultText(i.tool, i.text, geo) !== null) fits.push(i)
  }
  fits.sort((a, b) => a.seq - b.seq)
  return fits.slice(0, SLIM_MAX_PER_TX)
}
