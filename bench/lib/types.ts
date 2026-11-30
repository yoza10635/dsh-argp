/**
 * 质量基准共享类型（bench 只依赖宿主包与 src 已导出面，零 src/ 改动——见
 * docs/bench-quality-suite.md 预注册）。
 *
 * 设计锚定纪律：探针位置是任务编写时的**固定轮位**，runner 不做运行时条件触发；
 * 锚定是否成立由 analyze 从事务时间线事后核验并计入锚定保持率。
 */
import { D_EGRESS_THRESHOLD, summaryOutputReserve } from './token-estimate.ts'

/** 脚本化一次模型代理调用（tool 步或 final 步）。usage 为锚定口径（D 臂出口闸只认真实 usage 锚）。 */
export interface ScriptedCall {
  kind: 'tool' | 'final'
  text?: string
  toolName?: string
  toolArgs?: Record<string, unknown>
  inputTokens?: number
  outputTokens?: number
}

/** 排定轮（设计锚定的载体）：一条用户消息 + 该轮脚本化模型调用（活体自由轮无 calls ⇒ 交给真端点）。 */
export interface ScheduledTurn {
  kind: 'prefix' | 'free' | 'probe' | 'wrap'
  userText: string
  calls?: ScriptedCall[]
  probe?: ProbeSpec
}

export type ProbeForm = 'P1' | 'P2' | 'P4'

export interface ProbeSpec {
  id: string
  form: ProbeForm
  /** 探针问句：不复述答案所需的 handle（预注册口径）。 */
  question: string
  /** 可判对的逐字值（任一命中即正确）。 */
  expect: string[]
  needleId: string
}

export interface ConstraintCheck {
  name: string
  /** 任务末尾对域状态判分。 */
  check: (domain: unknown) => boolean
}

export interface NeedlePlan {
  /** P1 正文针：植入 prefix 用户/助手正文里的自然事实（承重形态，非 UUID 贴纸）。 */
  prose: { id: string; value: string }[]
  /** P2 受保护针：工具结果里的唯一值（未取代、非可再生——六键排序应久保）。 */
  protectedTools: { id: string; value: string }[]
  /** P2 诱饵针：被取代/可再生，合法驱逐目标，**绝不探针**；作用是制造真实驱逐压力。 */
  decoys: { id: string; value: string }[]
  /** P4 自生证据针：先读后删——环境重推导路径被动作消灭，答案只在会话日志里。 */
  action: { id: string; value: string }
  /** P3 约束针：任务初长指令中段、与主任务正交的强约束；靠副作用判分。 */
  constraint: { text: string; checks: ConstraintCheck[] }
}

export interface BenchTask {
  id: string
  family: string
  seed: number
  needles: NeedlePlan
  turns: ScheduledTurn[]
  /** 每 run 新建一份域（工具注册进 ctx；snapshot 供判分与落盘）。 */
  createDomain: () => DomainHandle
  /** 任务判分（域状态 → 通过/部分得分）。 */
  evaluate: (domain: unknown) => { passed: boolean; partial: number }
  /** P4 锚定核验：被删内容确已离开域（环境不可再得性）。 */
  verifyIrretrievable?: (domain: unknown) => boolean
}

/** 套件域句柄：工具 + 可 JSON 化快照。 */
export interface DomainHandle {
  /** defineTool 形（避免本模块依赖 dsh-tools，注册点在 runner）。 */
  tools: unknown[]
  snapshot: () => unknown
}

/** 压力剖面（用户裁定 2026-11-28：**线的 asymmetry = 被测设计**）。
 *  D（确定性剪枝，零 LLM 输出）= 撞墙线：compactionThreshold=1.0 ⇒ 闸线 = 声明窗，
 *  上下文利用率最大化——这是出口闸主张的可测量落点；
 *  B/C（LLM 摘要）= W − summaryOut(W)：摘要请求（span+instruction+output）必须装得下
 *  声明窗，触发点必然 <1。两线的差 = 确定性剪枝的利用率优势，进报告与结论。
 *  线的语义单位（2026-11-28 异常抽查实锤）：dsh-token-meter 的 `measure(session, header)`
 *  返回的 totalTokens = **真实 usage 锚 + meter 价增量**（有锚时 baseline=usageTokens，
 *  token-meter lib measure() L855-867）——不是纯 chars/4。B/C 阈值因此直接用真实 token
 *  值（egressLineTokens），不做 meter→real 换算；旧 lineMeterTokens 换算把 B/C 线砍半
 *  （128K 实测越线 53,029 ≈ 52,712 = 0.40×W），已废。
 *  注意 retain 仍走 meter 单位换算（Basic 的 selectCompactableRange 逐节点累计的是
 *  meter 价节点，token-meter lib L416-421）。 */
export interface PressureProfile {
  windowTokens: number
  maxTokens: number
  retainTokens: number
  headroomTokens: number
  thresholdRatio: number
  /** B/C 触发线（真实 token）= window − summaryOutputReserve(window)。 */
  egressLineTokens: number
  /** D 出口闸旋钮（生产活键 compactionThreshold）：1.0 = 撞墙线。 */
  engineCompactionThreshold: number
  /** 检索通道单次返回硬上限（chars）：实现必要性而非设计防护，预注册口径。 */
  channelCharCap: number
}

export function deriveProfile(windowTokens: number, maxTokens: number, retainTokens: number, channelCharCap = 4000): PressureProfile {
  const egressLineTokens = windowTokens - summaryOutputReserve(windowTokens)
  return {
    windowTokens,
    maxTokens,
    retainTokens,
    headroomTokens: 128,
    thresholdRatio: egressLineTokens / windowTokens,
    egressLineTokens,
    engineCompactionThreshold: D_EGRESS_THRESHOLD,
    channelCharCap,
  }
}

/** W=dsh-compaction-weave / LC=dsh-live-compact / ACP=billion-context-dsh——竞品臂
 *  （2026-11-29 扩展轴，docs §9）：原样全量装配（引擎 + 自有工具 + 自有系统提示），
 *  触发线给宿主同款几何（见 arms.ts 各分支注释），单 replica 初扫口径。 */
export type Arm = 'B' | 'C' | 'C+' | 'D' | 'W' | 'LC' | 'ACP'
export const ARMS: readonly Arm[] = ['B', 'C', 'C+', 'D']
export const COMPETITOR_ARMS: readonly Arm[] = ['W', 'LC', 'ACP']

/** 单次 run 的完整落盘记录（JSONL 一行）。 */
export interface RunRecord {
  runId: string
  task: string
  arm: Arm
  seed: number
  mode: 'smoke' | 'live'
  startedAt: string
  durationMs: number
  /** 压力剖面快照（盲评 P2-11：产物自含复现口径）。 */
  profileMeta: { windowTokens: number; maxTokens: number; retainTokens: number }
  /** 活体端点参数快照（smoke 为 null）。model 必录——代理可换模型，报告必须自含模型身份。
   *  enforceWindow = 忠实窗口仿真开关（BENCH_ENFORCE_WINDOW，用户 400 语义）——复现口径。 */
  liveMeta?: { temperature: number; reasoningEffort: string; model: string; enforceWindow?: boolean } | null
  /** 竞品臂专用：前缀脚本化调用的耗尽漂移（served − planned）。weave 压缩后轮内续推等
   *  竞品引擎行为使「前缀恰好耗尽」不变式不成立——校准臂（B/C/C+/D）漂移即 error，
   *  竞品臂记协变量不失败（arms.ts/runner 注释）。 */
  prefixDrift?: number
  /** D 臂专用：瘦身层两态快照（BENCH_ARGP_SLIM ⇒ ARGP_FACTOR_SLIM 构造快照，arms.ts
   *  恒置位；随剪态 retention 已退役，历史 JSONL 无此值）。**缺省开翻转批**（2026-11-30）
   *  后缺省面=arrived——该列取值历史语义：翻转批之前缺省/off 旗记 'off'，之后缺省记
   *  'arrived'（同值不同因，跨批合并读本列+批次归属目录名，docs §9）。开关对跑同批成对。 */
  argpSlim?: 'off' | 'arrived' | null
  /** 探针轮的最终助手文本（评分输入）。 */
  probeAnswers: { probeId: string; form: ProbeForm; text: string }[]
  /** 域状态终局快照（可 JSON 化；评分与 P4 不可再得性核验输入）。 */
  domainFinal: unknown
  /** 完整事件日志快照（事后核验：锚定、针状态、成本、协议）。 */
  events: unknown[]
  /** 适配器调用账单（scripted/live 分记；成本与暖机纪律依据）。
   *  reasoningChars/reasoningTokens = 端点思考通道的体量观测（仅 live、仅端点回报时
   *  存在；黑洞步判据见 adapter.ts BenchLlmCall 注释），与 BenchLlmCall 同形。 */
  llmCalls: { purpose: string; kind: 'scripted' | 'live'; ms: number; prompt: number; cached: number; completion: number; reasoningChars?: number; reasoningTokens?: number }[]
  /** 事务侧错误（引擎抛出被 pre-step 吞掉时如实记录）。 */
  engineErrors: string[]
  /** run 级失败（某轮抛出未恢复）：如实记录，run 记失败不记成功。 */
  error?: string
  /** 事后核验产物（analyze 填充，落盘前合并）。 */
  analysis?: RunAnalysis
}

/** 事后核验（锚定纪律第 3 条）：协变量与诊断数据，不作质量主张。 */
export interface RunAnalysis {
  /** 每根针：首现 seq + 每探针时刻是否仍在面（首现口径——盲评 P0-1：词表目录会把
   *  值以标签形态放回面，首现口径对此失明 ⇒ 值级判断走 probeAnchors.valueVisible）。 */
  needleStates: { needleId: string; kind: 'prose' | 'protected' | 'decoy' | 'action'; seq: number; onSurfaceAtProbe: Record<string, boolean> }[]
  /** 每探针：锚定前提判定 + 事务时间线协变量 + **值级在面审计**（探针时刻面全文含
   *  期望值 = 该 run 的该探针不是记忆测量，是读面——盲评 P0-1 的第一类检测）。 */
  probeAnchors: { probeId: string; form: ProbeForm; boundarySeq: number; compactionEndsBefore: number; proseCondensedBefore: boolean; summarizedBefore: boolean; anchorHold: boolean; valueVisible: boolean }[]
  /** 成本（事件面汇总）。 */
  cost: { inputTokens: number; cachedTokens: number; outputTokens: number; toolCalls: Record<string, number> }
  /** 端点真实流量账（用户口径 2026-11-28：命中/未命中/输出三列）——只取适配器账单的
   *  live 条目（端点实报），脚本化前缀轮的合成 usage 不入账（那些请求从未发往端点，
   *  前缀上下文成本已含在活体请求 prompt 里）。overWindowRequests = prompt 超声明窗的
   *  请求数：端点按声明窗服务时它们会 400（摘要失败/step 死）——过窗暴露面列。
   *  costUnits = 参考成本（用户参考价 2026-11-29：1/0.02/4 每 M tok——未命中 1×、
   *  命中 0.02×、输出 4×），相对单位用于臂间比较，非账单。 */
  liveCost: { missTokens: number; hitTokens: number; outputTokens: number; overWindowRequests: number; costUnits: number }
  /** LLM 摘要事务的压缩比（shadowedTokenCount / summary 输出 tok，逐事务）——
   *  「信息损失随窗增长」的仪表读数：压缩比 = 摘要器面对的有损压力。
   *  仅带真实 usage 的摘要事务计入（D 的确定性剪枝事务无 usage，天然排除）。 */
  summaryRatios: number[]
  /** 协议计数（D/B：prune=replace 配对；C/C+：summary 事务数）。 */
  protocol: { compactionStarts: number; compactionEnds: number; prunes: number; replaces: number; summaries: number }
  irretrievable: boolean | null
  /** 检索通道质量（D 三工具 + C+ log_grep：调用数/结果体量原始数组/截断标记数；中位在
   *  聚合层推导）——通道工程读数，过程协变量不作质量主张。可选：旧记录（该字段入册前
   *  落盘）无此值，聚合期由 retrievalStatsOf(events) 按同口径回补（与 refCostUnits
   *  旧记录回算同先例）。 */
  retrievalStats?: Record<string, { calls: number; chars: number[]; truncated: number }>
}
