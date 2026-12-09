/**
 * 因子引擎组合根（design-2.0 §3.2）：贴标 → 排序 → plan → prune-tx 成对发射。
 *
 * 全链 0 LLM（G7 口径）：本文件无 LLM import；摘要在 prose-condenser（P6-④）。
 *
 * 账本一致性策略：**被剪账本 = shadowed 集合的投影**——发射侧零手动记账，
 * resume 重放与在线新增走同一条观察路（shadowed 取 recall.ts 的增量账本，
 * 口径与 scanShadowedSeqs 相同；A6 起不再每次 decide 全日志重扫）。
 * observeR/addPruned 由 ledger 的 rootSeq 去重保证幂等，重复观察无害。
 *
 * 可再生性采样的时序纪律（释放向，I-DIR）：**只在事件首次在线观察到时采样**
 * 文件基线；重放批（引擎挂上前的历史）不采样——启动后才 stat 到的 mtime
 * 无法区分"R 读后文件没动"与"R 读后已变又恰好没再变"，一律按未知（不可再生）。
 *
 * 装配侧不变量（argp-engine 构造器执行）：
 *  - engine='factor' ⇒ compressor/declarer/zoom 三管线不挂（1.x 遗留通道整体退位）；
 *  - R 是唯一可单独入剪序的原子；A 不单独入剪序，但随**协议组闭包**整组离场
 *    （A+R 一起换成 user 检查点；半截 A 另有 forced 通路）。
 */
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { isCompactCheckpointSource, toolPairingBalancedAfter, CompactionId, type CompactionResult } from '@deepseek-ai/dsh-compaction'
import { asSeq, asSeqs, detectOpenTurn, eventText, rawEventText, resolveRootSeqs, sessionEvents } from '../log-access.ts'
import { shadowedSeqsOf } from '../recall.ts'
import type { SeqSet } from '../seq-bitset.ts'
import { DEFAULT_CHARS_PER_TOKEN, DEFAULT_FOCAL_TURNS, DEFAULT_VOCAB_TOP_N, FACTOR_COMPACTED_MARKER, FACTOR_PROSE_KEEP_MIN_CHARS, FACTOR_PROSE_KEEP_QUOTE_MAX, FACTOR_STUB_RUN_MIN, FOCUS_GROUP_CAP, FOCUS_QUOTA_BUDGET_RATIO, FOCUS_QUOTA_GROUPS, FOCUS_TURN_SHARE_THRESHOLD, VOCAB_NOTE_MARKER, shadowedTokensOf } from '../constants.ts'
import { visibleCharStats } from '../budget.ts'
import { estTokensFromStats } from '../cjk.ts'
import { proseTextOf } from './prose-scan.ts'
import { pruneIntervals, type PruneTxHost } from '../prune-tx.ts'
import type { Atom } from '../argp-types.ts'
import { focalLabels, hasAttachmentBlocks, sessionCwdFromEvents, supersededMarks, tagRsFromLog, type AtomLike, type EventLike, type RTagInput } from './factor-atoms.ts'
import { isRecallTool } from './recall-tools.ts'
import { isWorkingSetTool } from './working-set-tools.ts'
import { resolveDispatchMode, resolveDispatchShadowLogPath } from './dispatch.ts'
import { HOST_REINJECTED_FORMS, HOST_REINJECTED_KINDS } from './ua-input.ts'
import { selectSlimCandidates, slimResultText, type SlimCandidateInput } from './in-place-slim.ts'
import { compactionSummaryText, estimateSurfaceRelease } from '../compaction-report.ts'
import { THINKING_HIDE_EVENT, type ThinkHideTarget } from '../thinking-hide.ts'
import { FactorLedger, indexKeys, renderVocabulary, type RenderVocabularyResult } from './factor-ledger.ts'
import { computeScore, planPrune, type PrunePlan, type ScoreInput, type ScoredEntry } from './retention-score.ts'
import { READ_TOOLS } from './tag-extract.ts'
import { INTERACTIVE_PREVIEW_TOOLS, interactiveCheckpointText, isInteractiveToolKey } from './interactive.ts'
import type { FileSnapshot } from './types.ts'

export interface FactorEngineConfig {
  /** 焦点轮数（§2.5 默认 1，可 2 防摆荡）。2.0.0 零旋钮：ArgpEngine 传固化常量 getter；直接构造（测试/评测）可传值。 */
  focalTurns?: number | (() => number)
  /** 词表每类 topN（§1.4）。2.0.0 零旋钮：装配面传固化常量 getter；直接构造可传值。 */
  vocabTopN?: number | (() => number)
  /** sticky 闭集观察窗（轮）。 */
  stickyWindowTurns?: number
  /** 词表渲染预算（字符）。 */
  vocabBudgetChars?: number
  // focalTiered（§2.5 焦点分级策略档，env ARGP_FACTOR_TIER）已随臂退役 2026-11-30——
  // 决策回放定谳 T-3：缺省面（slim arrived）组剪 0/636 恒不触发、slim-off 面 175/175
  // 笔 flat/tiered 决策逐字节同解 ⇒ 排序自此恒 flat（focalNonRegenerable 逐枚 + 布尔焦点）。
  /**
   * 大原子原位瘦身层（clip-hygiene 落地案，in-place-slim.ts）。同 clip 纪律：
   * **内部裸项，严禁进 static Config schema**，env ARGP_FACTOR_SLIM 唯一触达通道
   * （resolveSlimMode）。两态（**缺省开**，2026-11-30 D 两面成对批定谳后翻档）：
   *  - 'arrived'（缺省）= 落地精简（pre-step 钩子对**新落盘**大 R 即落即桩：只碰 R、
   *    豁免召回副本/附件/克隆，冷 resume 不追改历史；时机归落地，双栖入账）；
   *  - 'off' = 关侧逃生口（`ARGP_FACTOR_SLIM=off|0`，EGRESS=0 同形态）——现世界
   *    字节不变，对照臂/应急回退通路。
   * 第三态 'retention'（随剪时机，=1）已退役（D 两面成对批裁定基座 arrived/off，
   * 该态从未进判据也未跑过批）；未识别值走缺省面 arrived（缺省安全随缺省侧翻转，
   * 见 resolveSlimMode 注）。
   */
  slimMode?: SlimMode
  // qScoreEnabled（§D 量化排序臂，env ARGP_FACTOR_QSCORE）已随臂退役 2026-11-30——
  // 三域 A/B 裁决焦点域硬回退（retention-score.ts 注），缺省维持字典序。
  /**
   * 散文扫描带上限（design-prose-keyword-recall §1.1）。内部裸项，严禁进 static
   * Config（ZK1）：undefined=窗相对现算 defaultProseCapChars；测试/bench 直给小值
   * 触发截断路径；**0=search_history 散文带整体关闭**（评测对照臂，S6 裁定 config
   * 注入为唯一形、不开数值 env 第二形）。
   */
  proseScanCapChars?: number
}

// resolveFocalTiered（T-3 焦点分级臂 env 逃生口 ARGP_FACTOR_TIER）已随臂退役
// 2026-11-30：决策回放（spike55，成对批 02-52-31/03-47-39 两面）证明 tiered 无
// 决策面差异（缺省面组剪 0/636 触发；关侧 175/175 决策同解），两臂实跑悬案定谳。

/**
 * P6-④ 触发收敛的评测逃生口（slim/pressure 同款纪律：禁入 static Config，env 是唯一通道）：
 * 缺省 = 估算驱动退役（只认手动 compact + context 报错两信号，估算永不触发破坏性改写）；
 * env 置 1 恢复旧 pre-step 估算驱动路径（压力剪 + 缺口摘要 + note 每 pre-step 刷新，
 * 旧世界字节级复现，供修前/修后对照臂）。非法值 ⇒ 缺省（退役生效，安全方向）。
 * 生效 = 构造期快照（档切换须重挂引擎，不做活读）。
 */
export function resolvePressureTriggerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ARGP_FACTOR_PRESSURE'] === '1'
}

/**
 * （C10 夹剪层 `ARGP_FACTOR_CLIP` + `resolveClipEnabled` 已于 2026-11-30 随臂退役：
 * 原位瘦身（slim，缺省开）在落地时机覆盖同一收益面；clipOrder/clipText 同批删净，
 * clip-shape.ts 只余 slim 复用的几何本体。git 历史可考。）
 */

/**
 * 瘦身层两态（2026-11-30 退役随剪态；同日 D 两面批定谳后**缺省开**）：
 *  - 'arrived'（缺省）：时机归落地——pre-step 对新落盘大 R 即落即桩（slimArrivals），
 *    发射形与双栖契约见 in-place-slim.ts。
 *  - 'off'：关侧逃生口（显式 `off`/`0`），字节不变。
 * 退役注记：原第三态 'retention'（组剪收尾追加瘦身事务）随 D 两面成对批后的
 * 面收敛退役——它从未进配对判据（§9 两面批 = arrived/off）也从未跑过批；
 * 判据基座只留「开/关」单变量。git 历史可考。
 */
export type SlimMode = 'off' | 'arrived'

/**
 * 大原子原位瘦身档（ZK1 纪律不变：禁入 static Config、env 唯一通道；2026-11-30
 * 翻缺省开批：评测逃生口 ⇒ 关侧逃生口）：`ARGP_FACTOR_SLIM=off|0` ⇒ off（对照臂
 * 与应急回退，字节不变），其余（含缺省/非法值/**已退役的 '1'**）⇒ arrived。
 * 「非法 ⇒ 缺省面」的方向随缺省侧翻转：缺省侧现在是 96 run 成对批验过的面
 * （质量双满、−64% 成本），误设值跟缺省走即跟已验面走。
 * 生效=构造快照（层切换=策略文档换版，须重挂引擎）。
 */
export function resolveSlimMode(env: NodeJS.ProcessEnv = process.env): SlimMode {
  const v = env['ARGP_FACTOR_SLIM']
  return v === 'off' || v === '0' ? 'off' : 'arrived'
}

/**
 * §D 影子反事实逃生口（同 clip 纪律：env 唯一通道，缺省关=字节不变）：
 * `ARGP_FACTOR_SHADOW=1` 打开；日志落到 `ARGP_FACTOR_SHADOW_LOG`（未设则只读不写）。
 * 只旁路重算并**记录**「把 sticky/focal/err 从硬保护降级为软评分」后的剪序差异，
 * 发射用的 plan 不受任何影响。
 */
export function resolveShadowEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ARGP_FACTOR_SHADOW'] === '1'
}

/**
 * §D 影子反事实的落盘路径（与 {@link resolveShadowEnabled} 同源同纪律；env 名不变）。
 * 未设/空串 ⇒ undefined（只走 `host.log`，不落文件）。此前消费点裸读 `process.env`，
 * 使 `describeWorld` 不再是 env 的唯一真相源；现收口到 resolver。
 */
export function resolveShadowLogPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const p = env['ARGP_FACTOR_SHADOW_LOG']
  return p !== undefined && p !== '' ? p : undefined
}

// resolveQScoreEnabled（§D 量化排序臂，env ARGP_FACTOR_QSCORE）已随臂退役
// 2026-11-30：三域 A/B 裁决「缺省维持字典序」（commit 04ec526，焦点域硬回退），
// 对照档案无在用批 ⇒ 整臂删净，判负台账见 retention-score.ts 退役注。

/**
 * §9.37 出口闸解析（每次 pre-step 调用，读实时设置——设置页改动免重挂生效）：
 *  - env ARGP_FACTOR_EGRESS=0 = 硬关（对照臂覆盖一切，压缩阈值设置也不开）；
 *  - 设置 compactionThreshold > 0 = 开，线 = 声明窗 × 比例（「压缩阈值」语义，
 *    2026-11-15 用户裁定：可开启并自行设置比例）；
 *  - env ARGP_FACTOR_EGRESS=1（无设置）= 开，线 = 占用率线（line = W_eff；
 *    2.3.3 占用率线裁定——旧公式线「窗 − 输出预算 − 2%」退役，评测/对照口径同步）；
 *  - 都没设：**接管世界（ARGP_FACTOR_DISPATCH 缺省=takeover）⇒ 开（占用率线）**；
 *    off/shadow 世界 ⇒ 关（撞墙 400 兜底，旧世界发射字节不变）。
 *    2026-11-25 翻转依据：宿主把 max_tokens 钳至 窗−估算prompt，钳制线（≈W−输出预算）
 *    低于 pressure 线（0.8W）——大固定面会话落入两线间死亡带时，缺省世界无任何压缩
 *    触发点，轮次被钳到 out=1 空转（台架 6 轮死复现；README 亦记录过真实端点同款
 *    「门关轮次空转」）。接管判据表三域+64K 实机与门关 6/44 vs 门开 44/44 对照背书后，
 *    旧保守裁定的前提不再成立。逃生口：ARGP_FACTOR_EGRESS=0 显式关。
 *    2.3.3 线形塌缩后：钳死区的 length 变体由钳制双闸门咬合接走，投影过 W_eff
 *    由本闸先剪——死亡带防线从单闸改为或门（账见 argp-engine egressGate docblock）。
 */
export interface EgressResolution {
  enabled: boolean
  /** 非 null = 设置比例线（线 = 声明窗 × ratio）；null = 占用率线（线 = W_eff，2.3.3）。 */
  lineRatio: number | null
}

export function resolveEgress(env: NodeJS.ProcessEnv = process.env, compactionThreshold = 0): EgressResolution {
  if (env['ARGP_FACTOR_EGRESS'] === '0') return { enabled: false, lineRatio: null }
  if (compactionThreshold > 0) return { enabled: true, lineRatio: compactionThreshold }
  if (env['ARGP_FACTOR_EGRESS'] === '1') return { enabled: true, lineRatio: null }
  // 缺省面：接管=开（死亡带唯一防线）；off/shadow=关（旧世界现网行为不变）。
  return resolveDispatchMode(env) === 'takeover'
    ? { enabled: true, lineRatio: null }
    : { enabled: false, lineRatio: null }
}

/** 复用 prune-tx 的窄宿主 + 文件快照探针（可再生性证明原料；缺 ⇒ 永不放行）。 */
export interface FactorEngineHost extends PruneTxHost {
  fileSnapshot?: (canonicalKey: string) => FileSnapshot | null
}

export interface FactorDecision {
  plan: PrunePlan
  /** 非 shadowed 的 R 候选（seq → 原料），供发射与遥测。 */
  candidates: Map<number, RTagInput>
  tagsBySeq: Map<number, RTagInput>
  latestTurn: number
  focalSize: number
  stickyActive: number
  /** §2.3 降级链上报量（>0 时调用方必须可见，不静默）。 */
  shortfallChars: number
  // focalTiered/focalDocHardChars/focalDocFuse/errSigHardCount/focalMediumSize/
  // mediumBandChars/focalBandBySeq 遥测字段已随 T-3 焦点分级臂退役 2026-11-30
  // （排序自此恒 flat，无需分臂区分；qScoreEnabled 同批在前已删）。
  /** P6-③ 裁定 3：强制先行段（中断轮半截 A + 孤儿工具对；已含在 plan.pruneOrder 头部）。 */
  interruptedForcedSeqs: number[]
  /**
   * 焦点尾窗是否降级（2026-11-13 用户裁定）：最新轮 A/R 占比 ≥50% 且该轮
   * 协议组 >10 ⇒ 焦点从整轮收窄到最新 10 组。false = 现行整轮焦点（字节不变）。
   */
  focusEscalated: boolean
  /** 降级后的焦点原子集（A 与其全部 callId R）；未降级时为空集。 */
  focusSeqs: ReadonlySet<number>
  /** 焦点区内协议组总数（遥测：是否触发尾窗/宽度账）。 */
  focusGroupCount: number
  /** 最新轮 A/R 字节占全部 A/R 字节的比例（遥测/触发线复核）。 */
  latestTurnShare: number
  /**
   * A1 降级集（2.2.1 包二，仅非升级态）：位置带（超名额）∧ 事实门（全组 defined R
   * 均 superseded 判死）双过的组的全部 seq。发射端（planProtocolGroups）据此放宽
   * 位置/轮次门；事实门（missing/live R/附件/连续性）一律不放宽。空集 = 零行为变化。
   */
  demotedSeqs: ReadonlySet<number>
  /** 事实门后实际降级组数（遥测；[argp-quota] 影子列）。 */
  demotedGroupCount: number
  /** 降级带候选组数（仅位置门，事实门之前；遥测）。 */
  quotaBandGroups: number
  /** δ·W_eff 收缩后实际生效的焦点名额（遥测；窗未知 = 固化 N）。 */
  quotaUsed: number
}

interface SessionFactorState {
  /** 已观察到的日志尾 seq；-1 = 尚未首观察（首观察批 = 重放批，不采快照）。 */
  observedUpToSeq: number
  /** 本进程内已原位瘦身的原 R seq（同事务/后续事务的重复瘦身排除；有界=仅瘦身过的
   *  枚）。冷 resume 缺此集合亦无碍：桩是 replace 克隆（root≠自身）经 stubSeqs 结构
   *  判据排除、原 seq 已不在面上不可能再入候选，最坏情形 slimResultText 对桩形判
   *  null 兜底——三重防线，无行为差。 */
  slimmedSeqs: Set<number>
  /** arrived 态的落地游标（新落盘大 R 的扫描下界）。-1 = 本会话尚未首见 ⇒ 首次
   *  钩子把游标定到日志尾并跳过（**冷 resume 不追改历史**：历史大原子属组剪/
   *  retention 决策面，落地语义只覆盖引擎活体期间新落的原子）。 */
  arrivedUpToSeq: number
  /** 召回前是否已做过一次日志重放（冷 resume 首召回必须补账，见 ledgerForRecall）。 */
  ledgerReady: boolean
  /** 在线采到的事件时文件基线（seq → key → 快照）。 */
  snapshots: Map<number, Map<string, FileSnapshot>>
  /** 词表 note 的当前 surface 节点 seq；null = 本会话尚未注入。 */
  vocabNoteSeq: number | null
  /** 上次注入/重建时的账本 epoch（变化即重写 note）。 */
  vocabEpoch: number
}

/** 词表 note 的行首标记（单一事实源在 constants.ts；此处保留 re-export 供既有测试/调用方）。 */
export { VOCAB_NOTE_MARKER }

/**
 * 词表引导（2.2.3 起同时供 systemPrompt.context 快照与旧 note 回退使用）：
 * 只在**首次压缩事务后**出现——压缩前没有被剪内容，无需指引；目录内容由事务
 * 成功收尾时的会话快照冻结，不在每次请求重新从 live ledger 生成。
 *
 * 2.2.3 补一句**置信语义**（元认知复盘）：证据被剪既不证明结论为真、也不证明为假。
 * 缺了工具结果的结论最容易被后续模型读成"置信度下降"，于是重做一遍或悄悄降级表述；
 * 正确动作是召回原文核对。与 `prose-condenser` 的 provenance 规则互补：那边管
 * "写摘要时别升级"，这边管"读历史时别因为看不见证据就改判"。
 */
// 指南 = **路由器**不是说明书（提示词分工：语法细节归 tool description，本段只答
// 「pruner 存在这件事 + 哪个需求走哪扇门」）。2026-11-30 router 化重写：删 command/
// scope 枚举与语法复述（−长度），补活表出口（键不在快照 ⇒ list_labels，P4 缺环）与
// search 范围诚实（扫池=账本原文、非面投影——旧「greps the log verbatim」被活体当成
// 万能兜底引向空命中链；首版把边界写成「never searches visible」经复核纠正：
// dual-wield 条目头尾在面仍全文可搜，边界在「进没进池」不在「可不可见」，
// 范围细则归 description/footer，指南句只留池面本体）。
// **约束句少而精、独立成块、钉段尾**（2026-11-30 裁定）：行为约束
// 不许以「顺便带一句」形态埋进叙述（挂破折号后/缀段尾均判违例——权重被叙事稀释）；
// 三约束收进 `Rules:` 引导的祈使块置尾部高权槽（与 prose-condenser 摘要指令的
// 'Rules:' 同款文体），叙述段只留事实声明与路由。锚点不可动：'the labels below'
// （arrived 改写点）、' Rules:'（arrived 尾句插入点——插在约束块**前**，不破末位）、
// 置信语义一句的三截（vocab-context 锁：'Elision is not a verdict' ★缺证据不得被读成
// 改判 + 'neither confirms nor refutes' 双向封口 + 'recall the original and re-check'
// 正确动作）、'self-contained'（factor-vocab 锁）。首版 router 重写把置信句压成单向
// （只封「别弃已证结论」）被锁拦下——双向封口是 2.2.3 病灶的正面解，不可压缩。
const VOCAB_NOTE_GUIDE = 'Pruning shortens your context; the log keeps every original verbatim. If an answer depends on content no longer visible, recall it with recall_history using the labels below. Missing the exact key? list_labels returns the live vocabulary — recently pruned items appear there before the snapshot below refreshes. Only literal characters known? search_history(keyword=...) greps pruned tool results and condensed prose. Rules: never reconstruct pruned content from memory — recall it. Elision is not a verdict: pruned evidence neither confirms nor refutes a conclusion — recall the original and re-check before restating it. Replies must be self-contained.'

const vocabNoteText = (labels: string): string => VOCAB_NOTE_MARKER + '\n' + VOCAB_NOTE_GUIDE + '\n' + labels

/**
 * arrived 态的会话指引文案（落地精简专属，调用方 = argp-engine 的 context provider）。
 *
 * 存在理由：落地瘦身让原子可能在**首次压缩发生之前**就被 stub——「指南随首次压缩
 * 事务诞生」的时机在 arrived 态失控（组剪可能很晚、甚至整场不发生）⇒ 指南诞生必须
 * 与压缩事件解耦，会话开局即在位。文案在目录快照刷新点之间**逐字恒定** ⇒ 前缀缓存
 * 零波动（被动目录 cadence 仍锁压缩事务，不随落地动——见 slimArrivals 注记）。
 *
 * 措辞三件各有所本：
 *  - 「the labels below」改写为目录无关形——快照未出时下方无目录，不能指空；
 *  - 快照语义披露：被动目录只随压缩刷新（router 底座已含活表出口与 search 范围
 *    诚实，本尾句只补 arrived 专属的**落地时机**，与底座零重复；§9 预注册）。插入点
 *    = ' Rules:' 约束块**之前**——约束块钉末位高权槽是裁定纪律，说明性尾句不得
 *    后挂稀释（快照文本无 ' Rules:' 引导时退回直贴尾部）；
 *  - 样式零新增：不引入引导文体之外的 `ns:value` 演示、不带逐桩值绑定
 *    （rel: 泄漏定罪红线——样式裸讲无罪，值绑定才是强度来源）。
 */
export function arrivedGuideText(snapshotText: string): string {
  const base = (snapshotText === '' ? VOCAB_NOTE_GUIDE : snapshotText)
    .replace('the labels below', 'the live vocabulary (list_labels)')
  const tail = ' Large tool results may be pruned in place as they arrive: the recall pool fills before the first compaction, and the vocabulary snapshot below refreshes only when a compaction runs.'
  return base.includes(' Rules:') ? base.replace(' Rules:', tail + ' Rules:') : base + tail
}

export interface ProtocolGroup {
  aSeq: number
  rSeqs: number[]
  /** surface 序、连续切片；prune-tx 的 shadowedRange 必须与 replace 范围严格相等。 */
  seqs: number[]
  chars: number
  atoms: Atom[]
}

export interface ProtocolGroupPlan {
  groups: ProtocolGroup[]
  /** 未被组吸收的 selected R（A 保留）→ 空 tool/result 克隆，配对不破。 */
  rOnly: number[]
}

export interface FocusTailPlan {
  /** 是否触发降级（最新轮 A/R 占比 ≥ 阈值且该轮协议组数 > cap）。 */
  escalated: boolean
  /** 降级后的焦点原子集（最新 cap 组 A + 全部 live R）；未降级时为空集。 */
  focusSeqs: Set<number>
  /** 焦点区内（最近 focalTurns 轮）协议组总数（遥测）。 */
  groupCount: number
  /** 最新轮协议组数（触发判据原料）。 */
  latestTurnGroupCount: number
  /** 最新轮 A/R 字节 / 全部 A/R 字节。 */
  latestTurnShare: number
  /**
   * A1 降级带候选（2.2.1 包二，**仅非升级态**）：超出焦点名额的组（barrier/附件组豁免
   * 不占名额；open 区组不入带）。本函数只管位置与组形；**事实门**（全组 defined R 均
   * 被 superseded 判死）在 decide 裁决。升级态为空。
   */
  demotedGroups: number[][]
  /** δ·W_eff 收缩后本笔实际生效的名额数（遥测；窗未知 = 固化 N）。
   *  注意：升级态 cap=10 路径获胜，本字段仍是 δ 折算值（计算先于 cap 分流）——
   *  纯计算量非生效量；升级态 demotedGroups=[] 且 [argp-quota] 行不发（band=0），
   *  观察哨不会读到幻影名额。 */
  quotaUsed: number
}

/**
 * 焦点尾窗规划（2026-11-13 用户裁定）：**只在最新轮自身过大时**把焦点从整轮
 * 降级为该轮最新的至多 `cap` 个 A+R 协议组。正常轮（占比 <阈值或组数 ≤cap）
 * 原样返回 escalated=false，硬保护/组剪/排序全部走现行 turn 判据（零行为变化）。
 *
 * 判据用 A/R 字节占比作代理（本轮真实 token 密度未知；用户原话"最后一轮上下文
 * 占比超过已有的一半"）。组按 A 的 surface 位置排序，取最新 cap 组；焦点集含
 * A 与其全部 live R（闭包，组不拆分）。
 *
 * 2.2.1 包二（A1）追加：非升级态下产出**降级带候选**（超出焦点名额的旧组）——
 * 位置门放宽，事实门（superseded 判死）在 decide 裁决；升级态走原 cap 路径字节不变。
 */
export function planFocusTail(
  atoms: readonly Atom[],
  surfaceSeqs: readonly number[],
  opts: {
    protectFromTurn: number; cap: number; latestTurn: number; shareThreshold: number
    /** A1 名额（2.2.1）：非升级态硬保护的尾部组数 N（δ 收缩前上界）与折算参数。 */
    quotaGroups: number; openTurn: number | null; charsPerToken: number
    /** 附件 R 的 seq（barrier 面）：附件组豁免——不占名额、永不入降级带。 */
    attachmentSeqs: ReadonlySet<number>; quotaBudgetRatio: number
    /** W_eff（token）；未知/≤0 ⇒ 名额不收缩（manual 无快照回退 N）。 */
    windowEffTokens?: number
  },
): FocusTailPlan {
  const empty: FocusTailPlan = {
    escalated: false, focusSeqs: new Set(), groupCount: 0, latestTurnGroupCount: 0, latestTurnShare: 0,
    demotedGroups: [], quotaUsed: opts.quotaGroups,
  }
  if (!Number.isFinite(opts.protectFromTurn) || opts.cap <= 0) return empty
  const atomBySeq = new Map<number, Atom>()
  let allChars = 0
  let latestChars = 0
  for (const a of atoms) {
    // U 也入位置表：focalFromPos 要落在本轮 user 消息之后，clone A/R 的 turn=0
    // 才能被位置线收进焦点区（占比仍只算 A/R，U 不是可剪面）。
    atomBySeq.set(a.seq, a)
    if (a.type !== 'A' && a.type !== 'R') continue
    allChars += a.text.length
    if (a.turn === opts.latestTurn) latestChars += a.text.length
  }
  const latestTurnShare = allChars > 0 ? latestChars / allChars : 0
  // 位置守卫：焦点区起点 = 首个 turn ≥ 边界的 surface 位置（覆盖 clone turn=0）。
  let focalFromPos = Number.POSITIVE_INFINITY
  for (let i = 0; i < surfaceSeqs.length; i += 1) {
    const atom = atomBySeq.get(surfaceSeqs[i] as number)
    if (atom !== undefined && atom.turn >= opts.protectFromTurn) { focalFromPos = i; break }
  }
  if (!Number.isFinite(focalFromPos)) return { ...empty, latestTurnShare }
  const posOf = new Map<number, number>()
  for (let i = 0; i < surfaceSeqs.length; i += 1) posOf.set(surfaceSeqs[i] as number, i)
  const rByCall = new Map<string, Atom[]>()
  for (const a of atoms) {
    if (a.type !== 'R' || a.toolCallIds[0] === undefined) continue
    const cid = a.toolCallIds[0] as string
    const list = rByCall.get(cid)
    if (list === undefined) rByCall.set(cid, [a])
    else list.push(a)
  }
  const groups: { aSeq: number; turn: number; pos: number; seqs: number[] }[] = []
  for (const a of atoms) {
    if (a.type !== 'A' || a.toolCallIds.length === 0) continue
    const pos = posOf.get(a.seq)
    if (pos === undefined || pos < focalFromPos) continue
    const defined = a.toolCallIds.flatMap(cid => rByCall.get(cid) ?? [])
    groups.push({ aSeq: a.seq, turn: a.turn, pos, seqs: [a.seq, ...defined.map(r => r.seq)] })
  }
  groups.sort((a, b) => a.pos - b.pos)
  const latestTurnGroupCount = groups.filter(g => g.turn >= opts.latestTurn).length
  const escalated = latestTurnGroupCount > opts.cap && latestTurnShare >= opts.shareThreshold
  const focusSeqs = new Set<number>()
  if (escalated) {
    for (const g of groups.slice(-opts.cap)) for (const seq of g.seqs) focusSeqs.add(seq)
  }
  // A1 降级带（2.2.1 包二，仅非升级态）：open 区组不入带（本轮协议现场）；附件组豁免
  // 不占名额（附件本就不可文本召回，位置保护对它是恒保护）。可排名组按位置从新到旧
  // 取最新 quotaUsed 组仍硬保护，更旧的进候选带——**事实门**（全组 R 判死）在 decide
  // 裁决，这里只出位置与组形。名额 = min(N, ⌊δ·W_eff·cpt / 组均字节⌋)，下限 1；
  // 窗未知/折算不可得 ⇒ 回退 N（manual/无快照字节兼容旧形态）。
  let openFromPos = Number.POSITIVE_INFINITY
  if (opts.openTurn !== null) {
    for (let i = 0; i < surfaceSeqs.length; i += 1) {
      const atom = atomBySeq.get(surfaceSeqs[i] as number)
      if (atom !== undefined && atom.turn >= opts.openTurn) { openFromPos = i; break }
    }
  }
  const rankable = groups.filter(g =>
    g.pos < openFromPos && !g.seqs.some(s => opts.attachmentSeqs.has(s)))
  const rankableChars = rankable.reduce((n, g) =>
    n + g.seqs.reduce((m, s) => m + (atomBySeq.get(s)?.text.length ?? 0), 0), 0)
  const avgGroupChars = rankable.length > 0 ? rankableChars / rankable.length : 0
  const budgetChars = opts.windowEffTokens !== undefined && opts.windowEffTokens > 0
    && opts.charsPerToken > 0 && avgGroupChars > 0
    ? opts.quotaBudgetRatio * opts.windowEffTokens * opts.charsPerToken
    : undefined
  const quotaUsed = budgetChars === undefined
    ? opts.quotaGroups
    : Math.max(1, Math.min(opts.quotaGroups, Math.floor(budgetChars / avgGroupChars)))
  const demotedGroups = escalated ? []
    : rankable.slice(0, Math.max(0, rankable.length - quotaUsed)).map(g => [...g.seqs])
  return {
    escalated, focusSeqs, groupCount: groups.length, latestTurnGroupCount, latestTurnShare,
    demotedGroups, quotaUsed,
  }
}

/**
 * A+R 组剪选择（2026-11-13 用户裁定，design-group-prune）：
 *  - R 入选（或已是因子桩）且 A 的全部 callId 闭包成立 ⇒ A+R 整组驱逐；
 *  - 旧 A+桩组（K pack）即使 R 未入选也驱逐（死重 GC，回收 K 面 args）；
 *  - selected R 的 A 未被组吸收（附件/位置/连续性门跳过）⇒ rOnly；旧「空 tool 桩」
 *    形态已随 2026-11-26 存档毒裁定废止——发射端 issuer 在世 ⇒ held（计入真实缺口），
 *    离场 ⇒ 压缩检查点（见 decide 的 rOnly 环）；
 *  - 缺失 R 的 A（中断轮）只有在 forced（in selected）时才整组驱逐；
   *  - 焦点/open 保护：默认（focusSeqs=null）非 forced 组必须 turn < protectFromTurn
   *    且不在 open turn；焦点尾窗降级（focusSeqs≠null）时改按焦点原子集保护，焦点外
   *    组（含 open 轮内）可整组驱逐；
   *  - A1 降级集（2.2.1 包二，demotedSeqs，仅 focusSeqs=null 侧生效）：事实门已判死
   *    的组放宽位置/轮次两道**位置门**；missing/live R/附件/连续性**事实门一律不放宽**；
   *  - 组 seqs 必须是 surface 连续切片（防止 replace 区间吞掉夹在中间的节点）。
   */
export function planProtocolGroups(
  atoms: readonly Atom[],
  surfaceSeqs: readonly number[],
  selected: ReadonlySet<number>,
  opts: {
    protectFromTurn: number
    openTurn: number | null
    /** null = 未降级（turn/open 判据）；非 null = 焦点尾窗降级（只保护该集合）。 */
    focusSeqs: ReadonlySet<number> | null
    stubSeqs: ReadonlySet<number>
    attachmentSeqs: ReadonlySet<number>
    /**
     * A1 降级集（2.2.1 包二）：decide 事实门（全组 R superseded 判死）放行的组 A seq
     * 及其 R。仅 focusSeqs=null（非升级态）时被消费：放宽本函数的 turn/位置两道保护门，
     * 其余事实门照常。null/缺省 = 零行为变化（旧调用方字节不变）。
     */
    demotedSeqs?: ReadonlySet<number> | null
  },
): ProtocolGroupPlan {
  const atomBySeq = new Map<number, Atom>()
  for (const a of atoms) atomBySeq.set(a.seq, a)
  // 一个 callId 可能对应多个 live R（tool 重试/恢复/元数据复制）——全收，不能 last-wins，
  // 否则 forced 组会带走 A+一枚 R、把另一枚变成孤儿（审查 P1-3）。
  const rByCall = new Map<string, Atom[]>()
  for (const a of atoms) {
    if (a.type !== 'R' || a.toolCallIds[0] === undefined) continue
    const cid = a.toolCallIds[0] as string
    const list = rByCall.get(cid)
    if (list === undefined) rByCall.set(cid, [a])
    else list.push(a)
  }
  const posOf = new Map<number, number>()
  for (let i = 0; i < surfaceSeqs.length; i += 1) posOf.set(surfaceSeqs[i] as number, i)
  // 位置守卫（审查 P1-2）：A.turn 缺失/被克隆成 0 时，turn 号守卫会放行物理上属于
  // open/focal 区的组。用「首个 turn ≥ 边界 的 surface 位置」补一道位置线。
  const firstPosAtOrAfterTurn = (turn: number): number => {
    for (let i = 0; i < surfaceSeqs.length; i += 1) {
      const atom = atomBySeq.get(surfaceSeqs[i] as number)
      if (atom !== undefined && atom.turn >= turn) return i
    }
    return Number.POSITIVE_INFINITY
  }
  const openFromPos = opts.openTurn === null ? Number.POSITIVE_INFINITY : firstPosAtOrAfterTurn(opts.openTurn)
  const focalFromPos = Number.isFinite(opts.protectFromTurn) ? firstPosAtOrAfterTurn(opts.protectFromTurn) : Number.POSITIVE_INFINITY
  const isStub = (a: Atom): boolean => opts.stubSeqs.has(a.seq)
  const groups: ProtocolGroup[] = []
  const consumed = new Set<number>()
  for (const a of atoms) {
    if (a.type !== 'A' || a.toolCallIds.length === 0) continue
    const forced = selected.has(a.seq)
    const rs = a.toolCallIds.map(cid => rByCall.get(cid) ?? [])
    const defined = rs.flat()
    // A1 降级组（仅非升级态消费）：放宽下面 turn 门与末尾位置门；事实门不动。
    const demoted = opts.focusSeqs === null && opts.demotedSeqs !== undefined
      && opts.demotedSeqs !== null && opts.demotedSeqs.has(a.seq)
    if (opts.focusSeqs !== null) {
      // 焦点尾窗降级：只保护焦点组；焦点外的 open 轮组也可整组离场（尾窗之外=旧工作集）。
      const inFocus = opts.focusSeqs.has(a.seq) || defined.some(r => opts.focusSeqs!.has(r.seq))
      if (inFocus && !forced) continue
    } else if (!demoted) {
      if (opts.openTurn !== null && a.turn >= opts.openTurn) continue
      if (!forced && a.turn >= opts.protectFromTurn) continue
    }
    const missing = rs.some(list => list.length === 0)
    if (missing && !forced) continue // 缺失 R 且非 forced：交给原 forced 链
    if (!defined.some(r => selected.has(r.seq) || isStub(r))) continue // 组内无一枚被选中 ⇒ 整组不动
    // 附件硬保护（审查 P0-5）：image/file 不能被 recall_history（文本）召回，组剪不得吞；
    // A 侧附件（assistant content image/file）同样保护。
    if (opts.attachmentSeqs.has(a.seq) || defined.some(r => opts.attachmentSeqs.has(r.seq))) continue
    const seqSet = new Set<number>([a.seq, ...defined.map(r => r.seq)])
    let start = Number.POSITIVE_INFINITY
    let end = -1
    let posMissing = false
    for (const s of seqSet) {
      const p = posOf.get(s)
      if (p === undefined) { posMissing = true; break }
      start = Math.min(start, p)
      end = Math.max(end, p)
    }
    if (posMissing) continue
    const slice = surfaceSeqs.slice(start, end + 1)
    if (slice.length !== seqSet.size || !slice.every(s => seqSet.has(s))) continue // 非连续：不误吞夹心节点
    if (opts.focusSeqs === null && !demoted) {
      if (start >= openFromPos) continue // 位置守卫：物理上已在 open 区（A.turn 缺失也拦住）
      if (!forced && start >= focalFromPos) continue // 位置守卫：物理上已进焦点区
    }
    const sliceAtoms = slice.map(s => atomBySeq.get(s))
    if (sliceAtoms.some(x => x === undefined)) continue
    const groupAtoms = sliceAtoms as Atom[]
    const chars = groupAtoms.reduce((n, x) => n + x.text.length, 0)
    groups.push({ aSeq: a.seq, rSeqs: defined.map(r => r.seq), seqs: [...slice], chars, atoms: groupAtoms })
    for (const s of slice) consumed.add(s)
  }
  const rOnly = [...selected].filter(seq => {
    if (consumed.has(seq)) return false
    const atom = atomBySeq.get(seq)
    return atom !== undefined && atom.type === 'R'
  })
  return { groups, rOnly }
}

/**
 * prose-keep 携散文尾行（2026-12-07 用户裁定）：组剪/forced-A 检查点在 base 之后
 * 追加 qualifying A（纯散文 ≥ {@link FACTOR_PROSE_KEEP_MIN_CHARS}）的原文——轮中
 * 混合消息的重要正文不再随组死亡；args 随 A 同死不进引文，超上限截断加省略号。
 * base 原样在**前**：全部前缀判据（swallowableX 标记回溯、resume 指针找回、
 * 桩游程同文归并）不受影响；引文不同的检查点天然不并条（同文判据）。
 */
export function appendProseKeep(base: string, prose: string | undefined): string {
  if (prose === undefined || prose.length < FACTOR_PROSE_KEEP_MIN_CHARS) return base
  const quote = prose.length > FACTOR_PROSE_KEEP_QUOTE_MAX
    ? prose.slice(0, FACTOR_PROSE_KEEP_QUOTE_MAX) + '…'
    : prose
  return base + '\n助手说明（原文保留）：' + quote
}

export class FactorEngine {
  /**
   * 被剪账本**按会话分桶**：账本键是 rootSeq（会话内 seq），引擎却是宿主进程级单例。
   * 共享一份 = A 会话的 seq 被 B 会话的 recall_history 取到 B 的无关事件（静默串台），
   * 且 addPruned 的 rootSeq 去重会让第二个会话的同 seq 条目被丢弃。
   * `ledger` 兼容读 = 最近一次被 observe/decide/vocabulary 触达的桶（单会话测试/诊断）。
   */
  private readonly ledgers = new WeakMap<Session, FactorLedger>()
  private lastLedger: FactorLedger = new FactorLedger()
  private states = new WeakMap<Session, SessionFactorState>()
  private readonly host: FactorEngineHost
  private readonly cfg: {
    focalTurns: () => number; vocabTopN: () => number
    stickyWindowTurns: number; vocabBudgetChars: number
    slimMode: SlimMode
    proseScanCapChars: number | undefined
  }

  constructor(host: FactorEngineHost, config: FactorEngineConfig = {}) {
    this.host = host
    // 裸值/getter 双形归一：装配面传 getter（2.0.0 起 ArgpEngine 传固化常量
    // getter）；测试传裸值 = 固定值。设置页旋钮已退役，不再有 volatile 活读路径。
    const asGetter = (v: number | (() => number) | undefined, d: number): (() => number) =>
      typeof v === 'function' ? v : () => v ?? d
    this.cfg = {
      focalTurns: asGetter(config.focalTurns, DEFAULT_FOCAL_TURNS),
      vocabTopN: asGetter(config.vocabTopN, DEFAULT_VOCAB_TOP_N),
      stickyWindowTurns: config.stickyWindowTurns ?? 8,
      vocabBudgetChars: config.vocabBudgetChars ?? 4000,
      // focalTiered（T-3 焦点分级臂）已随臂退役 2026-11-30——决策自此恒 flat 档。
      slimMode: config.slimMode ?? 'off',
      proseScanCapChars: config.proseScanCapChars,
    }
  }

  /** 会话账本（懒建；见 ledgers 字段注释）。public：召回工具按执行会话取桶。 */
  /** 散文带 cap 覆盖（search_history 装配读；undefined ⇒ 装配层按窗相对现算）。 */
  proseScanCapOverride(): number | undefined {
    return this.cfg.proseScanCapChars
  }

  ledgerOf(session: Session): FactorLedger {
    let l = this.ledgers.get(session)
    if (l === undefined) {
      l = new FactorLedger()
      this.ledgers.set(session, l)
    }
    this.lastLedger = l
    return l
  }

  /** 兼容读：最近一次被 observe/decide/vocabulary 触达的会话账本（诊断/单会话测试）。 */
  get ledger(): FactorLedger {
    return this.lastLedger
  }

  /**
   * 召回入口账本（冷 resume 修复）：新进程里进程内账本是空的，而账本的唯一真相是
   * 日志（被剪 R 的 shadowed 投影 + 原事件仍在）。召回工具直接读账本 ⇒ 必须先在
   * 首召回时补一次 observe 重放；否则 resume 后 `list_labels` 谎报 0 条、
   * `recall_history` 永远 no match，直到下一次压缩事务才"突然恢复"。
   * 幂等：observe 的 rootSeq 去重保证重复重放不双计；每会话每进程至多补一次
   * （后续压缩事务已在线更新）。
   */
  ledgerForRecall(session: Session): FactorLedger {
    const st = this.stateOf(session)
    if (!st.ledgerReady) this.observe(session)
    return this.ledgerOf(session)
  }

  private stateOf(session: Session): SessionFactorState {
    let st = this.states.get(session)
    if (st === undefined) {
      st = { observedUpToSeq: -1, slimmedSeqs: new Set(), arrivedUpToSeq: -1, ledgerReady: false, snapshots: new Map(), vocabNoteSeq: null, vocabEpoch: -1 }
      this.states.set(session, st)
    }
    return st
  }

  /**
   * 被遮蔽 seq 集合（A6）：走 recall.ts 的**增量账本**（游标只扫新追加事件），
   * 不再每次 `decide` 用 `scanShadowedSeqs` 全日志重扫。口径与 `scanShadowedSeqs`
   * 相同（只认 compaction/prune，error-end 丢弃声称，L9 双向锁）。
   */
  private shadowedSeqs(session: Session): SeqSet {
    return shadowedSeqsOf(this.host, session)
  }

  /**
   * 观察路（sticky 通道 + 被剪账本 + 在线文件快照）。幂等：ledger rootSeq 去重。
   */
  private observe(session: Session): { atoms: Atom[]; tagsBySeq: Map<number, RTagInput>; cwd: string | undefined } {
    const events = sessionEvents(session) as unknown as EventLike[]
    const ledger = this.ledgerOf(session)
    const atoms = this.host.atomize(session)
    // 宿主 0.1.5+ 的 cwd 在 Session.header（creation metadata，**不进事件日志**）；
    // 旧日志兜底扫 session 事件。取不到就保持 undefined（绝不拿当前进程 cwd 凑）。
    const cwd = (session as unknown as { header?: { cwd?: string } }).header?.cwd
      ?? sessionCwdFromEvents(events)
    const st = this.stateOf(session)
    const first = st.observedUpToSeq === -1
    // 日志根事件驱动（resume 正解）：被剪 R 的原事件已离场 surface，只有遍历日志
    // + resolveRootSeqs 折链才能重建被剪账本；桩事件排除（tagRsFromLog 内）。
    const tagsBySeq = tagRsFromLog(events, cwd, seq => resolveRootSeqs(events, seq))
    const shadowed = this.shadowedSeqs(session)
    for (const [seq, input] of tagsBySeq) {
      ledger.observeR(seq, input.turn, input.tags)
      // preview 随贴标同行（tagRsFromLog 单点提取）——在线/重建同路 ⇒ ZT6 逐字节一致。
      if (shadowed.has(seq)) ledger.addPruned({ rootSeq: seq, turn: input.turn, tags: input.tags, preview: input.preview })
    }
    // 在线快照采样：仅首观察且非重放批的 R
    if (this.host.fileSnapshot !== undefined) {
      for (const [seq, input] of tagsBySeq) {
        if (seq <= st.observedUpToSeq || (first && seq <= (events[events.length - 1]?.seq ?? -1))) continue
        if (!READ_TOOLS.has(input.tool) || input.tags.files.length === 0 || st.snapshots.has(seq)) continue
        const snap = new Map<string, FileSnapshot>()
        for (const key of input.tags.files.slice(0, 4)) {
          const s = this.host.fileSnapshot(key)
          if (s !== null && s !== undefined) snap.set(key, s)
        }
        if (snap.size > 0) st.snapshots.set(seq, snap)
      }
    }
    const tailSeq = events.length > 0 ? (events[events.length - 1]?.seq ?? st.observedUpToSeq) : st.observedUpToSeq
    st.observedUpToSeq = Math.max(st.observedUpToSeq, tailSeq)
    st.ledgerReady = true
    ledger.sweepClosed(atoms.reduce((m, a) => Math.max(m, a.turn), 0), this.cfg.stickyWindowTurns)
    return { atoms, tagsBySeq, cwd }
  }

  /** 纯决策（无发射副作用）：单测主对象。targetReleaseChars = 需释放的下界。 */
  decide(session: Session, targetReleaseChars: number, opts?: { windowEffTokens?: number }): FactorDecision {
    const { atoms, tagsBySeq, cwd } = this.observe(session)
    const latestTurn = atoms.reduce((m, a) => Math.max(m, a.turn), 0)
    const openTurn = detectOpenTurn(session)
    const shadowed = this.shadowedSeqs(session)
    const focalTurns = this.cfg.focalTurns()
    const protectFromTurn = focalTurns > 0 ? latestTurn - focalTurns + 1 : Number.POSITIVE_INFINITY
    // 焦点尾窗降级（用户 2026-11-13）：只在最新轮自身占比 ≥50% 且组数 >10 时触发；
    // 否则 focusEscalated=false，下面所有焦点判据走现行 turn 路径（零行为变化）。
    const surfaceSeqs = [...session.surface.nodes] as unknown as number[]
    // A1 名额的 barrier 豁免面（2.2.1 包二）：R 侧附件从 tagsBySeq 取（与硬保护位
    // attachment 同源）；A 侧附件罕见，由发射端 attachmentSeqs 事实门兜底（不降级≠可驱逐）。
    const barrierSeqs = new Set<number>()
    for (const [seq, input] of tagsBySeq) if (input.hasAttachment === true) barrierSeqs.add(seq)
    const focusTail = planFocusTail(atoms, surfaceSeqs, {
      protectFromTurn, cap: FOCUS_GROUP_CAP, latestTurn, shareThreshold: FOCUS_TURN_SHARE_THRESHOLD,
      quotaGroups: FOCUS_QUOTA_GROUPS, quotaBudgetRatio: FOCUS_QUOTA_BUDGET_RATIO,
      openTurn, charsPerToken: DEFAULT_CHARS_PER_TOKEN, attachmentSeqs: barrierSeqs,
      windowEffTokens: opts?.windowEffTokens,
    })
    const focusEscalated = focusTail.escalated
    const focal = focalLabels(atoms as AtomLike[], latestTurn, focalTurns, cwd)
    // tiered 档原料面（focalDocSet/medium 带 focalMedium + focalCommandLabels 取数）
    // 已随 T-3 焦点分级臂退役 2026-11-30（决策回放 0/175 分歧定谳，见 resolveFocalTiered 注）。
    const superseded = supersededMarks(tagsBySeq)
    // A1 事实门（2.2.1 包二）：只有全组 defined R 均被 superseded 判死的组进降级集；
    // 无 R 的组（中断轮/纯 A）不因位置降级——事实门不放宽（missing/live 门发射端仍拦）。
    // 降级=整组（A 与其 R 同进退），发射端对集内 A 放宽位置/轮次门。
    const demotedSeqs = new Set<number>()
    let demotedGroupCount = 0
    if (!focusEscalated && focusTail.demotedGroups.length > 0) {
      const typeBySeq = new Map<number, Atom['type']>()
      for (const a of atoms) typeBySeq.set(a.seq, a.type)
      for (const gseqs of focusTail.demotedGroups) {
        const rs = gseqs.filter(s => typeBySeq.get(s) === 'R')
        if (rs.length === 0) continue
        if (rs.every(s => superseded.get(s) === true)) {
          demotedGroupCount += 1
          for (const s of gseqs) demotedSeqs.add(s)
        }
      }
    }
    const st = this.stateOf(session)
    const sticky = this.ledgerOf(session).stickyActive()
    const candidates = new Map<number, RTagInput>()
    // 第一段：逐候选收集事实（tiered 熔断的全局占比二段化已随臂退役 2026-11-30）
    interface Fact { seq: number; turn: number; input: RTagInput; inOpenTurn: boolean; inFocus: boolean; regenerable?: boolean; stickyMember: boolean; focalMatch: boolean; isRecall: boolean }
    const facts: Fact[] = []
    for (const a of atoms) {
      if (a.type !== 'R') continue
      if (shadowed.has(a.seq)) continue
      const input = tagsBySeq.get(a.seq)
      if (input === undefined) continue
      candidates.set(a.seq, input)
      // P6-③ 裁定 2：召回对（recall_history/list_labels 的 result）可再生=再召回一次，
      // 全部硬保护位失效（轮闭合后进剪序）；排序照常走 freshness（刚引用=新鲜，迟剪）。
      // 未闭合轮的 R：本轮协议现场（模型可能尚未消化），硬保护不进排序
      const inOpenTurn = openTurn !== null && a.turn >= openTurn
      // P1（2026-11-17 注入预审实锤）：在轮已返回的召回 R 是**尚未消化的协议输入**——
      // 裁定 2 的"下次压缩驱逐"=轮闭合后的下一事务；同轮第二笔压缩事务把刚返回的
      // recall/list_labels 结果整组带走=高压时召回面自废（模型看不到本轮刚取的证据）。
      // 轮闭合后回到裁定 2 无条件进剪序。
      if (inOpenTurn && isRecallTool(input.tool)) continue
      // 焦点尾窗降级时，只有最新 cap 组内的 R 算焦点；其余走普通排序/释放阀。
      const inFocus = focusEscalated && focusTail.focusSeqs.has(a.seq)
      const keys = indexKeys(input.tags)
      const focalMatch = keys.some(k => focal.has(k))
      let regenerable: boolean | undefined
      const snap = st.snapshots.get(a.seq)
      if (snap !== undefined && this.host.fileSnapshot !== undefined && READ_TOOLS.has(input.tool)) {
        // 逐文件对比**自己的**基线：一次读多个文件时，必须全部 mtime+size 未变才算可再生。
        // 旧实现拿 files[0] 的当前快照去和 snap 的全部条目比，多文件读必然不等 ⇒ 恒 false（B3）。
        const stat = this.host.fileSnapshot
        regenerable = snap.size > 0 && [...snap.entries()].every(([key, base]) => {
          const cur = stat(key)
          return cur !== null && cur !== undefined && cur.mtimeMs === base.mtimeMs && cur.size === base.size
        })
      }
      // 硬保护只认**已定型 sticky** 轨；open 轨是词表观察对象——open 也保护会把
      // 文本信号的一切误报升级为硬保护（实测：正常输出挂 ALL_CAPS 候选码即成轨）。
      const stickyMember = input.tags.errorcodes.length > 0 && input.tags.files.some(f =>
        sticky.some(t => t.state === 'sticky' && t.file === f && input.tags.errorcodes.includes(t.errorcode)))
      facts.push({
        seq: a.seq, turn: a.turn, input, inOpenTurn, inFocus, regenerable, stickyMember, focalMatch,
        isRecall: isRecallTool(input.tool),
      })
    }
    // 宽度熔断（§2.5 v1.1）与 v1.2 路由 + v1.3 err exemplar + sticky 归因一枚化
    // （spike52 共现账 / spike53 去重账 / spike54 errHard2sup 零成本列背书）均为
    // tiered-only 机制，已随 T-3 焦点分级臂退役 2026-11-30——sticky 自此恒逐枚硬保、
    // err 签名不再进 hard（走词表/排序）。
    const entries: ScoredEntry[] = []
    // §D shadow counterfactual state — read-only; only used to log, never to emit.
    const shadowEnabled = resolveShadowEnabled(process.env)
    const shadowEntries: ScoredEntry[] = []
    const shadowHardBySeq = new Map<number, string[]>()
    for (const f of facts) {
      // 焦点尾窗降级时，焦点外 R 的 turn/label 焦点保护全部失效（组剪已按 focusSeqs
      // 保护最新 10 组；旧的同文档读不再因 label 命中被连带硬保）。
      // A1（包二）：事实门已判死的降级带 R 同样摘焦点位——判死组保焦点豁免=白烧名额。
      const demotedR = demotedSeqs.has(f.seq)
      const focusGate = (!focusEscalated || f.inFocus) && !demotedR
      // A1：降级带判死 R 的 label 焦点命中同样失效（focalNonRegenerable 保护位由本值
      // 裁决；quant 焦点位随 §D 臂退役 2026-11-30、三值焦点带随 T-3 臂退役 2026-11-30，
      // 焦点自此恒布尔通道）。
      const effectiveFocal = (focusEscalated ? f.inFocus : f.focalMatch) && !demotedR
      // P6-③ 裁定 2：召回对全部硬保护位失效（无条件进剪序；可再生=再召回一次）。
      const hardFlags = f.isRecall ? {} : {
        // 焦点尾窗降级时，open 轮只保焦点组；焦点外旧组可离场（尾窗之外=旧工作集）。
        // A1：降级带按位置排除 open 区，demotedR 与 inOpenTurn 仅在现场轮 turn 数据
        // 异常时共存——判死组不当本轮协议现场保（与 focusGate 同一放宽口径的兜底）。
        failureNoFollowR: f.inOpenTurn && (!focusEscalated || f.inFocus) && !demotedR,
        // sticky 逐枚硬保（T-3 归因一枚化随臂退役 2026-11-30，spike53 档案可考）。
        stickyMember: f.stickyMember,
        // 附件保护：空文本（纯附件 R）或文本+附件混合——文本桩会把 image/file 一起丢。
        attachment: f.input.resultText.length === 0 || f.input.hasAttachment === true,
        // 焦点轮非再生枚 hard（T-3 后焦点 hard 仅此一位；err exemplar 随臂删）。
        focalNonRegenerable: focusGate && f.focalMatch && f.regenerable !== true,
      }
      const scoreInput: ScoreInput = {
        rootSeq: f.seq, turn: f.turn, currentTurn: latestTurn, tags: f.input.tags,
        hard: hardFlags,
        regenerable: f.regenerable,
        // superseded 焦点豁免（T-3 v1.4）随臂退役 2026-11-30：命中焦点的枚照旧按
        // "被新版覆盖"插队先剪（非焦点释放阀 = spike54/55 定案保留面）。
        superseded: superseded.get(f.seq) === true ? true : undefined,
        focal: effectiveFocal,
      }
      entries.push({ rootSeq: f.seq, score: computeScore(scoreInput) })
      // §D shadow counterfactual (read-only, env-gated): demote the *content-value*
      // hard flags (sticky/focal/err) to soft ordering, KEEP protocol + attachment +
      // open-turn hard. Recomputed here; the emitted `plan` below is NOT affected.
      // Include every candidate (recall pairs already had hard={} so they match).
      if (shadowEnabled) {
        shadowHardBySeq.set(f.seq, Object.keys(hardFlags).filter(k =>
          (hardFlags as Record<string, boolean>)[k] === true
          && k !== 'failureNoFollowR' && k !== 'attachment'))
        shadowEntries.push({
          rootSeq: f.seq,
          score: computeScore({ ...scoreInput, hard: {
            failureNoFollowR: hardFlags.failureNoFollowR,
            attachment: hardFlags.attachment,
          } }),
        })
      }
    }
    // P6-③ 裁定 3：中断轮驱逐（closed 轮）——半截 A（有 tool-call 却有未应答 call）+
    // 孤儿 R（callId 无在世 issuer A， issuer 已被先行事务带走）无条件强制先行，"驱逐时机
    // =下次压缩"，无视目标量；该轮 user 消息保留（U 恒不在 factor 剪序）。半截 A 的已应答
    // R 同行入序——user 墓碑替 A 会让它们孤儿化（provider 400 同级形态），必须同事务同去。
    const issuerAlive = new Set<string>()
    const answered = new Set<string>()
    const rByCall = new Map<string, Atom>()
    for (const a of atoms) {
      if (a.type === 'A') for (const cid of a.toolCallIds) issuerAlive.add(cid)
      if (a.type === 'R' && a.toolCallIds[0] !== undefined) {
        answered.add(a.toolCallIds[0] as string)
        rByCall.set(a.toolCallIds[0] as string, a)
      }
    }
    const forcedFirst: number[] = []
    const forcedSeen = new Set<number>()
    const pushForced = (seq: number): void => {
      if (!forcedSeen.has(seq)) { forcedSeen.add(seq); forcedFirst.push(seq) }
    }
    for (const a of atoms) {
      if (openTurn !== null && a.turn >= openTurn) continue // open 轮 = 本轮协议现场，不驱逐
      if (a.type === 'A' && a.toolCallIds.length > 0 && a.toolCallIds.some(cid => !answered.has(cid))) {
        pushForced(a.seq)
        for (const cid of a.toolCallIds) {
          const r = rByCall.get(cid)
          if (r !== undefined) pushForced(r.seq)
        }
      }
      if (a.type === 'R' && a.toolCallIds[0] !== undefined && !issuerAlive.has(a.toolCallIds[0] as string)) {
        pushForced(a.seq)
      }
    }
    const plan = planPrune(entries, {
      targetReleaseChars,
      forcedFirstSeqs: forcedFirst,
    })
    // §D shadow counterfactual: run the same prune on the hard-demoted candidate set
    // and log cur-vs-shadow. This is observation only — `plan` above is what emits.
    if (shadowEnabled) this.logShadowCounterfactual(shadowEntries, plan, {
      targetReleaseChars, forcedFirst, tagsBySeq, shadowHardBySeq, latestTurn,
    })
    return {
      plan, candidates, tagsBySeq, latestTurn,
      focalSize: focal.size, stickyActive: sticky.length, shortfallChars: plan.shortfallChars,
      interruptedForcedSeqs: forcedFirst,
      focusEscalated, focusSeqs: focusTail.focusSeqs,
      focusGroupCount: focusTail.groupCount, latestTurnShare: focusTail.latestTurnShare,
      demotedSeqs, demotedGroupCount,
      quotaBandGroups: focusTail.demotedGroups.length, quotaUsed: focusTail.quotaUsed,
    }
  }

  /**
   * §D 影子反事实记录（只读）：在同一批候选上，把 sticky/focal/err 从硬保护降级为
   * 软排序后重算一次 planPrune，把「多释放了哪些枚、各因哪个降级位、cur vs shadow 的
   * released/shortfall」写进日志。发射用的 plan 完全不受影响——本方法不返回、不改状态。
   */
  private logShadowCounterfactual(
    shadowEntries: ScoredEntry[],
    plan: PrunePlan,
    o: {
      targetReleaseChars: number
      forcedFirst: number[]
      tagsBySeq: Map<number, { tool: string; tags: { sizeChars: number } }>
      shadowHardBySeq: Map<number, string[]>
      latestTurn: number
    },
  ): void {
    const path = resolveShadowLogPath(process.env)
    if (path === undefined) return
    try {
      const shadowPlan = planPrune(shadowEntries, {
        targetReleaseChars: o.targetReleaseChars,
        forcedFirstSeqs: o.forcedFirst,
      })
      const curOrder = new Set(plan.pruneOrder)
      const chars = (s: number): number => o.tagsBySeq.get(s)?.tags.sizeChars ?? 0
      const extraSeqs = shadowPlan.pruneOrder.filter(s => !curOrder.has(s)).map(s => ({
        seq: s, chars: chars(s), demoted: o.shadowHardBySeq.get(s) ?? [],
      }))
      appendFileSync(path, JSON.stringify({
        t: Date.now(), target: o.targetReleaseChars, latestTurn: o.latestTurn,
        candidates: shadowEntries.length,
        curReleased: plan.releasedChars, shadowReleased: shadowPlan.releasedChars,
        curShortfall: plan.shortfallChars, shadowShortfall: shadowPlan.shortfallChars,
        extraCount: extraSeqs.length, extraChars: extraSeqs.reduce((a, e) => a + e.chars, 0),
        extraSeqs,
      }) + '\n')
    } catch { /* observability must never affect the emitted decision */ }
  }

  /**
   * 压力剪一笔：决策 → 协议组（A+R 整组 + K pack）/ R-only 空桩 → prune-tx 成对发射。
   * 目标不达不放宽；组剪收益按区间实际 chars 复核。
   *
   * **2.2.2 根修（2026-11-26 session-43df801e 存档加载失败案）：本引擎不再发射任何
   * 非 append 的 tool/result。** 旧 C10 夹剪臂以「R-only tool/result replace 改写
   * inner text 保 callId 配对」发射，宿主 v4 fold 对该形态执行 requireTurn()，而压缩
   * 事务可落在轮间隙（手动 /compact 走宿主 idle maintenance，实证
   * compaction/start.data.turn === null）⇒ 无合法表达、写入侧不拦、下次加载整档
   * corrupt 拒载。根修当年把夹剪从「改写 R 节点」挪到「组剪检查点文本变体」；
   * C10 臂本体已于 2026-11-30 退役（原位瘦身缺省开覆盖同一信息轴），本引擎组剪
   * 检查点自此只有 交互/中性 两态文本；本段保留作教训锚——requireTurn 纪律由
   * slim 的开轮门控（detectOpenTurn 拒发）现役执行。
   */
  compactIfNeeded(session: Session, targetReleaseChars: number, opts?: { windowEffTokens?: number; reportShare?: { toolShare: number } }): CompactionResult | null {
    if (targetReleaseChars <= 0) return null
    const decision = this.decide(session, targetReleaseChars, opts)
    const { plan, tagsBySeq } = decision
    const atoms = this.host.atomize(session)
    const atomsBySeq = new Map<number, Atom>()
    for (const a of atoms) atomsBySeq.set(a.seq, a)
    // 派生视图 provenance（审查 P0-3 + 2026-11-14 alpha3 实锤）：不按文本前缀判桩——
    // 「replace 克隆 ∧ root 已 shadowed」一律算 stub，覆盖两类派生副本：
    //   ① R-only 空 tool/result 克隆（本引擎 prune-tx 产物）；
    //   ② 原生 toolResultPruner 的 head/middle/tail 切片（组剪之后二次收紧产物）。
    // 原文都在 append-only 日志、标签可召回；若把 ② 当 live R，组闭包永远不成立，
    // pruner 切片就会变成永久配重（alpha3 终态 63.5% surface 实证）。
    const shadowedForStub = this.shadowedSeqs(session)
    const eventLog = sessionEvents(session)
    const stubSeqs = new Set<number>()
    for (const a of atoms) {
      if (a.type !== 'R') continue
      const roots = resolveRootSeqs(eventLog, a.seq)
      if (roots.includes(a.seq)) continue
      if (!roots.some(r => shadowedForStub.has(r))) continue
      stubSeqs.add(a.seq)
    }
    const attachmentSeqs = new Set<number>()
    for (const a of atoms) {
      const ev = eventLog[a.seq] as { data?: Record<string, unknown> } | undefined
      if (ev !== undefined && hasAttachmentBlocks(ev.data)) attachmentSeqs.add(a.seq)
    }
    const surfaceSeqs = [...session.surface.nodes] as unknown as number[]
    const selected = new Set<number>(plan.pruneOrder)
    const focalTurns = this.cfg.focalTurns()
    const protectFromTurn = focalTurns > 0 ? decision.latestTurn - focalTurns + 1 : Number.POSITIVE_INFINITY
    const openTurn = detectOpenTurn(session)
    const groupPlan = planProtocolGroups(atoms, surfaceSeqs, selected, {
      protectFromTurn, openTurn,
      // 焦点尾窗降级时只保护最新 10 组；未降级传 null = 旧 turn/open 判据字节不变。
      focusSeqs: decision.focusEscalated ? decision.focusSeqs : null,
      stubSeqs, attachmentSeqs,
      // A1（包二）：升级态走原 cap 路径（demotedSeqs 本就为空，显式置 null 上双保险）；
      // 非升级态透传事实门降级集——空集时发射面与旧行为逐字节一致。
      demotedSeqs: decision.focusEscalated ? null : (decision.demotedSeqs.size > 0 ? decision.demotedSeqs : null),
    })
    // [argp-quota] 影子列（2.2.1 包二，纯遥测）：本笔降级带的组形/名额账。放在事务
    // 前是因为 dispatch 影子记录早于发射落盘、拿不到组剪后计数；evicted* 为本笔发射
    // 计划口径（事实门全过 ⇒ 组可驱逐，实际是否随区间落盘受 prune-tx 预检）。
    if (decision.demotedGroupCount > 0 || decision.quotaBandGroups > 0) {
      const demotedHit = groupPlan.groups.filter(g => decision.demotedSeqs.has(g.aSeq))
      const quotaRecord = {
        t: Date.now(), mode: 'quota',
        quotaUsed: decision.quotaUsed, quotaBandGroups: decision.quotaBandGroups,
        demotedGroups: decision.demotedGroupCount,
        evictedGroups: demotedHit.length,
        evictedChars: demotedHit.reduce((n, g) => n + g.chars, 0),
      }
      this.host.log.info('[argp-quota] ' + JSON.stringify(quotaRecord))
      // 影子流水落盘（同 ARGP_FACTOR_DISPATCH_LOG 通道）：台架/评测臂靠这行判
      // 「名额是否真咬」——log.info 在 bench 取证里不可见，不落盘=观察哨失明。
      const quotaPath = resolveDispatchShadowLogPath()
      if (quotaPath !== undefined) {
        try { appendFileSync(quotaPath, JSON.stringify(quotaRecord) + '\n') } catch { /* 落盘失败不改变任何发射 */ }
      }
    }
    const intervals: { seqs: number[]; chars: number; atoms: Atom[] }[] = []
    const tombstones: { type: 'user'; text: string }[] = []
    const consumed = new Set<number>()
    // 1) 协议组（A+R + 旧 A+桩 K pack）：整组离场，单个 user 压缩检查点占位（模型可见）。
    //    文本两态（2.2.2 根修后不再有 tool/result 形态；C10 夹剪文本态随臂退役 2026-11-30）：
    //      - 交互组 ⇒ 专段带 tool: 即时指针（P7=带 + ZT7/ZT10，措辞只提在场成员）；
    //      - 其余 ⇒ 零指针中性标记。
    for (const g of groupPlan.groups) {
      intervals.push({ seqs: g.seqs, chars: g.chars, atoms: g.atoms })
      const text = this.groupCheckpointText(g, tagsBySeq)
      tombstones.push({ type: 'user', text })
      for (const s of g.seqs) consumed.add(s)
    }
    // 2) forced A 未被组吸收：无 R 在面 ⇒ 仍可整节点离场（检查点）；有 R 留下 ⇒ A 不动，
    //    其 selected R 走 R-only 空桩，配对不破。
    const rCalls = new Set<string>()
    for (const a of atoms) {
      if (a.type === 'R' && a.toolCallIds[0] !== undefined) rCalls.add(a.toolCallIds[0] as string)
    }
    for (const seq of selected) {
      if (consumed.has(seq)) continue
      const atom = atomsBySeq.get(seq)
      if (atom?.type !== 'A') continue
      const hasR = atom.toolCallIds.some(cid => rCalls.has(cid))
      if (hasR) continue
      intervals.push({ seqs: [seq], chars: atom.text.length, atoms: [atom] })
      // forced-A 单节点检查点同走 prose-keep（2026-12-07）：无 R 在面的 A 散文字格同带。
      tombstones.push({ type: 'user', text: appendProseKeep(FACTOR_COMPACTED_MARKER, atom.proseText) })
      consumed.add(seq)
    }
    // 3) R-only（2.2.2 打包带走裁定，2026-11-26 存档加载失败案）：闭包之后走到这里的，
    //    只剩**整组无法闭包**的 selected R（sibling 带附件 / 组在焦点或 open 区 / A 与 R
    //    在 surface 上不连续）——正常形态已被上面的闭包整组带走。旧「空 tool/result 克隆」
    //    桩形态废止：宿主 v4 fold 要求非 append 的 tool/result 必须落在开放轮内，而压缩
    //    事务可发生在 step/end↔step/start 甚至 turn 间隙（1147 等 6 枚实锤）⇒ 该形态是
    //    存档不可加载的毒源。issuer 在世 ⇒ held 并计入真实缺口（下方 warn 判据），
    //    绝不再静默；孤儿 R（issuer 已离场，含本事务刚被组剪/forced-A 消费的 issuer）
    //    ⇒ 压缩检查点。issuerAlive 必须排除 consumed，否则"issuer 刚离场"的 R 会被
    //    当活体配对而漏剪。
    const issuerAlive = new Set<string>()
    for (const a of atoms) {
      if (a.type === 'A' && !consumed.has(a.seq)) for (const cid of a.toolCallIds) issuerAlive.add(cid)
    }
    let halfSplitHeld = 0
    let heldChars = 0
    for (const seq of groupPlan.rOnly) {
      if (consumed.has(seq)) continue
      const atom = atomsBySeq.get(seq)
      const input = tagsBySeq.get(seq)
      if (atom === undefined || input === undefined || input.callId === undefined) continue
      if (attachmentSeqs.has(seq)) { heldChars += input.tags.sizeChars; continue } // 附件 R 不可文本召回：保留活体
      if (issuerAlive.has(input.callId)) { halfSplitHeld += 1; heldChars += input.tags.sizeChars; continue }
      consumed.add(seq)
      intervals.push({ seqs: [seq], chars: input.tags.sizeChars, atoms: [atom] })
      tombstones.push({ type: 'user', text: FACTOR_COMPACTED_MARKER })
    }
    if (halfSplitHeld > 0) {
      this.host.log.info('[argp-factor] 半拆组保留 ' + halfSplitHeld
        + ' 枚 R（issuer 在世不剪单 R；打包带走裁定）')
    }
    if (intervals.length === 0) {
      // 缺口口径修正（2026-11-27）：planPrune 逐枚累计达标（retention-score.ts:217-229），
      // 被 held 的 R 其字符**已经**算进 releasedChars ⇒ shortfall 归零 ⇒ 旧版这里静默 return
      // null，一笔不释放也不告警（实测 seed23 round4/5 selR=13/held=13/res=null、chars 反涨）。
      // held/附件保留量是真实缺口，必须并入 warn 判据，"零释放"从此不可静默。
      const gap = Math.max(plan.shortfallChars, heldChars)
      if (gap > 0) {
        this.host.log.warn('[argp-factor] 降级链：可剪面释放不足，缺口 ' + gap
          + ' chars（plan shortfall=' + plan.shortfallChars + '，半拆/附件保留=' + heldChars
          + '；硬保护成员未入区，少剪并上报，不放宽判据）')
      }
      // 无可剪区间也到墙了：留存集的工作集族大 R 仍可夹剪释放（wall 案兜底面）。
      this.slimWall(session)
      return null
    }
    // 手动回执份额上下文（2026-12-07 compactNow 接线）：分母 = 事务开始在面的非桩 R 原子数
    //（桩是已压缩占位，用户心智里不是「在面工具」）。自动路径不传 ⇒ 回执逐字节不变。
    const reportShare = opts?.reportShare !== undefined
      ? { toolShare: opts.reportShare.toolShare, toolCallsVisible: atoms.filter(a => a.type === 'R' && !stubSeqs.has(a.seq)).length }
      : undefined
    const result = pruneIntervals(this.host, session, intervals, intervals.length, false, tombstones, 'factor-prune', undefined, reportShare)
    if (result !== null) {
      // 发射成功立即入账（词表零轮延迟）；组区间逐个 R 记账，A 不入账。逐条以真实
      // shadowed 复核——未被 shadow 的区间（事务预检剔除等）不得误记。
      const shadowedNow = this.shadowedSeqs(session)
      for (const iv of intervals) {
        for (const seq of iv.seqs) {
          if (!shadowedNow.has(seq)) continue
          const atom = atomsBySeq.get(seq)
          const input = tagsBySeq.get(seq)
          if (atom?.type === 'R' && input !== undefined) {
            // 审查 P1-4：账本键用 append 根 seq（克隆节点上可能带 tags；按 clone seq 记账
            // 会让 recall 取到空克隆）。root 无 tags 时回退当前 input。
            const roots = resolveRootSeqs(eventLog, seq)
            const rootSeq = roots[0] ?? seq
            const rootInput = tagsBySeq.get(rootSeq) ?? input
            // preview 必须同行透传（ZT6）：漏传 = 在线账本无预览、重建有 ⇒ 词表漂移。
            this.ledgerOf(session).addPruned({ rootSeq, turn: atom.turn, tags: rootInput.tags, preview: rootInput.preview })
          }
        }
      }
      const released = intervals.reduce((n, iv) => n + iv.chars, 0)
      const shortfall = Math.max(0, targetReleaseChars - released)
      this.host.log.info('[argp-factor] 组剪 ' + groupPlan.groups.length + ' 组 / R-only '
        + (intervals.length - groupPlan.groups.length) + ' 区间；释放 ' + released + ' / 目标 '
        + targetReleaseChars + ' chars'
        + '；sticky 活跃 ' + decision.stickyActive + '；焦点标签 ' + decision.focalSize)
      if (shortfall > 0) {
        this.host.log.warn('[argp-factor] 目标未达：缺口 ' + shortfall
          + ' chars（可剪/硬保护面耗尽；少剪并上报，不放宽判据）')
      }
      // 桩游程随剪回收（2026-11-26 session-43df801e 审计，见 reclaimStubRuns）：放在
      // 主事务**之后**——本笔新落盘的桩与表面既有同文桩邻接成的新游程也能当笔收编。
      this.reclaimStubRuns(session)
      // 墙时机夹剪（wall 案，2026-11-30）：工作集族在落地层豁免后，截断时机归压缩
      // 触发——组剪事务之后对留存集的工作集族大 R 就地夹剪（与组剪选择解耦，
      // 只补「保留集大 R 全量压面」这一极）。
      this.slimWall(session)
    }
    return result
  }

  /**
   * 落地精简（arrived 态；调用方 = argp-engine pre-step，钩位 = bindSession/
   * skipPresets 之后的破坏性路径侧）。契约全文见 in-place-slim.ts 文件头，
   * 时机语义单态（随剪对照案已退役）：
   *  - 候选 = 游标之后**新 append** 的 tool/result ∧ 事件自身在面（replace 克隆
   *    root≠自身排除）∧ ∉shadowed ∧ ∉已瘦 ∧ 无附件 ∧ 非召回工具副本（isRecallTool
   *    = 与 decide 事实收集层同族的反递归闸）∧ 文本达瘦身阈；每批 ≤8 枚旧者先；
   *  - 冷 resume 不追改历史：首见把游标定到日志尾即返——历史大原子属组剪
   *    决策面，落地语义只覆盖引擎活体期间新落的原子（确定性 + 臂纯度）；
   *  - 开轮豁免**不存在**（设计语义恒然）：落地即现场，
   *    「刚要大结果」也照桩——双栖与指南承担找回；但开轮门控保留（轮间隙/畸形轮
   *    无合法表达，session-43df801e 纪律）；
   *  - 改写发生在**面尾** ⇒ 前缀缓存零撕裂（该处尚无缓存）、delta 记账连续；锚点
   *    仍走共享发射段全量重估（重保守冗余）；
   *  - **绝不刷新 systemPrompt.context 目录快照**：目录 cadence 锁压缩事务——目录
   *    churn = 系统头部全前缀未命中价重灌，比落地省的账贵一两个量级。双栖入账
   *    （addPruned）即时生效 ⇒ list_labels 活表 / search_history 字面带 /
   *    recall_history(自派生标签) 三级阶梯立即可用；
   *  - 异常自闭环：emitSlimTx 内 try/catch + 事务 error-end，外层 pre-step 再兜
   *    一层，不阻断本步。
   */
  slimArrivals(session: Session): void {
    if (this.cfg.slimMode !== 'arrived') return
    const st = this.stateOf(session)
    const openTurn = detectOpenTurn(session)
    if (openTurn === null || openTurn < 0) {
      // pre-step 时点理论上恒有开轮；防御门兜底——轮间隙/畸形轮无合法表达。
      this.host.log.info('[argp-slim/arrived] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本步跳过落地瘦身')
      return
    }
    if (st.arrivedUpToSeq < 0) {
      st.arrivedUpToSeq = session.seq as unknown as number
      return
    }
    const from = st.arrivedUpToSeq
    if ((session.seq as unknown as number) <= from) return
    const events = sessionEvents(session)
    const shadowed = this.shadowedSeqs(session)
    // 结构初筛（pre-step 热路径成本）：便宜判据先过一遍，一个候选都没有就不触发
    // tagRsFromLog 全量重贴标。
    const raw: Array<{ seq: number; turn: number; text: string }> = []
    for (let s = from + 1; s <= (session.seq as unknown as number); s++) {
      const ev = events[s] as { type?: string; data?: Record<string, unknown> } | undefined
      if (ev === undefined || ev.type !== 'tool/result' || ev.data === undefined) continue
      if (st.slimmedSeqs.has(s) || shadowed.has(s)) continue
      if (!resolveRootSeqs(events, s as never).includes(s as never)) continue
      if (hasAttachmentBlocks(ev.data)) continue
      const textRaw = rawEventText(session, s as never)
      if (textRaw === null) continue
      const turnRaw = ev.data['turn']
      raw.push({ seq: s, turn: typeof turnRaw === 'number' ? turnRaw : openTurn, text: textRaw.text })
    }
    st.arrivedUpToSeq = session.seq as unknown as number
    if (raw.length === 0) return
    // 懒贴标：候选存在才付一次全量重贴（与 observe 同函数同参 ⇒ 标签逐字节一致）。
    const cwd = (session as unknown as { header?: { cwd?: string } }).header?.cwd
      ?? sessionCwdFromEvents(events as never)
    const tagsBySeq = tagRsFromLog(events as never, cwd, seq => resolveRootSeqs(events as never, seq))
    const cands: SlimCandidateInput[] = []
    for (const c of raw) {
      const input = tagsBySeq.get(c.seq)
      if (input === undefined) continue
      // 落地层豁免：召回族（反递归）+ 工作集族（操作数保真——pre-step 即桩会让模型
      // 从未见过刚读到的内容；其截断时机归墙，slimWall 补位）+ 附件。
      if (isRecallTool(input.tool) || isWorkingSetTool(input.tool) || input.hasAttachment === true) continue
      cands.push({ seq: c.seq, turn: c.turn, tool: input.tool, text: c.text })
    }
    const selection = selectSlimCandidates(cands)
    if (selection.length === 0) return
    this.emitSlimTx(session, selection, tagsBySeq, openTurn)
  }

  /**
   * 墙时机夹剪（wall 案，2026-11-30）：工作集族大 R 的截断时机补位。
   *
   * 为什么需要：落地层对工作集族（read/write/edit/grep/glob，working-set-tools.ts
   * 单一事实源）豁免——pre-step 即桩会让模型**从未见过**刚请求的内容，而该内容正是
   * 下一步动作的操作数。豁免把截断时机推到压缩触发；但组剪本体只做「整枚离场/整枚
   * 保留」两极，保留集里的大 R 会以全量形态压面 ⇒ 本笔在组剪事务之后（或无可剪
   * 区间兜底面）对**当前留存集**的工作集族大 R 就地夹剪（CLIP_SHAPE 头尾桩 + 标记
   * + 双栖可召回），与档案族的整枚剪离场并行，不改变 decide/组剪的任何选择。
   *
   * 契约：
   *  - 时机 = compactIfNeeded 内（压力已触发），slimMode 同闸（off 态零动作）；
   *  - 开轮门控：压缩事务可落在轮间隙（手动 /compact 走 idle maintenance），非
   *    append tool/result 无合法表达 ⇒ detectOpenTurn 拒发（2.2.2 根修教训现役执行）；
   *  - 候选只认工作集族（召回族两侧都不进——落地侧已排除，墙侧同闸）∧ 面存活 ∧
   *    ∉shadowed ∧ ∉已瘦 ∧ 克隆 root=自身 ∧ 无附件 ∧ 文本达瘦身阈；
   *  - 发射形与 arrived 完全同源（emitSlimTx 单事务形），只换日志案别（'wall'）。
   */
  slimWall(session: Session): void {
    if (this.cfg.slimMode !== 'arrived') return
    const openTurn = detectOpenTurn(session)
    if (openTurn === null || openTurn < 0) {
      this.host.log.info('[argp-slim/wall] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本笔墙夹剪跳过')
      return
    }
    const st = this.stateOf(session)
    const eventLog = sessionEvents(session) as unknown as EventLike[]
    const shadowed = this.shadowedSeqs(session)
    const surfaceNodes = session.surface.nodes as unknown as number[]
    const raw: Array<{ seq: number; turn: number; text: string }> = []
    for (const seq of surfaceNodes) {
      const ev = eventLog[seq]
      if (ev === undefined || ev.type !== 'tool/result' || ev.data === undefined) continue
      if (st.slimmedSeqs.has(seq) || shadowed.has(seq)) continue
      if (!resolveRootSeqs(eventLog, seq as never).includes(seq as never)) continue
      if (hasAttachmentBlocks(ev.data)) continue
      const textRaw = rawEventText(session, seq as never)
      if (textRaw === null) continue
      const turnRaw = (ev.data as Record<string, unknown>)['turn']
      raw.push({ seq, turn: typeof turnRaw === 'number' ? turnRaw : openTurn, text: textRaw.text })
    }
    if (raw.length === 0) return
    const cwd = (session as unknown as { header?: { cwd?: string } }).header?.cwd
      ?? sessionCwdFromEvents(eventLog as never)
    const tagsBySeq = tagRsFromLog(eventLog as never, cwd, seq => resolveRootSeqs(eventLog as never, seq))
    const cands: SlimCandidateInput[] = []
    for (const c of raw) {
      const input = tagsBySeq.get(c.seq)
      if (input === undefined) continue
      if (!isWorkingSetTool(input.tool)) continue
      cands.push({ seq: c.seq, turn: c.turn, tool: input.tool, text: c.text })
    }
    const selection = selectSlimCandidates(cands)
    if (selection.length === 0) return
    this.emitSlimTx(session, selection, tagsBySeq, openTurn, 'wall')
  }

  /**
   * 瘦身发射段（slim 层**唯一**事务形）：start → summary（全跨度 claim）→ 逐枚
   * prune + 单节点 replace（头尾桩克隆 tool/result，callId 逐字）→ end → 双栖入账
   * （addPruned + slimmedSeqs）→ 锚点全量重估。span 守卫/配对护栏/error-end 兜底
   * 逐字共用；日志前缀由时机案别给出（`[argp-slim/arrived]` / `[argp-slim/wall]`），
   * 模式字样不得进任何模型可见面。
   */
  private emitSlimTx(
    session: Session,
    selection: SlimCandidateInput[],
    tagsBySeq: ReadonlyMap<number, RTagInput>,
    openTurn: number,
    caseLabel: 'arrived' | 'wall' = 'arrived',
  ): void {
    const st = this.stateOf(session)
    const eventLog = sessionEvents(session) as unknown as EventLike[]
    // 逐枚克隆构造（发射前完成全部可抛的构造期工作；selection 与 surface 之间无
    // await ⇒ 无陈旧窗口）。
    interface SlimPlan { seq: number; turn: number; data: Record<string, unknown>; stub: string; freed: number }
    const plans: SlimPlan[] = []
    for (const c of selection) {
      const ev = eventLog[c.seq]
      if (ev?.type !== 'tool/result' || ev.data === undefined) continue
      const stub = slimResultText(c.tool, c.text)
      if (stub === null) continue
      const data = structuredClone(ev.data as unknown as Record<string, unknown>)
      const msg = data['message']
      if (msg === null || typeof msg !== 'object') continue
      ;(msg as Record<string, unknown>)['content'] = [{ type: 'text', text: stub }]
      const turnRaw = data['turn']
      plans.push({
        seq: c.seq, turn: typeof turnRaw === 'number' ? turnRaw : c.turn,
        data, stub, freed: c.text.length - stub.length,
      })
    }
    if (plans.length === 0) return
    // 全跨度 span（summary claim 的连续面切片，prune-tx 同守卫：首尾在面 + 不罩系统头）。
    const surfaceNodes = session.surface.nodes as unknown as number[]
    const first = plans[0]!.seq
    const last = plans[plans.length - 1]!.seq
    const startIdx = surfaceNodes.indexOf(first)
    const endIdx = surfaceNodes.indexOf(last)
    if (startIdx < 0 || endIdx < startIdx) {
      this.host.log.warn('[argp-slim] 跨度不在当前表面（发射前表面被改写？）：本笔跳过')
      return
    }
    if (startIdx === 0 && eventLog[surfaceNodes[0]!]?.type === 'system/message') {
      this.host.log.warn('[argp-slim] 跨度罩住受保护系统头：本笔跳过')
      return
    }
    const rangeSeqs = surfaceNodes.slice(startIdx, endIdx + 1) as unknown as number[]
    const compactionId = CompactionId('argp-graph-' + randomUUID())
    const lifecycle = { compactionId, turn: openTurn }
    const sourceCommandIdField: Record<string, unknown> =
      this.host.compactSourceCommandId === undefined ? {} : { sourceCommandId: this.host.compactSourceCommandId }
    const startEvent = session.append('compaction/start', { ...lifecycle, ...sourceCommandIdField } as never)
    let ended = false
    try {
      const freedTotal = plans.reduce((n, p) => n + p.freed, 0)
      session.append('compaction/summary', {
        ...lifecycle, ...sourceCommandIdField,
        summary: [{
          type: 'text',
          text: compactionSummaryText('in-place-slim', {
            count: plans.length, intervals: plans.length, toolCalls: plans.length,
            releaseTokens: estimateSurfaceRelease(session, plans.map(p => p.seq), plans.map(p => p.stub).join('')),
          }),
        }],
        shadowedRange: { start: asSeq(first), end: asSeq(last) },
        shadowedSeqs: rangeSeqs,
        shadowedTokenCount: shadowedTokensOf(freedTotal),
        provider: 'argp',
        model: 'deterministic-guards',
      } as never)
      for (const p of plans) {
        const prune = session.append('compaction/prune', {
          shadowedRange: { start: asSeq(p.seq), end: asSeq(p.seq) },
          shadowedSeqs: asSeqs([p.seq]),
          shadowedTokenCount: shadowedTokensOf(p.freed),
        })
        // 原位单节点 replace：宿主 fold 对此形态只过 requireTurn（开轮已门控）；
        // callId/isError/消息 id 逐字保留 ⇒ 配对与投影不变；源声明含 start+prune+本体。
        session.append('tool/result', p.data as never, {
          surfaceOp: { op: 'replace', startSeq: asSeq(p.seq), endSeq: asSeq(p.seq) },
          sourceEventSeqs: asSeqs([startEvent.seq, prune.seq, p.seq]),
        })
      }
      session.append('compaction/end', { ...lifecycle, ...sourceCommandIdField } as never)
      ended = true
      // tool-pairing 观测护栏（prune-tx 同款：只观测不改写；callId 保留下本应恒真）。
      try {
        const postNodes = session.surface.nodes as unknown as number[]
        const tail = postNodes[postNodes.length - 1]
        if (tail !== undefined && !toolPairingBalancedAfter(session, tail as never)) {
          throw new Error('unanswered tool call crosses the trailing surface cut')
        }
      } catch (pairError: unknown) {
        this.host.log.error('[argp-slim] tool-pairing invariant violated after slim (observability only): '
          + (pairError instanceof Error ? pairError.message : String(pairError)))
      }
      // 双栖入账：原 seq 进被剪账本（rootSeq 去重幂等——在线/冷 resume 重放同路）
      // ⇒ recall_history(原标签) 逐字全文；被动目录收录等下一次压缩刷新（cadence
      // 锁压缩，见 slimArrivals 注记；list_labels 走活账本不受影响）。
      const ledger = this.ledgerOf(session)
      for (const p of plans) {
        const input = tagsBySeq.get(p.seq)
        if (input === undefined) continue
        ledger.addPruned({ rootSeq: p.seq, turn: p.turn, tags: input.tags, preview: input.preview })
        st.slimmedSeqs.add(p.seq)
      }
      // 锚点重置（prune-tx 换代语义同构：全 surface 重估，anchor=日志尾下一 seq，
      // 防中间位置替换副本被 delta 二次计价；arrived 态替换在面尾，此为重保守冗余）。
      const rst = this.host.stateOf(session)
      const anchorStats = visibleCharStats(session)
      rst.lastRealPromptTokens = Math.ceil(estTokensFromStats(anchorStats.chars, anchorStats.cjk))
      rst.lastRealOutTokens = 0 // 2.3.3：全量重估锚点不带残留 out（prune-tx 同构）
      rst.lastRealAnchorSeq = session.seq
      this.host.log.info('[argp-slim/' + caseLabel + '] 原位瘦身 ' + plans.length + ' 枚 / 释放 '
        + freedTotal + ' chars（openTurn=' + openTurn + '，候选 ' + selection.length + '）')
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      if (!ended) {
        try {
          session.append('compaction/end', { ...lifecycle, ...sourceCommandIdField, error: message } as never)
        } catch { /* 未配对 start 可被 inspectCompactionEntryState 检出 */ }
      }
      this.host.log.warn('[argp-slim/' + caseLabel + '] 原位瘦身事务失败（主流程不受影响）：' + message)
    }
  }

  /**
   * 事件触发隐思考·计划面（2026-12-07 批；发射与投影见 src/thinking-hide.ts，
   * 触发接线在 ArgpEngine——本方法是纯计划，供锁直测）。
   *
   * 裁决（用户 2026-12-07 定稿）：
   *  - **跨轮**在面 assistant（含 reasoning 块者）⇒ `del`（零仿写面）；`stubMode`
   *    （400 签名翻档后）⇒ `stub`；
   *  - **开轮焦点槽**内 ⇒ 逐字保留（工作台）。槽=复用 planFocusTail 的裁决形：
   *    升级态=最新 FOCUS_GROUP_CAP 组（focusSeqs 并入）；非升级态=开区按位置的
   *    最新 quotaUsed 组（名额=min(20, ⌊0.3·W_eff·cpt÷组均字符⌋)，窗未知回退 20）；
   *  - **开轮出槽**（含无组的裸 A）⇒ `stub`（红线：开轮永不删块，wire 义务实锤）；
   *  - 覆盖账从日志里既有 `plugin:argp/thinking-hide` marker 按序重建（del/stub 幂等跳过；
   *    `stubMode` 翻档 ⇒ 历史 del 覆盖者重新点名补桩，stub 为终形不再回翻）；
   *  - 畸形日志（openTurn=-1 号读不出）⇒ 空计划拒发（宁缺勿错，prune-tx 同纪律）。
   */
  planThinkingHide(session: Session, opts: { windowEffTokens?: number; stubMode?: boolean }): {
    targets: ThinkHideTarget[]
    stats: { del: number; stub: number; slot: number; skipped: number; openTurn: number | null }
  } {
    const events = sessionEvents(session) as unknown as EventLike[]
    const surfaceSeqs = [...session.surface.nodes] as unknown as number[]
    const openTurn = detectOpenTurn(session)
    const empty = { targets: [] as ThinkHideTarget[], stats: { del: 0, stub: 0, slot: 0, skipped: 0, openTurn } }
    if (openTurn !== null && openTurn < 0) return empty
    // 覆盖账（冷 resume 同路：marker 在日志里，扫出来即现行覆盖）。
    const covered = new Map<number, ThinkHideTarget['mode']>()
    for (const e of events) {
      if (e.type !== THINKING_HIDE_EVENT) continue
      const ts = (e.data as { targets?: unknown } | undefined)?.targets
      if (!Array.isArray(ts)) continue
      for (const t of ts) {
        if (t === null || typeof t !== 'object') continue
        const row = t as { seq?: unknown; mode?: unknown }
        if (typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq)) continue
        if (row.mode !== 'del' && row.mode !== 'stub') continue
        covered.set(row.seq, row.mode)
      }
    }
    const { atoms, tagsBySeq } = this.observe(session)
    const latestTurn = atoms.reduce((m, a) => Math.max(m, a.turn), 0)
    const focalTurns = this.cfg.focalTurns()
    const protectFromTurn = focalTurns > 0 ? latestTurn - focalTurns + 1 : Number.POSITIVE_INFINITY
    const barrierSeqs = new Set<number>()
    for (const [seq, input] of tagsBySeq) if (input.hasAttachment === true) barrierSeqs.add(seq)
    const focusTail = planFocusTail(atoms, surfaceSeqs, {
      protectFromTurn, cap: FOCUS_GROUP_CAP, latestTurn, shareThreshold: FOCUS_TURN_SHARE_THRESHOLD,
      quotaGroups: FOCUS_QUOTA_GROUPS, quotaBudgetRatio: FOCUS_QUOTA_BUDGET_RATIO,
      openTurn, charsPerToken: DEFAULT_CHARS_PER_TOKEN, attachmentSeqs: barrierSeqs,
      windowEffTokens: opts.windowEffTokens,
    })
    // 开区组（pos ≥ 首个 turn≥openTurn 的原子位置；与 planFocusTail 的 openFromPos
    // 同构）：非升级态槽=按位置最新 quotaUsed 组的 A；升级态再并入 focusSeqs（其
    // 本身=最新 cap 组 A+R）。无 tool-call 的裸 A 不成组 ⇒ 天然出槽。
    const atomBySeq = new Map<number, Atom>()
    for (const a of atoms) atomBySeq.set(a.seq, a)
    const posOf = new Map<number, number>()
    for (let i = 0; i < surfaceSeqs.length; i += 1) posOf.set(surfaceSeqs[i], i)
    let openFromPos = Number.POSITIVE_INFINITY
    if (openTurn !== null) {
      for (let i = 0; i < surfaceSeqs.length; i += 1) {
        const at = atomBySeq.get(surfaceSeqs[i])
        if (at !== undefined && at.turn >= openTurn) { openFromPos = i; break }
      }
    }
    const openGroupASeqs: number[] = []
    if (openTurn !== null) {
      for (const a of atoms) {
        if (a.type !== 'A' || a.toolCallIds.length === 0) continue
        const p = posOf.get(a.seq)
        if (p === undefined || p < openFromPos) continue
        openGroupASeqs.push(a.seq)
      }
      openGroupASeqs.sort((x, y) => (posOf.get(x) ?? 0) - (posOf.get(y) ?? 0))
    }
    const slotTarget = focusTail.escalated ? FOCUS_GROUP_CAP : focusTail.quotaUsed
    const slotASeqs = new Set<number>(openGroupASeqs.slice(Math.max(0, openGroupASeqs.length - slotTarget)))
    if (focusTail.escalated) for (const s of focusTail.focusSeqs) slotASeqs.add(s)
    const crossMode: ThinkHideTarget['mode'] = opts.stubMode === true ? 'stub' : 'del'
    const targets: ThinkHideTarget[] = []
    let del = 0
    let stub = 0
    let slot = 0
    let skipped = 0
    for (const seq of surfaceSeqs) {
      const ev = events[seq]
      if (ev?.type !== 'assistant/message') continue
      const message = (ev.data as { message?: { content?: unknown; turn?: unknown } } | undefined)?.message
      const content = message?.content
      if (!Array.isArray(content) || !content.some(b => b !== null && typeof b === 'object'
        && (b as { type?: unknown }).type === 'reasoning')) continue
      const atom = atomBySeq.get(seq)
      const turn = atom?.turn ?? (typeof message?.turn === 'number' ? message.turn : undefined)
      if (turn === undefined) continue // 轮号读不出 ⇒ 不臆测（prune-tx 拒发同纪律）
      if (openTurn !== null && turn >= openTurn) {
        if (slotASeqs.has(seq)) { slot += 1; continue }
        if (covered.get(seq) === 'stub') { skipped += 1; continue } // 桩=终形，重发同文无增益
        targets.push({ seq, mode: 'stub' })
        stub += 1
        continue
      }
      const c = covered.get(seq)
      if (c === 'stub' || (c === 'del' && crossMode === 'del')) { skipped += 1; continue }
      targets.push({ seq, mode: crossMode })
      if (crossMode === 'del') del += 1
      else stub += 1
    }
    return { targets, stats: { del, stub, slot, skipped, openTurn } }
  }

  /**
   * 表面桩游程随剪回收（2026-11-26 审计：桩 kind=compact-checkpoint ⇒ atomize 判 X，
   * 永不进 A+R 剪枝面；prose 三桶带按 own-kind 排除 ⇒ 双盲不可回收；§11.8 归并通道
   * 随图臂退役 ⇒ 跨事务累积泄漏 + 同文连排破坏角色交替）。
   * 事务内的相邻同文并条（prune-tx 归并 pass）已阻断新游程生成；本方法处理**跨事务
   * 累积与存量会话**：扫当前表面极大同文 checkpoint 桩游程（≥FACTOR_STUB_RUN_MIN），
   * 发一笔 tombstone-merge 事务每条并一。纪律：判据认 kind+逐字节同文，不认文案子串
   * （避开图臂 '[elided ' 文案漂移坑）；同文 ⇒ 归并零信息损失（交互桩文本含各自
   * keys，异文自然不并，指针语义保留）。**绝不独立发维护事务**——只在 compactIfNeeded
   * 已有事务落地（surface 已换代、换代税已交）后随剪执行；异常只记日志不影响主事务。
   * 倒挂机理（§8-12）：游程按**面投影位置序**采集——早先事务剪靠后区段（墓碑 seq 小、
   * 落位靠后），晚些事务剪靠前区段（墓碑 seq 大、落位靠前）⇒ 游程首尾数值倒挂，发出的
   * shadowedRange `start > end` 是宿主契约内的面位置端点形态（claim↔replace 同形同倒，
   * 回归锁 surface-fold-legality）；**勿排序**，排序与 replace 折叠几何不相容。
   */
  private reclaimStubRuns(session: Session): void {
    try {
      const events = sessionEvents(session) as readonly unknown[]
      const surface = [...session.surface.nodes] as unknown as number[]
      const stubTextAt = (seq: number): string | null => {
        const ev = events[seq] as { type?: string; data?: { source?: unknown } } | undefined
        if (ev?.type !== 'user/message') return null
        const src = ev.data?.source
        if (src === undefined || !isCompactCheckpointSource(src as never)) return null
        const text = proseTextOf(ev as never)
        return text !== null && text !== '' ? text : null
      }
      const runs: { seqs: number[]; text: string }[] = []
      let cur: number[] = []
      let curText: string | null = null
      const flush = (): void => {
        if (curText !== null && cur.length >= FACTOR_STUB_RUN_MIN) runs.push({ seqs: cur, text: curText })
        cur = []
        curText = null
      }
      for (const seq of surface) {
        const t = stubTextAt(seq)
        if (t !== null && t === curText) cur.push(seq)
        else { flush(); if (t !== null) { cur = [seq]; curText = t } }
      }
      flush()
      if (runs.length === 0) return
      const intervals = runs.map(r => ({ seqs: r.seqs, chars: r.seqs.length * r.text.length, atoms: [] as never[] }))
      const tombstones = runs.map(r => ({ type: 'user' as const, text: r.text }))
      const res = pruneIntervals(this.host, session, intervals, intervals.length, false, tombstones, 'tombstone-merge')
      if (res !== null) {
        this.host.log.info('[argp-factor] 桩游程随剪归并 ' + runs.length + ' 段 / '
          + runs.reduce((n, r) => n + r.seqs.length, 0) + ' 桩 → ' + runs.length + ' 占位')
      }
    } catch (e) {
      this.host.log.warn('[argp-factor] 桩游程回收异常（本轮跳过，不影响主事务）：'
        + (e instanceof Error ? e.message : String(e)))
    }
  }

  /**
   * §B-2a 结构去重驱逐（0-LLM）：宿主**每次压缩后**把再注入三件套
   * （agent-instructions/runtime-context/skill-catalog）重新注入一份——档案实锤
   * 2026-11-25（prose 域 catalog ×4 = 首注 + 3 次压缩）。旧副本与新副本内容同源，
   * 驱逐无需摘要、无需入账（U 无召回标签）。每 kind 保留 surface 最新一枚，旧者
   * 整节点离场（中性检查点墓碑）。时机：重复只在**下一笔事务前**存在（重注入发生
   * 在压缩事务之后），本方法在接管事务的开头回收。
   */
  dedupeReinjected(session: Session): CompactionResult | null {
    const atoms = this.host.atomize(session)
    const eventLog = sessionEvents(session)
    const byKind = new Map<string, Atom[]>()
    for (const a of atoms) {
      if (a.type !== 'U') continue
      const ev = eventLog[a.seq] as { data?: Record<string, unknown> } | undefined
      const src = (ev?.data?.['source'] ?? (ev?.data?.['message'] as { source?: unknown } | undefined)?.source) as
        { form?: string; kind?: string } | undefined
      if (src === undefined) continue
      const hit = (src.kind !== undefined && HOST_REINJECTED_KINDS.includes(src.kind))
        || (src.form !== undefined && HOST_REINJECTED_FORMS.includes(src.form))
      if (!hit) continue
      const key = src.kind ?? src.form ?? '?'
      const list = byKind.get(key) ?? []
      list.push(a)
      byKind.set(key, list)
    }
    const intervals: { seqs: number[]; chars: number; atoms: Atom[] }[] = []
    const tombstones: { type: 'user'; text: string }[] = []
    for (const list of byKind.values()) {
      // atomize 按 surface 序遍历：末位=最新注入，保留；其余为过期重复。
      for (const stale of list.slice(0, -1)) {
        intervals.push({ seqs: [stale.seq], chars: stale.text.length, atoms: [stale] })
        tombstones.push({ type: 'user', text: FACTOR_COMPACTED_MARKER })
      }
    }
    if (intervals.length === 0) return null
    const result = pruneIntervals(this.host, session, intervals, intervals.length, false, tombstones, 'injection-dedupe')
    if (result !== null) {
      this.host.log.info('[argp-factor-dedup] 驱逐过期再注入副本 ' + intervals.length + ' 枚 / '
        + intervals.reduce((n, iv) => n + iv.chars, 0) + ' chars')
    }
    return result
  }

  /**
   * 组剪检查点文本（2.2.2 根修后 C10 夹剪层的唯一合法落点）：把一个整组区间压缩成
   * **单条 user/message 检查点**（user replace 不受轮/步约束，压缩事务可安全落在轮间隙），
   * 文本两态由组内成员决定（C10 夹剪文本态随臂退役 2026-11-30，其教训由原位瘦身的
   * 开轮门控继承——见本类头注与 clip-shape.ts 头注）：
   *  - 交互组 ⇒ 专段带 tool: 即时指针（P7 带 + ZT7/ZT10）；
   *  - 其余 ⇒ 零指针中性标记。
   */
  private groupCheckpointText(
    group: ProtocolGroup,
    tagsBySeq: Map<number, RTagInput>,
  ): string {
    const interactiveTools: string[] = []
    for (const atom of group.atoms) {
      if (atom.type !== 'R') continue
      const tool = tagsBySeq.get(atom.seq)?.tool ?? ''
      if (INTERACTIVE_PREVIEW_TOOLS.has(tool) && !interactiveTools.includes(tool)) interactiveTools.push(tool)
    }
    const base = interactiveTools.length > 0 ? interactiveCheckpointText(interactiveTools) : FACTOR_COMPACTED_MARKER
    // prose-keep（2026-12-07）：组头 A 的纯散文够格 ⇒ 检查点携原文（见 appendProseKeep）。
    const aAtom = group.atoms.find(x => x.seq === group.aSeq)
    return appendProseKeep(base, aAtom?.proseText)
  }

  // stubKey（实体标签选择序 document→command→errorcode→scope→tool）已随 C10 夹剪臂
  // 退役 2026-11-30——唯一调用点是夹剪桩首行；该选择序在词表侧由 factor-ledger.indexKeys
  // 独立维持（scope/tool 非空门槛同源，见 recall-labels.ts 注记）。

  /** 词表段（渲染出口；注入通路见 refreshVocabularyNote）。 */
  vocabulary(session: Session): RenderVocabularyResult {
    this.observe(session)
    return renderVocabulary({
      ledger: this.ledgerOf(session),
      topNPerFacet: this.cfg.vocabTopN(),
      budgetChars: this.cfg.vocabBudgetChars,
      isInteractive: isInteractiveToolKey,
    })
  }

  /**
   * 系统级动态目录快照（2.2.3；systemPrompt.context 的单一数据源）。
   *
   * 与 `refreshVocabularyNote` 的区别：note 是**事务流**里的历史通知，可能因
   * steer/替换/吞并而不可见；快照是**宿主每次装配请求时**读取的模型侧上下文，
   * 只在压缩事务成功收尾时更新。调用方必须把返回对象的 `text` 冻结到会话状态，
   * 不得让 provider 每次请求重新从 live ledger 渲染——否则“目录变化”会脱离
   * “压缩事务”这个唯一的缓存断点时机。
   */
  vocabularySnapshot(session: Session): { text: string; epoch: number } {
    const { text } = this.vocabulary(session)
    return {
      text: text === '' ? '' : VOCAB_NOTE_GUIDE + '\n' + text,
      epoch: this.ledgerOf(session).epoch,
    }
  }

  /**
   * 词表 note 的单一可见副本维护（§1.4 注入位定稿：**不进 system 前缀**——每轮变动
   * = 跨轮前缀缓存全断，`6d252cf` 教训；note 常驻剪枝区带、内容随 epoch 重写）。
   * 2.2.3 起有 `systemPrompt.context` 时由 `ArgpEngine` 停用本路径（context 快照
   * 承担目录）；本方法仅作为无该服务时的降级通道保留。
   *
   * 通路 = pre-step 的 steer/replace（auto-continue 同款 notice 先例）：
   *  - 首注：steer 一条 notice（source.kind='argp'，宿主归 X：进请求、不参剪、UI 按
   *    notice 渲染）；指针以标记回溯为准——steer throw 或未落盘都**不记指针**
   *    （记了 resume 找不回，等于坏指针 ⇒ 下轮自然重试）。
   *  - 更新：**单节点 replace 原地重写**（墓碑归并同形态；replace 副本 model-only，
   *    UI 留首份 notice——词表本就常驻更新，旧副本进 UI 无害）。绝不再 steer 第二条
   *    （X 在 factor 臂永不参剪，多副本 = 不可剪地板累积）。
   *  - resume：进程重启后指针丢失，按 VOCAB_NOTE_MARKER 从日志尾回溯找回最新副本。
   */
  async refreshVocabularyNote(session: Session, steer: (text: string) => unknown): Promise<void> {
    const { text } = this.vocabulary(session)
    if (text === '') return
    const st = this.stateOf(session)
    const ledger = this.ledgerOf(session)
    // 审查 P0-6/P1-9：note 若被散文 span 吞掉/被替换，旧指针指向 shadowed seq；直接
    // replace 会 throw（refreshFactorNoteSafe 吞掉后永久 stale）。先做 surface 成员检查，
    // 失效则清指针，走"steer 新 note"路径（而不是去日志尾找回旧副本）。
    if (st.vocabNoteSeq !== null && !(session.surface.nodes as readonly number[]).includes(st.vocabNoteSeq)) {
      st.vocabNoteSeq = null
      st.vocabEpoch = -1
    }
    if (st.vocabNoteSeq === null) {
      const found = lastVocabNoteSeq(sessionEvents(session) as unknown as EventLike[])
      if (found !== null && (session.surface.nodes as readonly number[]).includes(found)) {
        st.vocabNoteSeq = found
        // resume 找回指针 ≠ note 内容是最新：与当前渲染逐字比对，一致才认账本版本；
        // 否则标脏（-1）让本次刷新重写——盲目认 epoch 会把崩溃前漏刷的剪枝当成已渲染。
        st.vocabEpoch = eventText(session, found) === vocabNoteText(text) ? ledger.epoch : -1
      }
    }
    if (st.vocabNoteSeq === null) {
      await steer(vocabNoteText(text))
      // steer 落盘形态由宿主决定（auto-continue 先例：steer 即 append）——指针以
      // **标记回溯**为准；steer 未落盘（异常宿主）则不记指针，下轮自然重试。
      const seq = lastVocabNoteSeq(sessionEvents(session) as unknown as EventLike[])
      if (seq === null) {
        this.host.log.warn('[argp-factor] 词表 note steer 后未在日志找回（宿主 steer 未落盘？）——本轮跳过，下轮重试')
        return
      }
      st.vocabNoteSeq = seq
      st.vocabEpoch = ledger.epoch
      return
    }
    if (st.vocabEpoch === ledger.epoch) return
    const note = vocabNoteText(text)
    // 裸 replace（无相邻 compaction/prune 配对）合法的前提 = 此刻无 armed claim：
    // token-meter 投影只在 claim 悬着且范围不符时 throw（"no adjacent shadow price"），
    // 无 claim 的单节点 replace 自折叠（U-info 副本同形态生产先例）。
    // 调用点在 pre-step——上一笔剪枝事务以 compaction/end 收口、claim 已 drop。
    await session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: note }],
      source: { kind: 'argp', form: 'notice', summary: 'factor vocabulary (pruned labels; recall_history keys)' },
    }), {
      surfaceOp: { op: 'replace', startSeq: st.vocabNoteSeq as never, endSeq: st.vocabNoteSeq as never },
      sourceEventSeqs: [st.vocabNoteSeq as never],
    })
    // 落盘成功才认版本：append 抛错时 epoch 不变，下个压缩时机自然重试（否则永久 stale）。
    st.vocabEpoch = ledger.epoch
  }
}

/** 日志尾向前找词表 note 的最新副本（replace 链的尾代 seq 最大，首个命中即最新）。 */
function lastVocabNoteSeq(events: readonly EventLike[]): number | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]
    if (e === undefined || e.type !== 'user/message') continue
    // user/message 的 content 挂 data.content（rawEventText 同口径）；双形态兼容读。
    const d = (e.data ?? {}) as { content?: unknown; message?: { content?: unknown } }
    const blocks = Array.isArray(d.content) ? d.content : Array.isArray(d.message?.content) ? d.message.content : null
    const first = blocks === null ? undefined : blocks[0] as { type?: string; text?: string } | undefined
    if (first !== undefined && first.type === 'text' && typeof first.text === 'string' && first.text.startsWith(VOCAB_NOTE_MARKER)) return e.seq
  }
  return null
}
