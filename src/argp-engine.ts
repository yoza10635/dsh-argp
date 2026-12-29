/**
 * ARGP 压缩引擎（2.0 factor-only）。
 *
 * 宿主面 = `CompactionEngine`：pre-step 三通道（压力逃生口 / §9.37 出口闸 / §9.36
 * 浓缩闸二）、溢出 400 恢复、手动 `/compact`、`/argp` 只读状态。
 * 事务内核 = factor 引擎（R 贴标剪枝，0-LLM）+ 散文浓缩（唯一 LLM 摘要通路）。
 *
 * 读侧兼容：老墓碑文法、`prune-tx` 的 tool/result
 * 克隆配对契约（老会话档案可回放）。
 *
 * 循环 import 规约：引擎是唯一组合根，向下单向依赖各功能模块；各模块经窄接口
 * （LifecycleHost / BudgetHost / RecallHost / PruneTxHost / FactorEngineHost …）回指，
 * 编译期断言、运行时同一实例。B2-1 起 hooks 挂载面在 engine-mount.ts：组合根经窄 host
 * （EngineHooksHost）单向注入，该文件零回指。
 */
import { readFileSync } from 'node:fs'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type {
  CompactionAgentContext,
  CompactionResult,
  CompactionTrigger,
  ManualCompactAgentContext,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as dshStore from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandId } from '@deepseek-ai/dsh-commands'
import { detectOpenTurn, sessionEvents, turnOf } from './log-access.js'
export type { NodeState } from './log-access.js'
// eventText 转发自 log-access，维持既有公共 API 与测试 import。
export { eventText } from './log-access.js'
// 通用类型在叶子 argp-types：Atom 本地使用；ArgpUserSettings 仅下行转发维持公共 API。
import type { Atom } from './argp-types.js'
export type { Atom, AtomType, ArgpUserSettings } from './argp-types.js'
import { DEFAULT_CHARS_PER_TOKEN, DEFAULT_FOCAL_TURNS, DEFAULT_RETAIN_RATIO, DEFAULT_VOCAB_TOP_N, DEFAULT_WINDOW_RATIO, DEFAULT_WINDOW_TOKENS } from './constants.js'
import { createSessionRuntimeState, type PrunedNodeInfo, type SessionRuntimeState } from './session-state.js'
export type { PrunedNodeInfo } from './session-state.js'
import { pushBounded } from './telemetry.js'
// A2 世界指纹：env 派生档聚合（/argp 一行打印；不改名、不新增 env）。
import { describeWorld, type WorldFingerprint } from './env-world.js'
// env 逃生口叶子 resolver（裸读收口：消费点与 describeWorld 同源）。
import { resolvePresetGuardEnabled } from './env-flags.js'
// 每请求缓存审计：压缩是否打断前缀缓存的直接读数（纯观测，不参与决策）。
import { buildRequestCacheSample, classifyCacheSample, isLowCacheHit } from './cache-audit.js'
// 事件触发隐思考批（2026-12-07）：marker 事件 + 纯消息投影（头注含写通道裁定）；
// 注册/消费/400 自愈在本类，计划面在 factor/engine.planThinkingHide。
import { THINKING_HIDE_EVENT, thinkingHideDebugLine, thinkingHideProjection } from './thinking-hide.js'
// 原子化模块：atomize 本地使用；classifyUserMessage/looksAskText 仅下行转发。
import { atomize, type GraphBuildHost } from './atomize.js'
export { looksAskText, classifyUserMessage } from './atomize.js'
// 预算/度量模块：scaleBudgets/resolveScaledBudgets/measureTokens/acquireTokenMeter。
import { resolveScaledBudgets, measureTokens, liveBlendCharsPerToken, type BudgetHost, type TokenMeter } from './budget.js'
import { countCjkChars, estTokensFromStats } from './cjk.js'
export { scaleBudgets } from './budget.js'
import { arrivedGuideText, deliverabilityLine, FactorEngine, resolveEgress, resolvePressureTriggerEnabled, resolveSlimMode, type EgressLineMode, type FactorEngineHost, type SlimMode } from './factor/engine.ts'
import { isSlimArrivedArmed } from './factor/slim-arrived-arm.ts'
import { registerRecallLabels, type RecallLabelsHost } from './factor/recall-labels.ts'
import { registerSearchHistory } from './factor/search-history.ts'
import { ProseCondenser } from './factor/prose-condenser.ts'
// 召回模块（2.0 只留共享语义）：shadowed 增量账本 + 召回字符预算。本地使用。
import { shadowedSeqsOf, budgetRecallText, type RecallHost } from './recall.js'
import type { SeqSet } from './seq-bitset.js'
// 剪枝事务模块：prune-tx 事务骨架（factor 参数化复用）+ 台账记录类型。
import type { GraphPruneRecord, PruneTxHost } from './prune-tx.js'
export type { GraphPruneRecord } from './prune-tx.js'
// /argp 只读状态命令：经嵌套 ctx.inject(['commands']) 注册，宿主无命令服务时静默不注册。
import { registerArgpCommand, type ArgpStatusHost, type EgressThresholdSummary } from './argp-command.js'
import type { CompactionThresholdByModel } from './argp-types.js'
import {
  formatModelKey, formatThresholdRule, parseModelKey, resolveModelThreshold, sanitizeThresholdByModel,
  type ModelRef, type ModelThresholdResolution,
} from './model-threshold.js'
import {
  parseCoveredPresetIds, isUncoveredPreset, isForeignCompactionId,
  foreignCompactionWarning, uncoveredPresetAdvisory,
} from './preset-guard.js'
// 会话生命周期 + 构造期装配：normalizeConfig/registerSettings/bindSession/rebuildLedgerFromLog。
// 设置页常量（ARG_SETTINGS_KEY/ArgpUserSettingsSchema）在 session-lifecycle，下行 export 转发维持公共 API。
import { normalizeConfig, registerSettings, bindSession, rebuildLedgerFromLog, rebindAfter, type LifecycleHost } from './session-lifecycle.js'
export { ARG_SETTINGS_KEY, ArgpUserSettingsSchema } from './session-lifecycle.js'
// B2-1 hooks 挂载面（五监听器搬家，2026-12-09）：窄 host 单向注入，engine-mount 零回指。
import { installEngineHooks, type EngineHooksHost } from './engine-mount.js'
import type { PreStepTriggerHost } from './engine-trigger.js'
// B2-3 计划接线面（compactIfNeeded 族搬家，2026-12-09）：窄 host 单向注入，engine-plan 零回指。
import { compactIfNeededPlan, compactByDispatchPlan, type CompactPlanHost } from './engine-plan.js'
import type { DispatchDecision } from './factor/dispatch.ts'
// 图剪路径 resolver 装配（image-prune c4，FactorEngineHost 契约位）。
import { imagePathResolver, type ImagePathResolver } from './factor/image-projection.ts'

/**
 * 引擎构造配置（2.0 factor-only 面）。
 *
 * **2.0.0 起零旋钮**：原六枚设置项（windowRatio/retainRatio/charsPerToken/focalTurns/
 * vocabTopN/recallLimit）已退役，缺省值固化在 constants.ts（0.8/0.2/3.5/1/10/5）；
 * 老 profile 里的同名键由 normalizeConfig 宽容读 + 告警忽略。构造面保留显式
 * windowTokens/retainTokens（bench/高级部署按 token 直给，不依赖比例旋钮）。
 *
 * 1.x graph 臂的旋钮（maxPasses/recencyGuard/turnGuard/minSpanChars/sortMode/闭包/引用协议/推断边/peratom…）同样已退位——cordis 非 strict 合并仍会把它们透传进来，
 * normalizeConfig 宽容读 + 告警忽略（老 profile 不炸，但不静默改变预期）。
 */
export interface ArgpConfig {
  /** 触发线（token）。不传时默认 = 适配器声明的 contextWindow × 0.8。 */
  windowTokens?: number
  /** 保留目标（token）。不传时默认 = 触发线 × 0.2（压缩率 1/5）。 */
  retainTokens?: number
  /** 触发保留余量（token）；默认 0。windowTokens 会先减去该值作为触发线。 */
  reserveTokens?: number
  /** 诊断/遥测数组容量上限（保留最近 N 条，默认 256；P4.5 有界化）。 */
  telemetryCap?: number
  /**
   * 散文扫描带上限（search_history；FactorEngine 同名裸项透传）。**严禁进 static
   * Config**（ZK1 单键名册）：仅构造面直给（测试/bench），缺省=窗相对现算。
   */
  proseScanCapChars?: number
  /** 可选显式 token 测量函数；不传则退化为字符估算。 */
  measureTokens?: (session: Session) => { contextTokens: number; surfaceTokens: number }
  /** 上下文溢出恢复的最大重试次数（context-overflow trigger），缺省 1（对齐官方 compaction-basic）。 */
  maxOverflowRetries?: number
  /**
   * 在这些 agent preset 下**不生效**（不剪枝/不压缩，会话历史保持原生态）的 preset id 列表。
   * 默认 `['minimal']`。判定按**会话实际运行的 preset**（session projection `agentPreset`）；
   * 无 preset 信息的会话（如 headless/CLI profile 无 preset registry）不受影响。
   * 设为 `[]` 关闭该行为（所有 preset 下都生效）。
   */
  skipPresets?: string[]
  /**
   * preset 冲突自检（缺省开，`ARGP_PRESET_GUARD=off|0` 同关），双级（面向自定义/
   * 第三方插件/宿主新增 preset）：① preset id 不在包内 override 覆盖集 ⇒ 只每会话
   * 一次 advisory（stock 压缩行核对指引，**不让位**——无原生压缩组件的自定义 preset
   * 上 ARGP 是唯一引擎，让位即误伤）；② 会话日志观察到非 ARGP 压缩事务（compactionId
   * 不带 `argp-` 前缀，双引擎并写实证）⇒ 破坏性通道整会话让位 + 手动处理指引告警；
   * 召回三件套与 /argp 只读面始终保留。false = 恢复旧行为（外来事务仅日志可见、
   * 双引擎可能并写，仅供特殊部署强留 ARGP）。详见 preset-guard.ts。
   */
  presetGuard?: boolean
  /** 2.0 判别式仅剩 'factor'：旧的 'graph' 值宽容读但在构造期告警并按 factor 运行。 */
  engine?: 'factor'
  /**
   * 压缩阈值（全局默认，volatile）：出口闸触发线 = 有效窗 × 本比例。
   * 0/缺省 = 走默认出口线（可兑现线/占用率线）。宿主 settings 源驱动时到达
   * Volatile thunk，经 getter `.get()` 读实时值（设置页改动免重挂生效）；profile
   * 直给裸数字也认（getter 两态兼容）。
   */
  compactionThreshold?: Volatile<number> | number
  /**
   * 按模型分类覆盖的压缩阈值映射（Issue #10，volatile）：支持 `provider/model`
   * 精确匹配与通配符（如 `provider/*`、`model-family-*`）。命中时优先于全局
   * `compactionThreshold`；项值为 0 表示该模型显式走默认出口线、不回退全局值。
   */
  compactionThresholdByModel?: Volatile<CompactionThresholdByModel> | CompactionThresholdByModel
}


/** 默认在这些 preset 下不生效（极简 preset 保留原生态）。 */
const DEFAULT_SKIP_PRESETS: readonly string[] = ['minimal']

/**
 * 隐思考 marker 的 ignorable 写入通道（issue #5）。宿主 `session.append()` 的 opts 只
 * 透传 sourceEventSeqs/surfaceOp，写不进 `ignorable`；未知类型不带 ignorable ⇒ 宿主格式
 * 校验整件拒收（触发过隐思考的会话永久拒载，见 CHANGELOG）。唯一公开通道是
 * `appendPluginRecord`（硬写 ignorable、强制 `plugin:` 前缀）。宿主 0.3.0 起该通道住在
 * `@deepseek-ai/dsh-session-store`（Session 具体类同包；0.2 线在 dsh-session，已随
 * peer 地板 `^0.3.0-rc.1` 出局），故探测命名空间 = store 包。运行时探测而非具名 import
 * 的纪律不变：通道缺席 ⇒ 返回 undefined，emitThinkingHide 据此拒写（宁可不隐、绝不写
 * 毒）；store 包本身由 peers/宿主 0.4 线保证在世（具名缺导出即整模块崩载，61f93a5 教训）。
 */
type PluginRecordWriter = (session: Session, type: string, data: { targets: unknown[] }) => number
const appendPluginRecordSafe: PluginRecordWriter | undefined =
  (dshStore as unknown as { appendPluginRecord?: PluginRecordWriter }).appendPluginRecord

/**
 * factor 压缩的模型侧引导：2.2.3 起动态目录由宿主 `systemPrompt.context` 承担
 * （事务成功收尾时冻结快照，`step()` 的 refreshContext 在本次请求即可见）；
 * 无 systemPrompt 服务时退回旧的词表 note（见 factor/engine.ts）。
 */

/**
 * 宿主原生 `toolResultPruner` 的窄接口（`@deepseek-ai/dsh-compaction-tool-result-pruner`）。
 * 只依赖 `pruneSession`；服务缺失（未挂载/被 preset 禁用）时整层 no-op。
 */
interface NativeToolResultPruner {
  pruneSession?: (session: Session) => { pruned?: readonly unknown[]; charsRemoved?: number }
}

/**
 * 宿主 `systemPrompt.context` 的窄接口（不 import dsh-system-prompt 类型，避免把
 * 可选服务变成加载期硬依赖）。`text` 会在每次请求装配/refreshContext 时求值；
 * 本引擎只返回**事务收尾时冻结的会话快照**，绝不在这里读 live ledger。
 */
interface SystemPromptContextLike {
  context(config: {
    name: string
    order: number
    required?: boolean
    text: (context: { agent?: { session?: Session } }) => string
  }): () => void
}

// §A parseObservedContextCap 已随 hooks 挂载面迁至 engine-mount.ts（B2-1）；
// 下行 re-export 维持公共 API 与测试 import（observed-cap.test.ts 零改动）。
export { parseObservedContextCap } from './engine-mount.js'

// implements 清单 = 窄宿主契约的编译期对账（2026-12-11 契约锁批）：本类是全部
// `this as unknown as XxxHost` 双段 cast 的唯一供给方，implements 让「契约面成员被
// 改名/私有化/删掉」在类声明处直接编译红，而不是拖到运行时 TypeError。契约成员在本
// 类上不得为 private（走私=声明红）；这些成员的公共性只服务契约对账，不是对外 API。
// 新增 XxxHost 契约时把接口名加进本清单。
export class Engine extends CompactionEngine
  implements LifecycleHost, BudgetHost, ArgpStatusHost, EngineHooksHost, PreStepTriggerHost,
    CompactPlanHost, PruneTxHost, FactorEngineHost, RecallHost, GraphBuildHost, RecallLabelsHost {
  /**
   * UI 设置页旋钮（dsh 0.1.7+）。Settings 通过扫描插件的 `static Config` 生成
   * 表单；活键 = `compactionThreshold`（全局默认压缩阈值）+
   * `compactionThresholdByModel`（Issue #10 按模型分类覆盖映射）。volatile =
   * 设置页改动免重挂即生效。其余六枚旧旋钮保持退役（constants 固化 + 老键宽容告警）。
   */
  static Config = z.object({
    compactionThreshold: z.number().min(0).max(1).default(0).volatile(),
    compactionThresholdByModel: z.dict(z.number().min(0).max(1)).default({}).volatile(),
  })

  static inject = ['tools']

  /** 2.0 因子引擎（构造期恒装配、会话内不变）。 */
  readonly factor!: FactorEngine

  /** P6-④ 散文浓缩链（factor 唯一 LLM 摘要通路，只在压缩事务内被调；见 prose-condenser.ts）。 */
  readonly prose!: ProseCondenser
  /**
   * 每会话的词表快照（systemPrompt.context 的模型可见目录）。
   *
   * 只在压缩事务成功收尾时刷新；两次事务之间即使 provider 被重复调用也返回同一
   * 字节串。用 WeakMap 而非引擎字段，避免多会话目录串台。
   */
  private readonly vocabSnapshots = new WeakMap<Session, { text: string; epoch: number }>()
  /** issue #5 降级单次警示旗标（缺 ignorable 写入通道时只 warn 一次，不逐事务刷日志）。 */
  private hideWriterMissingWarned = false
  /** 是否已成功注册 systemPrompt.context（注册后 note 只作为无该服务时的回退）。 */
  private vocabContextRegistered = false
  /** P6-④ 触发收敛逃生口（构造期快照，ARGP_FACTOR_SLIM 同款 boot 纪律）：env 置 1 恢复旧估算驱动压力剪。 */
  readonly pressureTriggerEnabled: boolean = false
  /** 瘦身两态（boot 快照，env ARGP_FACTOR_SLIM 唯一通道；随剪态已退役；**缺省开**
   *  =arrived，`off|0` 关侧逃生口，见 resolveSlimMode）。FAC-50：本字段=env 总闸
   *  （对照臂基座不动）；arrived 通道另受行闸 isSlimArrivedArmed()（env>行>缺省，
   *  行关=方案B 落地退场，本字段失值不影响 wall/组剪）。声明初值 'off' 仅是构造期
   *  快照前的保守占位（本字段在 ctor 内即被 resolveSlimMode 实值覆盖）。arrived 态
   *  需要本字段参与两处决策：pre-step 钩子门控 + 指南诞生时机（context provider
   *  开局即在位，与压缩事件解耦）；FactorEngine 的 cfg 用同一 resolver（两次读、同源确定值）。 */
  readonly slimMode: SlimMode = 'off'
  /** 原始构造 config（压缩阈值 volatile 读实时值的取数面）。 */
  private readonly rawConfig: ArgpConfig

  readonly windowTokens!: number
  readonly retainTokens!: number
  /** true = config 显式给 windowTokens；false = 运行时按 contextWindow × windowRatio 解析。 */
  readonly explicitWindowTokens!: boolean
  /** true = config 显式给 retainTokens；false = 运行时按 windowTokens × retainRatio 解析。 */
  readonly explicitRetainTokens!: boolean
  readonly reserveTokens!: number
  readonly tokenMeterFn?: (session: Session) => { contextTokens: number; surfaceTokens: number }
  /** 在这些 preset 下不生效的 preset id 列表（构造期定，默认 ['minimal']）。 */
  readonly skipPresets: string[]
  /** 已就"跳过"记过日志的会话（每会话只记一次，避免 pre-step 每步刷屏）。 */
  private readonly skipLogged = new WeakSet<Session>()
  /** preset 冲突自检开关（构造期定：config.presetGuard=false 或 ARGP_PRESET_GUARD=off|0 关）。 */
  private readonly presetGuardEnabled: boolean
  /** 包内 cordis.patch.yml override 覆盖的 preset id 集；null = 不可读/为空 ⇒ 自检不可用（fail-open）。 */
  private readonly coveredPresets: ReadonlySet<string> | null
  /** 外来压缩事务闩（双引擎并写实证，preset-guard v2 级②）：闩上即整会话破坏性通道让位。 */
  private readonly foreignCompactionSeen = new WeakSet<Session>()
  /** 已就"外来压缩事务"带指引告警过的会话（每会话一次；闩本身幂等）。 */
  private readonly foreignWarned = new WeakSet<Session>()
  /** 已做过冷启动外来事务日志扫描的会话（每会话一次，O(log) 不重扫）。 */
  private readonly foreignScanDone = new WeakSet<Session>()
  /** 已就"未覆盖 preset advisory"记过日志的会话（每会话一次）。 */
  private readonly presetAdvisoryLogged = new WeakSet<Session>()
  /** 已就"toolResultPruner 缺失"记过日志的会话（每会话一次，防压缩事务刷屏）。 */
  private readonly nativePrunerMissingLogged = new WeakSet<Session>()
  /**
   * 2.0.0 起零旋钮：以下读取点返回 constants.ts 的固化缺省（原设置页六枚旋钮已退役）。
   * 显式 windowTokens/retainTokens 仍走构造配置；比例与估算口径不再可调。
   */
  get windowRatio(): number { return DEFAULT_WINDOW_RATIO }
  get retainRatio(): number { return DEFAULT_RETAIN_RATIO }
  get charsPerToken(): number { return DEFAULT_CHARS_PER_TOKEN }
  readonly maxOverflowRetries!: number
  /** dsh token-meter 服务；真会话中可用时优先用于 token 测量和 contextWindow 探测。 */
  readonly tokenMeter!: TokenMeter | undefined

  /** 遥测数组容量上限（P4.5：records/recallCalls/auditWarnings 有界）。 */
  readonly telemetryCap!: number
  // ---------------------------------------------------------------------
  // 会话运行时状态（1-1 起按会话分桶）：以下成员住在 SessionRuntimeState
  //（WeakMap<Session> 分桶，见 sessionStates/stateOf）。引擎上的 getter/setter 是
  // **焦点兼容层**——同步方法沿用 this.x 写法零改动。
  // ---------------------------------------------------------------------
  get records(): GraphPruneRecord[] { return this.rt.records }
  get recallCalls(): { seq: number; hit: boolean; state?: import('./log-access.js').NodeState }[] { return this.rt.recallCalls }
  /** 已剪节点目录（seq -> 元数据），供 /argp 与账目重建。 */
  get prunedNodeIndex(): Map<number, PrunedNodeInfo> { return this.rt.prunedNodeIndex }
  /**
   * A2：当前世界指纹（env 派生档 + 生效时机 + 显式 env 回显）。`/argp` 直接打印；
   * 出口闸线取本引擎当前「压缩阈值」（设置页活读），故与真实发射判据同源。
   */
  worldFingerprint(): WorldFingerprint {
    return describeWorld(process.env, this.compactionThreshold)
  }
  get recallCallsThisTurn(): number { return this.rt.recallCallsThisTurn }
  get recallCharsUsed(): number { return this.rt.recallCharsUsed }
  /** context-overflow 恢复：每个 agent 的重试计数（assistant/message 成功或 idle 时重置）。 */
  readonly overflowRetries = new WeakMap<Agent, number>()
  /** session → agent 映射，供成功后重置重试计数（agent loop 上下文经 session/event 取不到 agent）。 */
  readonly overflowAgents = new WeakMap<Session, Agent>()
  /** 最近一次请求的真实 prompt token（usage.inputTokens + cacheReadTokens + cacheWriteTokens，
   *  provider 回报，与 UI ContextMeter 分子同口径）。
   *  pressure check 用它锚定 + 增量估算，替代 tokenMeter 的 chars/4 启发式（低估 30%+，
   *  导致迟触发/窗口保护失效，2026-08-23）。 */
  get lastRealPromptTokens(): number { return this.rt.lastRealPromptTokens }
  set lastRealPromptTokens(v: number) { this.rt.lastRealPromptTokens = v }
  /** 声明窗口缓存（session → 适配器声明的 contextWindow，来自 request/context 事件）。
   *  真环境联调实证：物理窗口探测（llama.cpp n_ctx=262144）与声明窗口（32000）
   *  在 pre-step 时刻可能错位，声明值缺失时宁可跳过检查也不用物理口径。 */
  readonly declaredContextWindows = new WeakMap<Session, number>()
  /** 与 declaredContextWindows 同源的最近 `request/context` 模型键（`provider/model`）。 */
  readonly declaredWindowModels = new WeakMap<Session, string>()
  /** §A observedCap（session → 从数字型 400 报文学到的**真实**上下文上限）。
   *  仅当 provider 在 400 里报了真实 max（如 OpenAI "maximum context length is N tokens"）
   *  才落账；未知 ⇒ 有效窗退回声明（行为不变）。用于 `W_eff = min(声明, observedCap)`，
   *  修「声明窗 > 真实上限 ⇒ 压力/散文闸永不触发」的死锁。 */
  readonly observedContextWindows = new WeakMap<Session, number>()
  /** 学习到 observedCap 时的模型键（会话内切模型时避免串用旧模型上限）。 */
  readonly observedWindowModels = new WeakMap<Session, string>()
  /** 锚点：lastRealPromptTokens 已覆盖的 surface 最大 seq（其后新增内容需增量估算）。 */
  get lastRealAnchorSeq(): number { return this.rt.lastRealAnchorSeq }
  set lastRealAnchorSeq(v: number) { this.rt.lastRealAnchorSeq = v }
  /** 本会话最近解析的有效窗口（桶化随 rt；budget.ts 经 stateOf 直写本桶，见 session-state.ts）。 */
  get resolvedWindowTokens(): number { return this.rt.resolvedWindowTokens }
  set resolvedWindowTokens(v: number) { this.rt.resolvedWindowTokens = v }
  // /compact 出身命令 ID 与溢出回收身分（compactSourceCommandId/compactRecoveryKind）
  // 已入会话运行时态桶（session-state.ts，2026-12-11 瞬态位入桶批）——实例字段在多
  // 会话交错下会互相清掉/错归因，桶化后按 session 隔离。
  /** A7：账本重建后追加的审计警告（供测试断言/诊断；per-session）。 */
  get auditWarnings(): string[] { return this.rt.auditWarnings }
  /** A7：已重建过的 compactionId 集合（per-session 分桶后天然跨会话隔离，幂等 + 告警不重复）。 */
  get rebuiltCompactionIds(): Set<string> { return this.rt.rebuiltCompactionIds }
  /** 本次请求声明的输出预算（`agent/request` 捕获；适配器的钳制发生在其后，故这里拿到的是请求值）。
   *  消费者：可兑现线三源档②（2.8.0 回迁承重）+ 钳制双闸门护栏判据。 */
  readonly requestMaxTokens = new WeakMap<Session, number>()
  /** 宿主 fitOutputCap 实际降额（`agent/request-finish` 的 finish.maxTokens；仅当低于声明值时落账）。
   *  两用途：① 可兑现线欠估校准（lowering ⇒ 我们的投影偏乐观，ε 收紧）；
   *  ② 钳制双闸门护栏改判（被降额仍截断 = 钳制受害者实锤，跳过 5%·W 护栏）。 */
  readonly loweredRequestMaxTokens = new WeakMap<Session, number>()
  /** 可兑现线 ε 校准倍率（初始 1，每次 lowering 收紧一档、上限 4）。 */
  readonly egressMarginBoost = new WeakMap<Session, number>()
  /** 一次性告警去重（预算三源全缺 / 可兑现线 ≤0）。 */
  readonly egressBudgetUnknownWarned = new WeakSet<Session>()
  readonly egressLineZeroWarned = new WeakSet<Session>()
  /** §9.37 可兑现线·输出预算档③：模型注册面的缺省输出预算（按会话+模型探一次，0=已探无）。 */
  private readonly modelDefaultMaxTokensCache = new WeakMap<Session, { modelKey: string; value: number }>()
  /** 会话内切换模型后在首个新 `request/context` 落账前探测的新模型声明窗缓存（每会话+模型一次）。 */
  private readonly switchedModelWindowCache = new WeakMap<Session, { modelKey: string; value: number }>()
  /** TRG-21：上一枚 max-tokens 占用样本（face+out，仅钳制形∪失真形采样；
   *  引擎级 WeakMap 不入会话态桶——同 observedContextWindows 先例，plateau
   *  只在坐实那一句经 §A 通道落 observedCap，跨轮样本本身无需持久语义）。 */
  readonly maxTokensPlateau = new WeakMap<Session, number>()

  session: Session | null = null
  /** 会话运行时状态分桶（1-1）：stateOf 懒建；rt = 当前焦点会话的桶（bindRuntimeState 换装）。 */
  private readonly sessionStates = new WeakMap<Session, SessionRuntimeState>()
  private rt: SessionRuntimeState = createSessionRuntimeState()
  /** 绑定过的会话身份登记（sessionCount 用；WeakSet 不持有引用）。 */
  private readonly seenSessions = new WeakSet<Session>()
  private seenSessionCount = 0
  stateOf(session: Session): SessionRuntimeState {
    let st = this.sessionStates.get(session)
    if (st === undefined) {
      st = createSessionRuntimeState()
      this.sessionStates.set(session, st)
    }
    return st
  }
  /** bindSession 专用：把焦点桶换装为该会话的桶（session-lifecycle 经 LifecycleHost 调用）。 */
  bindRuntimeState(session: Session): void {
    this.rt = this.stateOf(session)
    // 会话可见性登记：召回工具的"焦点回退"只在引擎只见过一个会话时允许；
    // 多会话宿主下 exec.agent 缺席的回退会静默串台，改为显式拒绝。
    if (!this.seenSessions.has(session)) {
      this.seenSessions.add(session)
      this.seenSessionCount += 1
    }
  }
  /** 引擎累计绑定过的不同会话数（WeakSet 计数；>1 时召回工具不得回退焦点会话）。 */
  sessionCount(): number { return this.seenSessionCount }

  /** 图剪路径 resolver 装配（image-prune c4，FactorEngineHost 契约位）：与 c3 召回侧
   *  取文单点同款官方形（attachments.imageHostPath + fs.processPathFromHostPath）——
   *  每次调用现取服务（boot 后迟注册可见）；服务缺席 ⇒ 全 undefined ⇒ 无路径兜底桩，
   *  绝不编路径。 */
  imageAttachmentAccess(): ImagePathResolver {
    return imagePathResolver(
      this.ctx.get('attachments') as { imageHostPath: (ref: Record<string, unknown>) => string | undefined } | undefined,
      hp => (this.ctx.get('fs') as { processPathFromHostPath?: (p: string) => string | undefined } | undefined)
        ?.processPathFromHostPath?.(hp),
    )
  }
  /** 契约面（BudgetHost）：基类 Service.ctx 为 protected；declare 仅收窄可见性，
   *  零运行期发射（2026-12-11 契约锁批），不是对外 API。 */
  public declare readonly ctx: Context

  /** 结构化日志门面（构造期自 ctx 捕获）。 */
  readonly log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }

  constructor(ctx: Context, config: ArgpConfig = {}) {
    super(ctx)
    // 结构化日志门面（2026-08-29 review 轻微项）：替换裸 console 直调，日志进宿主
    // 统一管道（ctx.logger 门面；warn/error/info 三级均被 cordis logger 支持）。
    this.log = ctx.logger
    this.rawConfig = config
    // 在这些 preset 下不生效（构造期定；默认 ['minimal']）。
    this.skipPresets = [...(config.skipPresets ?? DEFAULT_SKIP_PRESETS)]
    // preset 冲突自检（构造期定）：读包内 override 覆盖集；读不到/为空 ⇒ 自检
    // 不可用（coveredPresets=null，fail-open + 一次 warn）——绝不把全部署静默缴械。
    this.presetGuardEnabled = config.presetGuard !== false
      && resolvePresetGuardEnabled(process.env)
    this.coveredPresets = this.presetGuardEnabled ? this.loadCoveredPresetIds() : null
    normalizeConfig(ctx, this as unknown as LifecycleHost, config)
    registerSettings(ctx, this as unknown as LifecycleHost, config)
    // 旋钮已退役（2.0.0 零旋钮）：焦点/词表口径用 constants.ts 固化缺省。
    this.factor = new FactorEngine(this as unknown as FactorEngineHost, {
      focalTurns: () => DEFAULT_FOCAL_TURNS,
      vocabTopN: () => DEFAULT_VOCAB_TOP_N,
      // （T-3 焦点分级臂已随臂退役 2026-11-30：决策回放零分歧，排序恒 flat。）
      // （C10 夹剪层已随臂退役 2026-11-30：原位瘦身缺省开覆盖同一收益面。）
      // （qScore §D 量化臂已随臂退役 2026-11-30：三域 A/B 判负，缺省维持字典序。）
      // 大原子原位瘦身层（clip-hygiene 落地案）：同款 env 裸项；2026-11-30 翻缺省开
      // （D 两面批定谳），off|0 = 关侧逃生口字节不变。
      slimMode: resolveSlimMode(),
      // 散文扫描带 cap 裸项透传（缺省 undefined=窗相对现算；0=关闭散文带）。
      proseScanCapChars: config.proseScanCapChars,
    })
    // P6-④ 散文浓缩链：factor 唯一 LLM 摘要通路，只在压缩事务内被调
    // （compactIfNeeded——overflow 或出口闸驱进的 'pressure' 且闸二 ctx 线补检通过 /
    // compactNow 免闸二；估算驱动零触达）。
    this.prose = new ProseCondenser(ctx, this as unknown as PruneTxHost, {
      focalTurns: () => DEFAULT_FOCAL_TURNS,
    })
    // 隐思考投影注册（2026-12-07 批；issue #5 修复批随名 `plugin:argp/thinking-hide`）：marker 的纯消息投影挂在
    // sessions 服务上（dsh-compaction-image-offload 同族通道）。sessions 缺失（测试
    // 最小组合）或类型已被占 ⇒ warn 降级：marker 是 log-only，无投影则隐思之不生效、
    // 其余功能零影响（fail-open，绝不因装配环境卡死引擎）。
    try {
      ctx.sessions.registerMessageProjection(thinkingHideProjection)
    } catch (e: unknown) {
      this.log.warn('[argp-hide-thinking] 投影注册失败（隐思考不生效，其余功能不受影响）：'
        + (e instanceof Error ? e.message : String(e)))
    }
    // 动态词表目录：走 systemPrompt.context（不是 system section）。
    // 宿主在 pre-step 之后、真正发请求前会 refreshContext；压缩事务在 pre-step 内
    // 收尾刷新快照，因此本次压缩后的请求就能看到新目录，而 system 头部保持不变。
    this.registerVocabularyContext(ctx)
    // 触发收敛逃生口：构造期快照 env（slim 同款 boot 纪律——策略切换须重挂引擎）。
    this.pressureTriggerEnabled = resolvePressureTriggerEnabled()
    this.slimMode = resolveSlimMode()
    // §9.37 出口闸：缺省面随 dispatch 世界——接管=开（死亡带唯一防线），off/shadow=关
    // （旧世界行为不变，见 resolveEgress）。2026-11-25 翻转；2026-11-15 的"缺省关"已作废。
    // 另外两枚覆盖：设置「压缩阈值」(compactionThreshold>0，volatile 实时读) 或 env 显式档。
    // 每次 pre-step 经 resolveEgress 实时解析（设置页改动免重挂生效）。
    // 召回面 = recall_history / list_labels（标签制）+ search_history（内容发现，2.1.0）。
    registerRecallLabels(ctx, this.factor, this as unknown as RecallLabelsHost)
    registerSearchHistory(ctx, this.factor, this as unknown as RecallLabelsHost)
    this.log.info('[argp] engine=factor-only（2.0）：R 贴标剪枝 + 散文浓缩；召回面 = recall_history/list_labels（标签）+ search_history（内容发现）')
    // /argp 状态命令：只读出口，放在工具注册之后（依赖 commands 服务，缺失时
    // inject 回调不执行 ⇒ 不改变其余装配的可观测行为）。
    registerArgpCommand(ctx, this as unknown as ArgpStatusHost)

    // 压缩/恢复引导：动态目录由本构造器上方注册的 systemPrompt.context 承担；
    // 无该服务的宿主退回首次压缩后的词表 note（VOCAB_NOTE_GUIDE）。

    // 五个宿主事件监听器（B2-1 拆缝：hooks 挂载面 → engine-mount.ts，行为逐字节冻结、
    // this→host 机械替换）。挂载顺序=原构造器顺序：session/event → agent/status →
    // agent/request-error → agent/request → agent/pre-step（五步序与互斥）。
    installEngineHooks(ctx, this as unknown as EngineHooksHost)
  }

  /**
   * A7（问题 3 修订）：session 绑定统一入口——setSession / agent/pre-step / compactIfNeeded 首次绑定
   * 都走这里。绑定后若 records 为空且日志含 compaction/start 事件（resume 场景：账目丢失仅日志在），
   * 懒触发 rebuildLedgerFromLog() 自动重建；幂等由 rebuiltCompactionIds 去重保证。
   */
  bindSession(session: Session): void {
    bindSession(this as unknown as LifecycleHost, session)
    // 2026-11-13 R2 实锤：headless 每轮新起 dsh 进程 resume，历史 request/context 不在
    // 活事件流里——只靠 session/event 写 WeakMap 会让 §9.37 出口闸读到 0 直接放行。
    this.restoreDeclaredWindow(session)
    // preset-guard v2 级②的冷观察点：resume 会话日志里的外来压缩事务不在活事件流，
    // 同模式一次性扫描（每会话一次，WeakSet 闩）。
    this.scanForeignCompaction(session)
  }

  setSession(session: Session): void {
    this.bindSession(session)
  }

  /**
   * 真实 token 锚点回填（2026-09-21 修，问题定位见内部根因台账）。
   *
   * 背景：`lastRealPromptTokens` / `lastRealAnchorSeq` 原先**只**由 `ctx.on('session/event')`
   * 的 `assistant/message` 处理器写入。宿主进程重启后 resume 的会话若不再把该事件喂给本
   * 引擎（真环境 2026-09-21 实证：同一会话 turn 1 锚点正常、turn 2 起恒为 0），
   * `measureTokens` 会静默走回退分支 `visibleChars / charsPerToken`——而 `visibleChars`
   * 的投影口径**不含 reasoning**。实测该估算 ≈ 真实 prompt 的 **0.48 倍**：
   *   turn 6 真实 prompt 210,719 tok 时估算仅 ≈102,703 ⇒ 触发线 100,007 一路不越线，
   *   直到真实 prompt 210,719 才触发（迟 2.1×，66 步空转）。
   *
   * 口径与 usage 处理器**完全一致**（in + cacheRead + cacheWrite = provider 回报的 billed
   * prompt），取日志中最后一条带 `usage.inputTokens` 的 `assistant/message`——即本进程
   * 重启前最后一次真实请求的 prompt 规模。日志无带 usage 的应答（全新会话）⇒ 重置为
   * 0 / -1，保持既有回退行为（新会话首轮本就没有可用锚点）。
   *
   * 幂等与成本：反向扫描在最后一条带 usage 的应答处提前返回（通常就是最后一条应答）；
   * 会话身份每步换新（见 bindSession 注释）时重复回填的值恒等于 live 处理器写入的值
   * （日志 append-only，最后一条 usage 恒 ≥ 内存锚点），故重复执行不会回退。
   */
  restoreUsageAnchor(session: Session): void {
    let restored = false
    const st = this.stateOf(session)
    // 内存桶已有锚点（本进程上一次绑定/事务后估算）⇒ 不动：日志里的最后一条 usage
    // 可能早于本进程的压缩事务，盲目回填会把"压缩后 retain 位"重置回压缩前大值，
    // 出口闸随后误判并触发整段重剪（多会话/子代理切换焦点时必现）。冷 resume
    // （新进程，桶为空）才需要从日志回填。
    if (st.lastRealAnchorSeq >= 0 || st.lastRealPromptTokens > 0) return
    try {
      const events = sessionEvents(session)
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]
        if (event?.type !== 'assistant/message') continue
        const usage = (event.data as { usage?: { inputTokens?: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown; outputTokens?: unknown } } | undefined)?.usage
        if (usage === undefined || typeof usage.inputTokens !== 'number') continue
        const read = typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : 0
        const write = typeof usage.cacheWriteTokens === 'number' ? usage.cacheWriteTokens : 0
        st.lastRealPromptTokens = usage.inputTokens + read + write
        // 2.3.3 冷扫描同口径：out 精确读数随锚点一并回填。
        st.lastRealOutTokens = typeof usage.outputTokens === 'number' && usage.outputTokens > 0 ? usage.outputTokens : 0
        st.lastRealAnchorSeq = typeof event.seq === 'number' ? event.seq : -1
        restored = true
        break
      }
    } catch { restored = false }
    if (!restored) {
      // 新会话 / 日志无 usage：清掉可能属于上一个 session 的失效锚点。
      st.lastRealPromptTokens = 0
      st.lastRealOutTokens = 0
      st.lastRealAnchorSeq = -1
      return
    }
    this.log.info('[argp-engine] usage anchor restored from log: real prompt='
      + st.lastRealPromptTokens + ' tok at seq=' + st.lastRealAnchorSeq)
  }

  /**
   * 声明窗锚点回填（2026-11-13，R2 修后世界实锤）：`declaredContextWindows` 原先**只**
   * 由活 `session/event` 的 `request/context` 写入。headless 驱动每轮新起一个 dsh 子进程
   * （`--session-id` resume），历史 `request/context` 不会重放到新进程的 WeakMap ⇒
   * `egressGate` 读到 `declaredWindow=0` 直接 `return false`，§9.37 出口闸在 T02 起就死了，
   * 400→剪→重试→全量重灌链原样复活（cand-shadow-fix T13/T18/T2x 共 4 笔死流实锤）。
   * 与 `restoreUsageAnchor` 同模式：反向扫日志取最后一条声明值；每 session/进程只扫一次
   * （WeakMap 已有值即早退；活事件更新不受影响）。
   */
  private restoreDeclaredWindow(session: Session): void {
    const cached = this.declaredContextWindows.get(session) ?? 0
    if (cached > 0) {
      this.seedBucketFromDeclared(session, cached)
      return
    }
    try {
      const events = sessionEvents(session)
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]
        if (event?.type !== 'request/context') continue
        const data = event.data as { contextWindow?: unknown; provider?: unknown; model?: unknown } | undefined
        const modelKey = formatModelKey(
          typeof data?.provider === 'string' ? data.provider : undefined,
          typeof data?.model === 'string' ? data.model : undefined,
        )
        if (modelKey !== undefined) this.declaredWindowModels.set(session, modelKey)
        const declared = data?.contextWindow
        if (typeof declared === 'number' && declared > 0) {
          this.declaredContextWindows.set(session, declared)
          this.seedBucketFromDeclared(session, declared)
          this.log.info('[argp-engine] declared contextWindow restored from log: ' + declared)
          return
        }
      }
    } catch {
      // 日志不可读：保持未知，宁缺勿错交给 400 兜底网（与 resolveScaledBudgets 同纪律）。
    }
  }

  /**
   * 声明窗→会话桶播种（定点回放实锤 2026-11-26）：出口闸关且本进程无压力事务时
   * `resolveScaledBudgets` 零执行，`stateOf(session).resolvedWindowTokens` 保持初始种子
   * `DEFAULT_WINDOW_TOKENS=16,384` 并伪装成已解析值——派生读数（如散文扫描 cap
   * = window × charsPerToken × 2.7）缩到声明窗的 1/16，262K 窗补召轮的素材页全程
   * 不进检索带（46 轮 campaign 补充召回 0/7 根因，cap 实测 110,861 与 16K 种子
   * 算术逐位吻合）。播种只覆盖"从未被解析触碰"的默认种子；首次真解析（含
   * observedCap）由 resolveScaledBudgets 的桶写入自然覆盖。显式窗配置以显式值为
   * 准，不播种。
   */
  private seedBucketFromDeclared(session: Session, declared: number): void {
    if (this.explicitWindowTokens) return
    const st = this.stateOf(session)
    if (st.resolvedWindowTokens !== DEFAULT_WINDOW_TOKENS) return
    const observed = this.observedContextWindow(session)
    const effective = observed !== undefined && observed > 0 && observed < declared ? observed : declared
    st.resolvedWindowTokens = Math.floor(effective * this.windowRatio)
  }

  /**
   * 增量维护被遮蔽 surface seq 集合（账本语义见 recall.ts；A5 起为位图）。
   */
  shadowedSeqsOf(session: Session): SeqSet {
    return shadowedSeqsOf(this as unknown as RecallHost, session)
  }

  /**
   * 原子化（§4.1）：只投影 surface 节点；U/X/R/A 四类（tool/call 不进 surface，无 T 类）。
   *
   * node 0 保护（2026-09-10，dsh 0.1.5 起）：宿主把 system prompt 表示为 surface node 0 的
   * `system/message`，并在 surface.ts `assertSystemHeadRewrite` 里硬性保护——任何覆盖 node 0 的
   * replace 必须是"恰好覆盖该单节点的 system/message"，否则 throw。
   * 本投影**静默跳过** system/message，因此 node 0 永远不会进入 ARGP 的剪枝区间。
   */
  atomize(session: Session): Atom[] {
    return atomize(this as unknown as GraphBuildHost, session)
  }

  /** 测量当前上下文 token。优先「真实 usage 锚点 + 增量估算」（2026-08-23，
   *  替代 tokenMeter chars/4 低估导致的迟触发/窗口保护失效）；无锚点才回退
   *  dsh tokenMeter / 配置函数 / 字符估算。source 标注估计来源。
   *  `extraTokens`：本步**已 claim 但尚未落盘**的 user 消息估值。轮初它既不在
   *  surface 里、也不在锚点覆盖范围内，漏掉就等于漏算"这一轮的启动量"——而用户恰恰
   *  常在轮初粘贴大段文本。
   */
  measureTokens(session: Session, extraTokens = 0, legacyPlain = false): { contextTokens: number; surfaceTokens: number; source: 'anchored' | 'tokenMeter' | 'config' | 'chars' } {
    return measureTokens(this as unknown as BudgetHost, session, extraTokens, legacyPlain)
  }

  /**
   * 剪后投影（审查 P1-1）：取 max(锚点估算, tokenMeter 总量)。prune-tx 事务后锚点被
   * 重置为 `visibleChars/charsPerToken`（不含 system + tool schemas），单用它会低估算；
   * tokenMeter 在真会话可用时是含 tools/system 的权威值。
   */
  postPruneProjection(session: Session, extraTokens = 0): number {
    const m = this.measureTokens(session, extraTokens)
    let total = m.contextTokens
    if (this.tokenMeter !== undefined) {
      try {
        total = Math.max(total, this.tokenMeter.measure(session).totalTokens + extraTokens)
      } catch { /* tokenMeter 不可用：保持锚点估算 */ }
    }
    return total
  }

  /**
   * 本步已 claiming（尚未落盘进 surface）的 user 消息估值（Issue5 起为 CJK 加权：
   * nonCjk/3.5 + cjk/κ）。与 `measureTokens` 的增量口径同基准，可直接相加；
   * 非 CJK 输入 = chars/3.5 逐字等价。
   */
  incomingTokens(messages: readonly unknown[]): number {
    let chars = 0
    let cjk = 0
    for (const message of messages) {
      const content = (message as { content?: unknown }).content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        const b = block as { text?: unknown; content?: unknown }
        if (typeof b.text === 'string') { chars += b.text.length; cjk += countCjkChars(b.text) }
        if (!Array.isArray(b.content)) continue
        for (const inner of b.content) {
          const t = (inner as { text?: unknown }).text
          if (typeof t === 'string') { chars += t.length; cjk += countCjkChars(t) }
        }
      }
    }
    return chars === 0 ? 0 : Math.ceil(estTokensFromStats(chars, cjk))
  }

  /**
   * recall 预算：单次结果与累计结果都按窗口比例截断（窗口取最近解析的有效预算）。
   * 预算耗尽时显式说明剩余额度与何时恢复；每笔 compaction 事务成功后归零
   * （见 prune-tx 事务尾）。
   */
  budgetRecallText(session: Session, text: string): string {
    return budgetRecallText(this as unknown as RecallHost, session, text)
  }

  /**
   * 预算解析：显式配置用显式值；否则从适配器声明的 contextWindow 按比例推导——
   *  windowTokens = contextWindow × windowRatio（默认 0.8），retainTokens = windowTokens × retainRatio（默认 0.2）。
   *  上下文容量由其他插件（模型适配器声明）决定，本引擎不硬编码。
   *  解析顺序：1) session.requestContext()（request/context 事件，真会话最可靠）；
   *           2) llm.resolveModelInfo(provider, model)；3) 静态默认值。
   */
  async resolveScaledBudgets(
    agent: CompactionAgentContext,
  ): Promise<{ windowTokens: number; retainTokens: number; declaredKnown: boolean }> {
    return resolveScaledBudgets(this as unknown as BudgetHost, agent)
  }

  /**
   * 会话当前运行的 agent preset id（从 session projection 读取）。
   *
   * 返回：
   *  - `undefined`：本 profile 无 agent-preset-registry（无 preset 概念，如 headless/CLI）
   *    → 不跳过（按现状工作）。
   *  - `null`：registry 在，但会话头未记录 preset（非 preset 流程创建）→ 不跳过。
   *  - 字符串：会话实际运行的 preset id（可被 `agent-preset/selected` 事件切换）。
   *
   * `sessionProjections` 是 dsh-base 的核心服务（恒在），但 `agentPreset` 这个
   * projection key 由 web-app 的 agent-preset-registry 注册——dsh-argp 不依赖该包，
   * 故经结构类型窄接口读取（避免新增 peer/dep），服务缺失时安全降级为 undefined。
   *
   * 2.5.0 刀⑥读面迁移：registry.stateOf(session, key) 已 @deprecated（0.3.0-rc.1 宿主
   * 对每 key 首次读打一条 ctx.logger.warn 弃用告警）——改走 getProjections(session, keys)
   * 窄选读。三态语义逐字冻结；新增的面：该 unit 在本会话停摆（meta.error=true，transition
   * throw 后只剩前缀态）显式 fail-open 归 undefined（=「无 preset 信息」不跳过，与服务
   * 缺失同臂）。真实现行为锁见 test/active-preset-read.test.ts。
   */
  activePresetOf(session: Session): string | null | undefined {
    // 经 ctx.get() 读取（reflect 层"无需 inject"的读法）：直接属性访问 ctx.sessionProjections
    // 会抛 "cannot get property … without inject"（本插件 static inject 只声明 tools）。
    // sessionProjections 是 dsh-base 的核心服务（恒在）；服务/读面缺失时返回 undefined，安全降级。
    // agentPreset 不在宿主 SessionProjectionMap（web-app 侧 key），窄结构类型承接，keys 面运行时按字面用。
    const projections = (this.ctx as unknown as {
      get?: (name: string) => {
        getProjections?: (subject: Session, keys?: readonly string[]) => {
          values: Record<string, unknown>
          meta: Record<string, { error?: boolean } | undefined>
        }
      } | undefined
    }).get?.('sessionProjections')
    if (projections?.getProjections === undefined) return undefined
    try {
      const snapshot = projections.getProjections(session, ['agentPreset'])
      if (snapshot.meta['agentPreset']?.error === true) return undefined // 停摆 unit：前缀态不作数（fail-open）
      return snapshot.values['agentPreset'] as string | null | undefined
    } catch {
      return undefined
    }
  }

  /**
   * 会话是否运行在 skipPresets 列出的 preset 下（= ARGP 不生效，保留原生态）。
   * 无 preset 信息（undefined/null）时不跳过。命中时记一次日志（每会话一次）。
   */
  private skipIfPreset(session: Session): boolean {
    if (this.skipPresets.length === 0) return false
    const preset = this.activePresetOf(session)
    if (preset === undefined || preset === null) return false
    if (!this.skipPresets.includes(preset)) return false
    if (!this.skipLogged.has(session)) {
      this.skipLogged.add(session)
      this.log.info('[argp-engine] session runs under preset "' + preset + '" (in skipPresets); ARGP compaction disabled for this session (stock behavior)')
    }
    return true
  }

  /**
   * 读包内 cordis.patch.yml 并解析 override 覆盖的 preset id 集（构造期一次）。
   * 路径 = import.meta.url 相对上级（src 与 lib 两种落位下同指包根，
   * package.json files 携带该文件）。读失败/无 override 行 ⇒ null（自检不可用），
   * 各记一次 warn——fail-open：自检缺席绝不演变成全量让位。
   */
  private loadCoveredPresetIds(): ReadonlySet<string> | null {
    try {
      const text = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
      const ids = parseCoveredPresetIds(text)
      if (ids.size === 0) {
        this.log.warn('[argp-preset-guard] 包内 cordis.patch.yml 无 preset override 行，冲突自检不可用'
          + '（fail-open：不判冲突，stock 并写面未排除；请核查本包打包面）')
        return null
      }
      return ids
    } catch (err) {
      this.log.warn('[argp-preset-guard] cordis.patch.yml 读取失败，冲突自检不可用（fail-open）：'
        + (err instanceof Error ? err.message : String(err)))
      return null
    }
  }

  /**
   * 未覆盖 preset 的 advisory（preset-guard v2 级①，**不让位**）：会话实际 preset id
   * 不在 override 覆盖集 ⇒ 净化不保证在位，但 stock 行在位与否无实证——自定义/第三方
   * preset 完全可以不带原生压缩组件，那种会话 ARGP 是唯一引擎，让位即误伤。故只每
   * 会话一次提示核对 + 卡面审计。无 preset 信息（undefined/null）与 skipPresets 命中
   * （静默路径已承诺原生态）均不参与。
   */
  private advisoryIfUncoveredPreset(session: Session): void {
    if (!this.presetGuardEnabled || this.coveredPresets === null) return
    const preset = this.activePresetOf(session)
    if (preset === undefined || preset === null) return
    if (this.skipPresets.includes(preset)) return
    if (!isUncoveredPreset(preset, this.coveredPresets)) return
    if (this.presetAdvisoryLogged.has(session)) return
    this.presetAdvisoryLogged.add(session)
    const msg = uncoveredPresetAdvisory(preset)
    this.log.warn(msg)
    // 卡面露出走审计通道（有界数组，best-effort）；日志为权威记录。
    try {
      this.stateOf(session).auditWarnings.push(msg)
    } catch { /* 桶未及建立：卡面缺席可接受，不让告警反噬判定路径 */ }
  }

  /**
   * 冷启动外来事务扫描（preset-guard v2 级②观察点，每会话一次）：resume 场景历史
   * 事件不在活流——扫 `compaction/start` 出身（compactionId 不带 `argp-` 前缀），
   * 命中即闩上并告警。日志读取面不可用 ⇒ 扫描缺席 ≠ 无冲突，不闩（活事件流兜底，
   * fail-open）。
   */
  private scanForeignCompaction(session: Session): void {
    if (!this.presetGuardEnabled || this.foreignScanDone.has(session)) return
    this.foreignScanDone.add(session)
    try {
      for (const event of sessionEvents(session)) {
        if (event.type !== 'compaction/start') continue
        const cid = (event.data as { compactionId?: unknown } | undefined)?.compactionId
        if (isForeignCompactionId(cid)) {
          this.noteForeignCompaction(session, String(cid), turnOf(event))
          return
        }
      }
    } catch { /* 读取面不可用：保持现状，活事件流兜底 */ }
  }

  /**
   * 外来压缩事务实证登记（preset-guard v2 级②）：闩上 foreignCompactionSeen ⇒
   * yieldedByPreset 整会话成立。首次命中（guard 开）带手动处理指引 warn + 卡面审计；
   * guard 关 ⇒ 维持旧仅可见性 warn（每笔事务都记，并写自负）。
   */
  noteForeignCompaction(session: Session, compactionId: string, turn?: number | null): void {
    if (!this.presetGuardEnabled) {
      this.log.warn(`[argp-engine] foreign compaction detected (id=${compactionId}, turn=${turn ?? '?'})`
        + ' — a non-ARGP compaction engine is active; lossy summarization may pre-empt ARGP pruning')
      return
    }
    this.foreignCompactionSeen.add(session)
    if (this.foreignWarned.has(session)) return
    this.foreignWarned.add(session)
    const msg = foreignCompactionWarning(compactionId, this.activePresetOf(session) ?? null)
    this.log.warn(msg)
    try {
      this.stateOf(session).auditWarnings.push(msg)
    } catch { /* 桶未及建立：卡面缺席可接受，不让告警反噬判定路径 */ }
  }

  /**
   * preset 让位总谓词（静默 skip ∪ 外来事务实证闩）：所有破坏性路径的统一闸。
   * advisory（级①）顺路在此触发——三个破坏性入口都过这一处，一次即够；它不改变
   * 返回值。外来实证闩不依赖 override 覆盖集（coveredPresets=null 的 fail-open 只
   * 影响 advisory 面）。
   */
  yieldedByPreset(session: Session): boolean {
    this.advisoryIfUncoveredPreset(session)
    return this.skipIfPreset(session) || this.foreignCompactionSeen.has(session)
  }

  /**
   * §9.37 出口闸（缺省开=占用率线；env=1 或设置
   * 「压缩阈值」>0 恒开；env=0 对照硬覆盖）——2026-11-15 裁定「关为缺省」的前提
   * （旧双闸误触发风险 + 真实墙≈声明窗时 400 兜底可达）已被接管判据表实机 +
   * 真实墙≫声明窗端点的钳制饿死证据推翻，2026-11-25 翻转。它根除的链见 P6-④
   * 贴墙账（T24-J R2 实锤）：
   * 贴墙轮先发出**必然超窗**的请求（`400 … request (273639
   * tokens) exceeds the available context size (262144)`——6 笔零 usage 死流恰每笔事务
   * 轮一发，这串 prefill 在 usage 账里完全隐形）→ 拒收后剪 → 重试再全量重灌；端点窗边
   * 行为还分叉：有时静默把 max_tokens 钳到 窗−prompt 再打满（T23 out=1,617，marker 丢轮）。
   * 出口闸 = pre-step 位（上一请求 usage 已锚、下一请求未发）做确定性容量算术：
   *   anchored 实测（prompt+output 均 usage 真值 + 工具结果增量估算）≥ 可兑现线
   *   （2.8.0 缺省）⇒ 请求根本不发，
   *   先走标准压缩事务（compactIfNeeded('pressure') factor 分发：R 剪 0-LLM 在前，
   *   散文浓缩按 §9.36 双闸跟后）再发。剪的目标位是 retain（既有 deficit 口径）而非
   *   贴线微剪——首笔过线的驱逐深度=窗×(触发线−retain)量级，账（审查 F3）：方向与
   *   "多留=早一点剪（可召回）"一致。只认 anchored（断锚禁驱动破坏性改写，P6-④
   *   "只有确定性的才可以"原样保留）。anchored 标签≠真锚：事务后 prune-tx 把锚重置为
   *   chars 估算仍标 'anchored'（审查 F4）——敞口有界：事务后上下文已回落 retain 位，
   *   且下一笔成功请求即重锚真 usage；根治=锚 provenance 位（挂后）。
   * 线形（2.8.0 可兑现线改判，2026-12-29 36 分钟实跑证伪 2.3.3 前提）：
   * 缺省 **line = W_eff − maxTokens − ε**（ε = max(1%·W_eff, 512)，见
   * deliverabilityLine），直接镜像宿主服务端钳位谓词 `prompt_actual + maxTokens > W`：
   * 线以下本发请求许下的 `maxTokens` 承诺物理可兑现，服务端没有钳位余地。
   * 反例（2.3.3 占用率线）：12-29 实跑投影 260,529 < W=262,144 被判合法放行，
   * 实发 261,531 ⇒ 服务端钳 max_tokens→613（=W−prompt），finish=length、turn/end
   * max-tokens ⇒ headless 同秒 rc=1；clamp 闩与 400 网都押后一帧，等不到下一 pre-step。
   * 2.3.3 的「三出口或门」隐含前提=截断可恢复，在截断即死宿主上不成立。
   * 预算三源（agent.options.maxTokens / requestMaxTokens 观测 / 注册面 defaultMaxTokens）
   * 回迁承重；三源全缺退占用率线 + warn（不兑现一个自己不知道的许诺）；
   * `ARGP_FACTOR_EGRESS=occupancy` 显式退回 2.3.3 占用率线（已知宽容宿主对照档）。
   * 不继承宿主 fitOutputCap 的 32K/¼ 私有 margin（那是替宿主 chars/4 烂估算买的保险，
   * ARGP 的 usage 锚定投影无需重复买）。残余 length = 模型自预算撞墙（真要写满
   * 声明预算），属输出预算墙非上下文墙，任何压缩器都救不了，如实披露。
   * 声明>真实窗：由首次 400 + observedCap 重锚 W_eff（§A）后线随之下移；
   * 真实>声明窗：声明线即工作墙。历史 2.3.3 占用率线论证留档于 CHANGELOG [2.3.3]。
   * 逃生口互斥（审查 F5）：ARGP_FACTOR_PRESSURE=1 的"旧世界字节级复现"契约要求本闸
   * 不挂（调用点门控）——两 env 各管各的对照世界，不叠乘。
   * 400 overflow 通路在缺省关形态下是主自动触发（网即通路）；开闸时它退为最后兜底
   * （网不拆：声明窗未知/断锚/剪空 → 照发，由 overflow 链接管——严格不差于现状）。
   * @returns true = 本步已发剪事务（原浓缩闸二顺延语义已随 C1 退役批退场——独立
   *   浓缩通道不再存在）。
   */
  /** 压缩阈值实时值（volatile thunk / 裸值两态兼容；0 或缺省 = 关）。 */
  get compactionThreshold(): number {
    const raw = this.rawConfig.compactionThreshold as unknown
    if (typeof raw === 'number') return raw
    const get = (raw as Volatile<number> | undefined)?.get
    return typeof get === 'function' ? get.call(raw) : 0
  }

  /** 按模型分类的压缩阈值实时映射（volatile thunk / 裸对象两态兼容；缺省 = {}）。 */
  get compactionThresholdByModel(): CompactionThresholdByModel {
    const raw = this.rawConfig.compactionThresholdByModel as unknown
    const unwrapped = raw !== null && typeof raw === 'object' && 'get' in (raw as object)
      && typeof (raw as Volatile<CompactionThresholdByModel>).get === 'function'
      ? (raw as Volatile<CompactionThresholdByModel>).get()
      : raw
    return sanitizeThresholdByModel(unwrapped)
  }

  /** 解析本次请求或会话的目标模型标识（优先 agent.options，缺席回退 requestContext / 日志缓存）。 */
  private resolveModelRefFor(
    session: Session,
    options?: { provider?: string; model?: string },
  ): ModelRef {
    const optModel = typeof options?.model === 'string' ? options.model.trim() : ''
    if (optModel !== '') {
      const optProvider = typeof options?.provider === 'string' ? options.provider.trim() : ''
      return optProvider !== '' ? { provider: optProvider, model: optModel } : { model: optModel }
    }
    const reqCtx = (session as unknown as { requestContext?: () => { provider?: string; model?: string } | undefined }).requestContext?.()
    const reqModel = typeof reqCtx?.model === 'string' ? reqCtx.model.trim() : ''
    if (reqModel !== '') {
      const reqProvider = typeof reqCtx?.provider === 'string' ? reqCtx.provider.trim() : ''
      return reqProvider !== '' ? { provider: reqProvider, model: reqModel } : { model: reqModel }
    }
    return parseModelKey(this.declaredWindowModels.get(session))
  }

  /** 按本次请求实际模型解析生效压缩阈值（供 pre-step 出口闸使用，支持会话内切模型即时生效）。 */
  resolveEgressThreshold(agent: CompactionAgentContext): ModelThresholdResolution {
    const ref = this.resolveModelRefFor(agent.session, agent.options)
    return resolveModelThreshold(ref, this.compactionThreshold, this.compactionThresholdByModel)
  }

  /** `/argp` 状态卡出口闸按模型阈值命中摘要（纯只读，零状态写入）。 */
  egressThresholdSummary(
    session: Session,
    agent?: { options?: { provider?: string; model?: string; maxTokens?: number } },
  ): EgressThresholdSummary | null {
    const ref = this.resolveModelRefFor(session, agent?.options)
    const byModel = this.compactionThresholdByModel
    const globalThreshold = this.compactionThreshold
    const resolved = resolveModelThreshold(ref, globalThreshold, byModel)
    const reqCtx = (session as unknown as { requestContext?: () => { contextWindow?: number; provider?: string; model?: string } | undefined }).requestContext?.()
    let windowTokens = this.effectiveWindowFor(session)
    if (windowTokens <= 0 && typeof reqCtx?.contextWindow === 'number' && reqCtx.contextWindow > 0) {
      windowTokens = reqCtx.contextWindow
    }
    // 切换模型但新 request/context 尚未落账时，若缓存里已有该模型的探测窗则优先显示。
    const cachedModelKey = this.declaredWindowModels.get(session) ?? formatModelKey(reqCtx?.provider, reqCtx?.model)
    if (resolved.modelKey !== undefined && cachedModelKey !== undefined && resolved.modelKey !== cachedModelKey) {
      const switched = this.switchedModelWindowCache.get(session)
      if (switched !== undefined && switched.modelKey === resolved.modelKey && switched.value > 0) {
        windowTokens = switched.value
      }
    }
    // 空会话（无模型、无规则、无全局阈值且无声明窗）省略该行，保持卡面零噪声。
    if (resolved.modelKey === undefined && Object.keys(byModel).length === 0 && globalThreshold <= 0 && windowTokens <= 0) {
      return null
    }
    const egress = resolveEgress(process.env, resolved.threshold)
    let lineTokens: number | null = null
    if (egress.enabled && windowTokens > 0) {
      if (egress.lineRatio !== null) {
        lineTokens = Math.round(windowTokens * egress.lineRatio)
      } else if (egress.lineMode === 'occupancy') {
        lineTokens = windowTokens
      } else {
        const budgets = [
          agent?.options?.maxTokens,
          this.requestMaxTokens.get(session),
          (() => {
            const c = this.modelDefaultMaxTokensCache.get(session)
            return c !== undefined && (resolved.modelKey === undefined || c.modelKey === resolved.modelKey) && c.value > 0
              ? c.value : undefined
          })(),
        ].filter((n): n is number => typeof n === 'number' && n > 0)
        lineTokens = budgets.length > 0
          ? deliverabilityLine(windowTokens, Math.max(...budgets), this.egressMarginBoost.get(session) ?? 1)
          : windowTokens
      }
    }
    return {
      modelKey: resolved.modelKey,
      matchKind: resolved.matchKind,
      matchedPattern: resolved.matchedPattern,
      enabled: egress.enabled,
      lineRatio: egress.lineRatio,
      lineMode: egress.lineMode,
      windowTokens,
      lineTokens,
    }
  }

  /**
   * §A 有效上下文窗：`min(声明窗, observedCap)`；任一未知则取已知的那个。
   * 只有当 400 报文报出真实上限（observedCap）时才会 < 声明窗，进而修死锁；
   * observedCap 未知 ⇒ 等于声明窗（默认行为字节不变）。
   */
  effectiveWindowFor(session: Session): number {
    const declared = this.declaredContextWindows.get(session) ?? 0
    const observed = this.observedContextWindows.get(session) ?? 0
    if (declared > 0 && observed > 0) return Math.min(declared, observed)
    return Math.max(declared, observed)
  }

  /** §A budget.ts 钩子：本会话已学到的 observedCap（未学到 ⇒ undefined，budget 不封顶）。 */
  observedContextWindow(session: Session): number | undefined {
    const v = this.observedContextWindows.get(session)
    return v !== undefined && v > 0 ? v : undefined
  }

  /**
   * Issue4（2026-11-17，design-2.1.0-batch §2）：B-6 盲区风险摘要——**只读、近似诊断**。
   * 触发 = 不可剪 live 估算 ≥ windowRatio × 声明窗：可剪面全剪光后仍会逼近声明窗，
   * 宿主组装层将无痕截断最旧 live 节点（README 已知限制 B-6，根治在 dsh 侧）。
   * 近似口径（台账 §6-R4 裁定的落点）：不可剪 = 非 R 原子（U/A/X/system 可见面）
   * + 未闭合轮 R；焦点/sticky/召回对等硬保护位**未计**（方向=低估不可剪量=漏报风险，
   * 卡面文案带「近似」）。**禁走 `FactorEngine.decide`**——其 observe() 有
   * ledger/观察游标/快照采样副作用（factor/engine.ts:459-496），卡面渲染不得污染压缩状态。
   */
  b6RiskSummary(session: Session): { declaredWindow: number; nonPrunableTokens: number; ratioPct: number; warn: boolean } {
    const declared = this.effectiveWindowFor(session)
    if (declared <= 0) return { declaredWindow: 0, nonPrunableTokens: 0, ratioPct: 0, warn: false }
    const openTurn = detectOpenTurn(session)
    const atoms = atomize(this as unknown as GraphBuildHost, session)
    let chars = 0
    let cjk = 0
    for (const a of atoms) {
      if (a.type === 'R' && (openTurn === null || a.turn < openTurn)) continue
      chars += a.text.length
      cjk += countCjkChars(a.text)
    }
    const tokens = Math.ceil(estTokensFromStats(chars, cjk))
    return {
      declaredWindow: declared,
      nonPrunableTokens: tokens,
      ratioPct: Math.round((tokens / declared) * 100),
      warn: tokens >= declared * this.windowRatio,
    }
  }

  /**
   * live surface 样本混合密度（Issue5）：token→chars 反向换算（deficit→chars、
   * /argp 卡面历史字符数换算）共用口径。非 CJK-only 样本精确回 charsPerToken
   * （等价锁，见 budget.liveBlendCharsPerToken）。
   */
  liveCharsPerToken(session: Session): number {
    return liveBlendCharsPerToken(session, this.charsPerToken)
  }

  async egressGate(
    agent: CompactionAgentContext,
    signal: AbortSignal,
    incomingTokens: number,
    lineRatio: number | null = null,
    lineMode: EgressLineMode = 'deliverable',
    thresholdRule?: ModelThresholdResolution,
  ): Promise<boolean | 'blocked'> {
    const session = agent.session
    if (signal.aborted) return false
    this.bindSession(session) // D2：同钩子内 factorPressure（逃生口开时）的 await 窗口可能已换桶——回绑再测量
    const upcomingKey = formatModelKey(agent.options?.provider, agent.options?.model)
    const reqCtx = (session as unknown as { requestContext?: () => { contextWindow?: number; provider?: string; model?: string } | undefined }).requestContext?.()
    const reqCtxKey = formatModelKey(reqCtx?.provider, reqCtx?.model)
    const cachedModelKey = this.declaredWindowModels.get(session) ?? reqCtxKey
    let declaredWindow = this.declaredContextWindows.get(session) ?? 0
    // 会话内切换模型：pre-step 早于新 request/context 落账，若本次请求的模型与上次
    // 声明窗模型不同，优先向模型注册面探测新模型的 contextWindow，确保新模型规则按
    // 新模型有效窗计算；探测不到时才回退上次缓存窗。
    if (upcomingKey !== undefined && cachedModelKey !== undefined && upcomingKey !== cachedModelKey) {
      if (reqCtxKey === upcomingKey && typeof reqCtx?.contextWindow === 'number' && reqCtx.contextWindow > 0) {
        declaredWindow = reqCtx.contextWindow
      } else {
        const switchedWindow = await this.modelSwitchedContextWindow(agent, upcomingKey)
        if (switchedWindow !== undefined && switchedWindow > 0) declaredWindow = switchedWindow
      }
    }
    if (declaredWindow <= 0) {
      // 冷 resume 第二道兜底（2026-11-13 R2 实锤）：历史日志缺失/裁剪时，宿主
      // requestContext() 仍持有权威声明值；拿到即回填，避免闸再次失明。
      if (reqCtx?.contextWindow !== undefined && reqCtx.contextWindow > 0) {
        declaredWindow = reqCtx.contextWindow
        this.declaredContextWindows.set(session, declaredWindow)
        if (reqCtxKey !== undefined) this.declaredWindowModels.set(session, reqCtxKey)
      }
    }
    if (declaredWindow <= 0) return false // 声明窗未知：宁缺勿错，交给 400 兜底网
    // §A：若学到真实上限，压力线按有效窗（min 声明/真实）计——否则声明>真实时
    // 0.8×声明线永不可达、闸永不触发（死锁）。会话内切换模型后不串用旧模型的 observedCap。
    const observedModelKey = this.observedWindowModels.get(session)
    const observedApplies = observedModelKey === undefined || upcomingKey === undefined || observedModelKey === upcomingKey
    const observedEgress = observedApplies ? (this.observedContextWindows.get(session) ?? 0) : 0
    if (observedEgress > 0) declaredWindow = Math.min(declaredWindow, observedEgress)
    const measurement = this.measureTokens(session, incomingTokens)
    if (measurement.source !== 'anchored') return false
    // 三种线形（resolveEgress）：设置「压缩阈值」比例线（lineRatio 非空）取窗×比例；
    // occupancy 显式对照档 = 2.3.3 占用率线 W_eff；缺省 deliverable = 可兑现线
    // W_eff − maxTokens − ε（镜像宿主服务端钳位谓词，2.8.0 改判）。
    let outputBudget = 0
    let line: number
    if (lineRatio !== null) {
      line = Math.round(declaredWindow * lineRatio)
    } else if (lineMode === 'occupancy') {
      line = declaredWindow
    } else {
      const knownBudgets = [
        (agent.options as { maxTokens?: number }).maxTokens,
        this.requestMaxTokens.get(session),
        await this.modelDefaultMaxTokens(agent), // await 后无 this.rt 裸读（measurement 已定格；compactIfNeeded 自回绑）
      ].filter((n): n is number => typeof n === 'number' && n > 0)
      if (knownBudgets.length === 0) {
        // 预算未知 ⇒ 不兑现一个自己不知道的许诺：退回占用率线并一次性 warn。
        if (!this.egressBudgetUnknownWarned.has(session)) {
          this.egressBudgetUnknownWarned.add(session)
          this.log.warn('[argp-factor-egress] 输出预算三源全缺：可兑现线退占用率线（W_eff），'
            + '无法保证服务端不钳 max_tokens；配置 maxTokens 或让 agent/request 落账可恢复保护')
        }
        line = declaredWindow
      } else {
        outputBudget = Math.max(...knownBudgets)
        line = deliverabilityLine(declaredWindow, outputBudget, this.egressMarginBoost.get(session) ?? 1)
      }
    }
    if (line <= 0) {
      // 线≤0 = 输出预算吃满窗：任何压缩都无法兑现承诺 ⇒ 关闸交 400 网并 warn（F7 纪律）
      if (!this.egressLineZeroWarned.has(session)) {
        this.egressLineZeroWarned.add(session)
        this.log.warn('[argp-factor-egress] 可兑现线 ≤0（窗=' + declaredWindow + '，输出预算=' + outputBudget
          + '）：预算吃满窗，关闸交 400 兜底')
      }
      return false
    }
    if (measurement.contextTokens < line) return false
    this.log.info('[argp-factor-egress] 出口闸过线·先剪后发: projected=' + measurement.contextTokens
      + ' ≥ line=' + line + '（有效窗=' + declaredWindow
      + (thresholdRule?.modelKey !== undefined ? '，model=' + thresholdRule.modelKey + '，rule=' + formatThresholdRule(thresholdRule) : '')
      + (lineRatio !== null ? '，压缩阈值=' + lineRatio
        : lineMode === 'occupancy' ? '，占用率线'
          : '，输出预算=' + outputBudget + '，可兑现线') + '）')
    const result = await this.compactIfNeeded(agent, 'pressure', signal, incomingTokens)
    // 2026-11-13 硬校验（长跑 T34 实锤）：事务后二次测量；仍 ≥ 有效窗 ⇒ 拒绝发送
    // （pre-step 返回 {kind:'reject'}），绝不把注定 400 / 钳制的请求发出去。
    const after = this.postPruneProjection(session, incomingTokens)
    if (after >= declaredWindow) {
      this.log.warn('[argp-factor-egress] 剪后仍超窗：projected=' + after
        + ' ≥ 有效窗=' + declaredWindow + '；本步拒绝发送（不再发注定 400 的请求）')
      return 'blocked'
    }
    if (after >= line) {
      if (lineRatio === null && lineMode === 'deliverable') {
        // 可兑现线：线就是承诺边界，剪后仍在线上方 = 预算承诺依旧兑不了，
        // 发出去必被服务端钳 max_tokens——这正是本线形要封死的处决带，不放行。
        this.log.warn('[argp-factor-egress] 剪后仍在可兑现线上方：projected=' + after
          + ' ≥ line=' + line + '（有效窗=' + declaredWindow + '，输出预算=' + outputBudget
          + '）；本步拒绝发送（可兑现线即承诺边界，带内不发）')
        return 'blocked'
      }
      this.log.info('[argp-factor-egress] 剪后仍在线上但未超窗：projected=' + after
        + ' ≥ line=' + line + '（估计误差；本步放行，下轮再剪）')
    }
    return result !== null
  }

  /** 会话内切模型时探测新模型声明窗（每会话+模型缓存一次，5s 超时防挂起）。 */
  private async modelSwitchedContextWindow(agent: CompactionAgentContext, modelKey: string): Promise<number | undefined> {
    const session = agent.session
    const cached = this.switchedModelWindowCache.get(session)
    if (cached !== undefined && cached.modelKey === modelKey) return cached.value > 0 ? cached.value : undefined
    const provider = agent.options.provider
    const model = agent.options.model
    if (provider === undefined || model === undefined) return undefined
    const llm = this.ctx.get('llm') as
      | { resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ context?: { contextWindow?: number } }> }
      | undefined
    if (llm?.resolveModelInfo === undefined) {
      this.switchedModelWindowCache.set(session, { modelKey, value: 0 })
      return undefined
    }
    const ac = new AbortController()
    const timer = setTimeout(() => { ac.abort() }, 5000)
    try {
      const info = await llm.resolveModelInfo(provider, model, ac.signal)
      const cw = info?.context?.contextWindow
      this.switchedModelWindowCache.set(session, { modelKey, value: typeof cw === 'number' && cw > 0 ? cw : 0 })
    } catch {
      this.switchedModelWindowCache.set(session, { modelKey, value: 0 })
    } finally {
      clearTimeout(timer)
    }
    const v = this.switchedModelWindowCache.get(session)
    return v !== undefined && v.modelKey === modelKey && v.value > 0 ? v.value : undefined
  }

  /** §9.37 出口闸·输出预算档③：模型注册面的缺省输出预算（每会话+模型探一次，0=已探无；2.8.0 回迁）。 */
  private async modelDefaultMaxTokens(agent: CompactionAgentContext): Promise<number | undefined> {
    const session = agent.session
    const provider = agent.options.provider
    const model = agent.options.model
    if (provider === undefined || model === undefined) return undefined // 无路由信息：不探也不缓存（拿到路由的会话再探）
    const modelKey = provider + '/' + model
    const cached = this.modelDefaultMaxTokensCache.get(session)
    if (cached !== undefined && cached.modelKey === modelKey) return cached.value > 0 ? cached.value : undefined
    const llm = this.ctx.get('llm') as
      | { resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ defaultMaxTokens?: number }> }
      | undefined
    if (llm?.resolveModelInfo === undefined) {
      this.modelDefaultMaxTokensCache.set(session, { modelKey, value: 0 })
      return undefined
    }
    const ac = new AbortController()
    const timer = setTimeout(() => { ac.abort() }, 5000) // P1.3 同口径：hang 转 rejection，pre-step 绝不被探测卡死
    try {
      const info = await llm.resolveModelInfo(provider, model, ac.signal)
      const declared = info?.defaultMaxTokens
      this.modelDefaultMaxTokensCache.set(session, { modelKey, value: typeof declared === 'number' && declared > 0 ? declared : 0 })
    } catch {
      this.modelDefaultMaxTokensCache.set(session, { modelKey, value: 0 })
    } finally {
      clearTimeout(timer)
    }
    const v = this.modelDefaultMaxTokensCache.get(session)
    return v !== undefined && v.modelKey === modelKey && v.value > 0 ? v.value : undefined
  }

  /**
   * 宿主原生 tool-result-pruner 二次收紧（2026-11-13 引入，2026-11-14 裁定改为组剪之后）。
   *
   * 与 factor 组剪**同一笔** `compactIfNeeded` 动作：先按 alpha2 口径把 A+R 协议组
   * 整组归零（目标 = 真实缺口），再对剩余 surface 上所有 > thresholdChars 的
   * `tool/result` 切成 head/middle/tail（0-LLM、确定性、原文恒留 append-only 日志）——
   * 后者专打组剪动不了的部分（焦点/open 轮 read、A 仍存活的 R）。
   * pruner 的 `compaction/prune` 事件落在我们的 `compaction/end` 之后，因此
   * `rebuildLedgerFromLog` 不会把它并进组剪事务账；`shadowedSeqsOf` 照常计入。
   *
   * 约束：宿主只允许 open turn 内做 `tool/result` replace（durable turn work）；
   * 轮间 manual compact 无 open turn ⇒ 跳过。服务缺失/异常 ⇒ no-op，不阻断组剪。
   */
  nativePruneToolResults(session: Session): { pruned: number; charsRemoved: number } {
    const pruner = this.ctx.get('toolResultPruner') as NativeToolResultPruner | undefined
    if (pruner?.pruneSession === undefined) {
      if (!this.nativePrunerMissingLogged.has(session)) {
        this.nativePrunerMissingLogged.add(session)
        this.log.info('[argp-factor-native-prune] toolResultPruner 服务未挂载，跳过全局预剪')
      }
      return { pruned: 0, charsRemoved: 0 }
    }
    // null=无开放轮（宿主只允许改写 open-turn 的 tool/result，闭合态改写必被拒）；
    // -1=开放轮号不可读（畸形日志，fail-closed 哨兵）——同样不赌改写，跳过。
    const openTurnForPrune = detectOpenTurn(session)
    if (openTurnForPrune === null || openTurnForPrune < 0) {
      this.log.info('[argp-factor-native-prune] 无 open turn，跳过 tool/result 全局预剪')
      return { pruned: 0, charsRemoved: 0 }
    }
    try {
      const result = pruner.pruneSession(session)
      const pruned = Array.isArray(result?.pruned) ? result.pruned.length : 0
      const charsRemoved = typeof result?.charsRemoved === 'number' ? result.charsRemoved : 0
      if (pruned > 0) {
        this.log.info('[argp-factor-native-prune] 全局预剪 ' + pruned + ' 枚 / ' + charsRemoved + ' chars')
      }
      return { pruned, charsRemoved }
    } catch (e) {
      this.log.warn('[argp-factor-native-prune] 全局预剪异常（不阻断，继续 factor 组剪）：'
        + (e instanceof Error ? e.message : String(e)))
      return { pruned: 0, charsRemoved: 0 }
    }
  }

  /**
   * B2-3 计划接线（治理 2026-12-09 §B2 三缝之一）：`compactIfNeeded` 族本体（含
   * §B-2b 接管事务臂 `compactByDispatch`）逐字迁至 `engine-plan.ts`——行为逐字节冻结，
   * 组合根 override 保留=窄 host `CompactPlanHost` 结构直传（`this as unknown as Host`
   * 一张契约，循同目录 `ArgpStatusHost`/`LifecycleHost`/`BudgetHost` 窄宿主先例）。
   */
  override async compactIfNeeded(
    agent: CompactionAgentContext,
    trigger: CompactionTrigger,
    signal: AbortSignal,
    /** 本步已 claim 未落盘的 user 消息估值（轮初专用；其余调用点省略）。 */
    incomingTokens = 0,
  ): Promise<CompactionResult | null> {
    return compactIfNeededPlan(this as unknown as CompactPlanHost, agent, trigger, signal, incomingTokens)
  }

  /**
   * B2-3 搬家注：§B-2b 接管事务本尊在 `engine-plan.ts` `compactByDispatchPlan`。
   * 本方法是窄 host 契约 `CompactPlanHost.compactByDispatch` 臂——`compactIfNeededPlan`
   * 的调用点保持原 `this.compactByDispatch(…)` 形（dispatch-takeover 系测试的实例
   * patch 形态注入钩语义不变，类内静态读消失入棘轮盲区名册，运行时消费方真实存在）。
   */
  compactByDispatch(
    agent: CompactionAgentContext,
    session: Session,
    decision: DispatchDecision,
    windowTokens: number,
    retainTokens: number,
    incomingTokens: number,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    return compactByDispatchPlan(this as unknown as CompactPlanHost, agent, session, decision, windowTokens, retainTokens, incomingTokens, signal)
  }

  override async compactNow(
    agent: ManualCompactAgentContext,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
  ): Promise<CompactionResult | null> {
    // 手动语义让位：skip/外来闩会话下 /compact 空转返回 null（外来事务告警已给手动
    // 处理指引；宁让人工确认配置，不冒双引擎并写）。
    if (this.yieldedByPreset(agent.session)) return null
    // factor 手动压缩（P6-④：手动 compact 是两信号之一）：全量剪（能剪多少剪多少——
    // 目标 = 全部可剪面，硬保护自然兜底）→ 散文浓缩 → 词表 note 事务收尾。与
    // compactIfNeeded factor 分发同一动作序；sourceCommandId 经会话桶透传三事件
    // （prune-tx 契约），事务后 finally 复位防串账（桶化后天然会话隔离）。
    if (signal.aborted) return null
    this.bindSession(agent.session)
    this.stateOf(agent.session).compactSourceCommandId = sourceCommandId
    try {
      // 手动压缩必须走 runMaintenance（宿主契约：idle 任务，活跃 turn 中调用会同步
      // throw"already active"）——旧实现经 session-lifecycle.compactNow 有这一层，
      // factor 直调后丢了；直接改 surface 会与驱动轮交错。
      const run = async (agentSignal: AbortSignal): Promise<CompactionResult | null> => {
        const opSignal = AbortSignal.any([signal, agentSignal])
        opSignal.throwIfAborted()
        // 手动份额闸（2026-12-07 裁定）：与自动分派器 planForm 第 3.5 步同源——工具面/C
        // 主导（≥ θ）时摘要被拒（剪枝扛杠杆），不主导时散文在线下也立即摘要。占比在
        // **剪枝前**的面上一次算好、两腿共用（两枚回执同数；若在剪后重算，「拒摘要」会被
        // 自己的剪枝腿旁路——工具刚被剪完占比自然回落）。口径为字符域
        // toolFaceChars/faceChars，是自动路径 token 域 toolFaceTokens/contextTokens 的
        // 同构近似（只作比值）。
        const manualBuckets = this.prose.scanProseBuckets(agent.session, 'prose')
        const manualShare = manualBuckets.faceChars > 0 ? manualBuckets.toolFaceChars / manualBuckets.faceChars : 0
        // 同一动作序（2026-11-14 用户裁定）：factor 组剪（手动=全量，目标 MAX）→
        // 原生 pruner 二次收紧剩余大 R。宿主 manual compact 走 idle maintenance，
        // 通常无 open turn ⇒ pruner no-op。
        const pruned = this.factor.compactIfNeeded(agent.session, Number.MAX_SAFE_INTEGER, { reportShare: { toolShare: manualShare } })
        const native = this.nativePruneToolResults(agent.session)
        if (native.pruned > 0) {
          this.log.info('[argp-factor] 手动压缩：native pruner 二次收紧 ' + native.pruned + ' 枚 / ' + native.charsRemoved + ' chars')
        }
        opSignal.throwIfAborted()
        let proseResult: CompactionResult | null = null
        const { windowTokens, declaredKnown } = await rebindAfter(this, agent.session, () => this.resolveScaledBudgets(agent)) // D2：回绑收进 rebindAfter 缝（写 surface 前恒归位）
        opSignal.throwIfAborted() // await 窗口内被取消：按契约抛 AbortError，不吞成"成功"
        if (declaredKnown) {
          try {
            // form:'host'（2026-11-27 实测修正）：手动压缩的摘要也走宿主同款装配，
            // 复用主对话热前缀。旧 A 形态会重建 U:/A: transcript（无 system 头、带行内
            // 角色标记），与上一发请求从第 0 个 token 就不同 —— 实测 118K prompt /
            // cached=0 / 33.3s。不借 approved：淘汰口径（hrMode）保持手动语义；闸一改读
            // 份额语义（manualToolShare 剪枝前快照，2026-12-07 裁定，见 ProseCondenser.condense）。
            proseResult = await this.prose.condense(agent.session, agent.options, windowTokens, opSignal, this.effectiveWindowFor(agent.session), { form: 'host', manualToolShare: manualShare })
          } catch (e) {
            if (opSignal.aborted) throw e // 取消不是"本轮不处置"：必须向上传播
            this.log.warn('[argp-factor-prose] 手动散文浓缩异常（本轮不处置）：' + (e instanceof Error ? e.message : String(e)))
          }
        }
        const result = proseResult ?? pruned
        if (result !== null) {
          await this.refreshFactorNoteSafe(agent)
          // 手动 /compact 同样触发隐思考（用户裁定：无论剪枝还是摘要）——当步即隐，
          // 下一发请求不再带 thinking。
          this.consumeThinkingHide(agent.session)
        }
        return result
      }
      return typeof agent.runMaintenance === 'function'
        ? await agent.runMaintenance(run)
        : await run(signal)
    } finally {
      this.stateOf(agent.session).compactSourceCommandId = undefined
    }
  }

  override async compactRegion(
    _start: number,
    _end: number,
    _agent: CompactionAgentContext,
    _signal?: AbortSignal,
  ): Promise<CompactionResult> {
    // factor 臂只剪 R（A 永不入剪枝区间），没有"按区间剪"的语义。
    throw new Error('[argp-factor] 2.0 factor-only 引擎不支持按区间手动压缩（请在 UI 用 /compact 全量压缩）')
  }

  /**
   * 注册动态词表目录（宿主 `systemPrompt.context`）。
   *
   * 关键时序（2026-11-27 宿主源码核对）：`agent/pre-step` 的 system prompt
   * **在本钩子之前**已 assemble；但 `step()` 在发请求前会再调用
   * `systemPrompt.refreshContext()`，context provider 会重新求值。因此：
   *  - `systemPrompt.section` 在这里更新只会下一次请求可见，并可能额外打穿前缀缓存；
   *  - `systemPrompt.context` 可在本次压缩请求的 refreshContext 中看到事务收尾快照。
   *
   * 服务缺失（旧宿主/测试最小组合）时不注册，保留 refreshFactorNoteSafe 的
   * note 降级路径；注册成功后 note 不再承担目录，避免双份目录。
   */
  private registerVocabularyContext(ctx: Context): void {
    ctx.inject(['systemPrompt'], (scopedCtx: Context) => {
      const prompt = (scopedCtx as unknown as { systemPrompt?: SystemPromptContextLike }).systemPrompt
      if (prompt === undefined || typeof prompt.context !== 'function') return
      scopedCtx.effect(() => prompt.context({
        name: 'argp:vocabulary',
        // 放在运行时 context 尾部；不与宿主工作目录/审批/沙箱等前置上下文抢位置。
        order: 9999,
        // 压缩后的地址是模型续作所需的运行事实，不允许被 host 可选 context 关闭。
        required: true,
        text: ({ agent }) => {
          const session = agent?.session
          if (session === undefined) return ''
          return this.vocabularyContextText(session)
        },
      }))
      this.vocabContextRegistered = true
      this.log.info('[argp] vocabulary context registered (systemPrompt.context; synced with successful compaction)')
    })
  }

  /**
   * 读取 systemPrompt.context 的会话快照。首次访问时从当前账本拍一次快照
   * （冷 resume/测试直挂场景）；之后只读快照，不在 provider 内重复 observe。
   */
  private vocabularyContextText(session: Session): string {
    let snapshot = this.vocabSnapshots.get(session)
    if (snapshot === undefined) {
      snapshot = this.factor.vocabularySnapshot(session)
      this.vocabSnapshots.set(session, snapshot)
    }
    // arrived 态：指南诞生与压缩事件解耦——会话开局即在位（落地瘦身可能先于任何
    // 压缩发生）。文案在目录快照刷新点之间逐字恒定 ⇒ 前缀缓存零波动；被动目录
    // cadence 仍锁压缩，活表走 list_labels（快照语义由 arrivedGuideText 就地披露）。
    // FAC-50 行闸：落地时机句只描述**活着**的落地剪——行未挂载（B 态）时该句失实
    // （pruned as they arrive 不再发生），退目录快照原形；基础指南（VOCAB_NOTE_GUIDE）
    // 仍随 slimMode 在位——wall/组剪的桩与找回语义不变。
    if (this.slimMode === 'arrived' && isSlimArrivedArmed()) return arrivedGuideText(snapshot.text)
    return snapshot.text
  }

  /** 事务成功收尾：冻结本会话的目录快照；失败/空事务不得调用。 */
  private refreshVocabularySnapshot(session: Session): void {
    this.vocabSnapshots.set(session, this.factor.vocabularySnapshot(session))
  }

  /**
   * 记录一次成功的压缩事务收尾（`compaction/end` 无 error）。
   *
   * 只有成功收尾才置游标：失败/中断的 end 带 `error`，其后的请求并没有经历
   * "历史被改写"这件事，算成压缩后重灌会把失败压缩的代价记到成功账上。
   */
  noteCompactionEnd(session: Session, event: unknown): void {
    const data = (event as { data?: { compactionId?: unknown; error?: unknown } }).data
    const cid = data?.compactionId
    if (typeof cid !== 'string' || data?.error !== undefined) return
    const st = this.stateOf(session)
    st.lastCompaction = { id: cid, at: Date.now(), turn: turnOf(event as never) ?? null }
    st.compactionAwaitingReply = true
  }

  /**
   * 隐思考消费点（2026-12-07 批）：闩上 ⇒ 在安全写上下文里重算计划 ⇒ marker 落笔。
   * 四个消费面共用（pre-step 头/尾、400 溢出恢复重发前、手动 compactNow 事务尾）；
   * compaction/end 监听器里禁发（宿主 publish 边界内再 append 按 reentry 拒）。
   * 幂等由计划侧保证（覆盖账从日志 marker 重建），重复消费 = 空手而归。
   */
  consumeThinkingHide(session: Session): void {
    const st = this.stateOf(session)
    if (!st.hidePending) return
    st.hidePending = false
    this.emitThinkingHide(session, st)
  }

  /**
   * marker 落笔 + debug 行（零 UI 回执——用户裁定：普通摘要也不提 thinking，计数
   * 只进日志）。`force` = 400 签名自愈翻档直发（不等闩）。异常只 warn——隐思考是
   * 表示层增益，任何失败不阻断主流程（计划侧对畸形日志返回空计划）。
   */
  emitThinkingHide(session: Session, st: SessionRuntimeState, force = false): void {
    try {
      const plan = this.factor.planThinkingHide(session, {
        windowEffTokens: this.effectiveWindowFor(session),
        stubMode: st.hideStubMode,
      })
      if (plan.targets.length === 0) {
        if (force) {
          this.log.info(thinkingHideDebugLine({
            del: 0, stub: 0, slot: plan.stats.slot, skipped: plan.stats.skipped,
            stubMode: st.hideStubMode, markerSeq: null,
          }))
        }
        return
      }
      if (appendPluginRecordSafe === undefined) {
        // issue #5 降级：宿主无 ignorable 写入通道（peer 地板/alpha 线）⇒ 拒写，宁不隐不写毒。
        if (!this.hideWriterMissingWarned) {
          this.hideWriterMissingWarned = true
          this.log.warn('[argp-hide-thinking] 隐思考降级关闭：宿主缺 appendPluginRecord '
            + '（ignorable 写入通道），本版本不写 marker 以免会话拒载')
        }
        return
      }
      const markerSeq = appendPluginRecordSafe(session, THINKING_HIDE_EVENT, { targets: plan.targets })
      this.log.info(thinkingHideDebugLine({
        del: plan.stats.del, stub: plan.stats.stub, slot: plan.stats.slot,
        skipped: plan.stats.skipped, stubMode: st.hideStubMode, markerSeq,
      }))
    } catch (e: unknown) {
      this.log.warn('[argp-hide-thinking] marker 落笔失败（不阻断主流程）：'
        + (e instanceof Error ? e.message : String(e)))
    }
  }

  /**
   * 每请求缓存采样（2.2.3，见 cache-audit.ts）。
   *
   * 观测点选在 `assistant/message` 的 usage 上：`cacheReadTokens` 与 `inputTokens`
   * 互斥，前者=复用前缀、后者=必须真 prefill。压缩改动早期上下文后，保留段在
   * 首请求里必然 miss 一次；**同一次压缩后的续作仍低命中**才是异常（另有抖前缀源）。
   *
   * 「首请求」用事务游标判定而不是时间窗：`compaction/end` 无 error 置位，
   * 下一条带 usage 的应答消费之。若事务后跨了轮次才有应答（请求被中止/报错，
   * 根本没发出去），视为陈旧标记——不把它算作「压缩后首请求」，否则正常冷启会被
   * 误报成重灌。
   */
  recordCacheSample(
    session: Session,
    event: unknown,
    usage: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number },
  ): void {
    try {
      const st = this.stateOf(session)
      const data = (event as { data?: { turn?: unknown; step?: unknown } }).data
      const turn = typeof data?.turn === 'number' ? data.turn : null
      const step = typeof data?.step === 'number' ? data.step : null
      const last = st.lastCompaction
      const firstAfter = st.compactionAwaitingReply && last !== null
        && (last.turn === null || turn === null || turn <= last.turn + 1)
      const stale = st.compactionAwaitingReply && !firstAfter
      const sample = buildRequestCacheSample({
        at: Date.now(),
        turn,
        step,
        inputTokens: usage.inputTokens ?? 0,
        cacheReadTokens: usage.cacheReadTokens ?? 0,
        cacheWriteTokens: usage.cacheWriteTokens ?? 0,
        compaction: last === null || stale ? null : last,
        firstAfterCompaction: firstAfter,
      })
      pushBounded(st.cacheSamples, sample, this.telemetryCap)
      st.compactionAwaitingReply = false
      const verdict = classifyCacheSample(sample)
      const pct = Math.round(sample.hitRatio * 100)
      // `+Xms` = 事务收尾到本次应答的间隔（压缩后首请求上≈prefill+生成，是首字延迟的
      // 粗代理；权威读数仍是 cached/prompt）。
      const where = 'prompt=' + sample.promptTokens + ' cached=' + sample.cachedTokens + ' (' + pct + '%)'
        + (sample.compactionId === null
          ? ''
          : ' tx=' + sample.compactionId + ' +' + (sample.sinceCompactionMs ?? 0) + 'ms')
      if (verdict === 'post-compaction-refill') {
        // info：压缩本身必然打断前缀一次，是设计代价而不是缺陷；留读数供验收比对。
        this.log.info('[argp-cache] post-compaction refill (expected once): ' + where)
      } else if (verdict === 'unexpected-refill' && isLowCacheHit(sample)) {
        // warn：同一事务后的续作仍低命中 ⇒ 还有别的抖前缀源（目录/系统段/宿主装配）。
        this.log.warn('[argp-cache] unexpected refill after compaction: ' + where
          + ' — the post-compaction repeat request still misses the prefix cache')
      }
    } catch (e) {
      // 观测失败不得影响请求主链（usage 锚点已在调用方落好）。
      this.log.warn('[argp-cache] sample failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  /**
   * 词表 note 迁入压缩事务收尾（P6-② 违规点整改，note 前缀炸弹案施工①）：note 变化时机
   * = 压缩时机——"缓存断点频率=压缩频率"不变量的 note 特化（T-3 定量证实每步一改一炸）。
   *
   * 2.2.3 起有 `systemPrompt.context` 时**不再写 note 目录**：目录由 context 快照承担；
   * note 仅作为无 systemPrompt 服务的降级路径（测试最小宿主/旧宿主）。
   *
   * steer 仅首注需要（更新走单节点 replace，指针以标记回溯为准）；本入口拿不到 steer
   * （CompactionAgentContext 无该成员）时首注跳过——下个有 steer 的压缩机会自然重试。
   */
  async refreshFactorNoteSafe(agent: CompactionAgentContext): Promise<void> {
    // 先刷新目录快照：即使 note 注入失败/steer 不可用，context 仍能在本次请求发出去。
    try {
      this.refreshVocabularySnapshot(agent.session)
    } catch (e) {
      this.log.warn('[argp-factor] 词表快照刷新失败（压缩事务收尾，本轮跳过）：' + (e instanceof Error ? e.message : String(e)))
    }
    if (this.vocabContextRegistered) return
    const steerFn = (agent as unknown as { steer?: (message: unknown) => unknown }).steer
    try {
      await this.factor.refreshVocabularyNote(agent.session, text => {
        if (steerFn === undefined) throw new Error('steer unavailable at this compaction entry')
        return steerFn(createUserMessage({
          content: [{ type: 'text', text }],
          // auto-continue 同款 notice 形态：宿主按 X 归类（进请求、不参剪、UI 渲染 notice）。
          source: { kind: 'argp', form: 'notice', summary: 'factor vocabulary (pruned labels; recall_history keys)' },
        }))
      })
    } catch (e) {
      this.log.warn('[argp-factor] 词表 note 刷新失败（压缩事务收尾，本轮跳过）：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  /**
   * factor 臂轮内维护（**仅 ARGP_FACTOR_PRESSURE=1 逃生口**，P6-④ 前旧世界复现）：
   * 先词表 note（旧时机 = 每 pre-step），后压力剪（估算驱动）。缺省路径（收敛后）不进本函数
   * ——note 已迁压缩事务收尾（refreshFactorNoteSafe）。
   */
  async factorPressure(
    agent: CompactionAgentContext & { steer(message: unknown): unknown },
    incomingTokens = 0,
  ): Promise<void> {
    // 词表视图吞错自隔离：注入失败丢的是提示，不能把同钩子的压力剪一并带走。
    // 有 systemPrompt.context 时目录只跟成功事务刷新（快照不得在无事务时漂移）；
    // 无该服务时才走旧 note 降级。
    try {
      if (!this.vocabContextRegistered) {
        await this.factor.refreshVocabularyNote(agent.session, text => agent.steer(createUserMessage({
          content: [{ type: 'text', text }],
          // auto-continue 同款 notice 形态：宿主按 X 归类（进请求、不参剪、UI 渲染 notice）。
          source: { kind: 'argp', form: 'notice', summary: 'factor vocabulary (pruned labels; recall_history keys)' },
        })))
      }
    } catch (e) {
      this.log.warn('[argp-factor] 词表视图刷新失败（本轮跳过）：' + (e instanceof Error ? e.message : String(e)))
    }
    const { retainTokens, declaredKnown } = await rebindAfter(this, agent.session, () => this.resolveScaledBudgets(agent)) // D2：回绑后再测量（rebindAfter 缝）
    if (!declaredKnown) return
    const m = this.measureTokens(agent.session, incomingTokens, true)
    const deficit = m.contextTokens - retainTokens
    if (deficit <= 0) return
    // R 剪清不动（可剪面被硬保护占满）即本轮终态：无摘要兜底——factor 臂唯一 LLM
    // 摘要通路是散文浓缩链（prose-condenser），只在压缩事务内被调（触发收敛口径）。
    // ⚠️ Issue5 显式不改 + ADV-1 裁定（2026-11-17）：本函数=ARGP_FACTOR_PRESSURE=1
    // 逃生口的旧世界字节级复现契约——估算分量经 legacyPlain=true 冻结在 1.x 朴素密度
    // （measureTokens 上游已全局 CJK 加权，不 pin 则 CJK 会话 deficit 失真 ≈2×），
    // 此处再乘裸 charsPerToken 同为冻结面。勿"顺手"加权。
    const result = this.factor.compactIfNeeded(agent.session, Math.floor(deficit * this.charsPerToken))
    // 目录快照只跟成功事务走；本逃生口不产生事务（null）时保持上一版快照。
    if (result !== null && this.vocabContextRegistered) {
      try {
        this.refreshVocabularySnapshot(agent.session)
      } catch (e) {
        this.log.warn('[argp-factor] 词表快照刷新失败（压力剪收尾，本轮跳过）：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    return
  }

  /**
   * A7 事务账目重建：resume 时从 append-only 日志扫描 compaction/start、compaction/prune、
   * compaction/end 事件重建 records/prunedNodeIndex/shadowedSeqsOf 状态；无 end 的 start 记 warn。
   * 不引入 WAL——日志本身即账目。幂等：已重建过的 compactionId 跳过（rebuiltCompactionIds 去重），
   * 使「setSession 自动重建」与「测试显式清空 records 后再重建」两种路径都安全。
   * §8-11 后活体事务已由 prune-tx 成功收尾入账 prunedNodeIndex；同进程重放撞进的 seq 由
   * notePrunedNode 的 seq 幂等吞掉，不双计。
   */
  rebuildLedgerFromLog(): void {
    rebuildLedgerFromLog(this as unknown as LifecycleHost)
  }
}

/**
 * CFG-23 L1 改名（2026-12-09，B2-1 并轨）：类名 `ArgpEngine`⇒`Engine`——引擎是唯一
 * 组合根，名字不再挂产品前缀。对外口径零变：L2 env `ARGP_*`、L3 事件名 `plugin:argp/`
 * 与 `'argp-'` compactionId 活判别式、L4 npm 包名与 `/argp` 命令（仓库名改不了 ⇒
 * 展示口径恒 argp；wire 面由 test/wire-argp-literals.test.ts 负锁钉死）。
 * 旧名双名迁移（值+类型同绑），循 `ArgpGraphEngine` 宽容读先例 N 个 minor 再退。
 */
export { Engine as ArgpEngine }

export default Engine

