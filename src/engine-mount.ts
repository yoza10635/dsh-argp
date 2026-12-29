/**
 * 引擎 hooks 挂载面（B2-1 拆分产物，治理 2026-12-09 §B2 三缝之一：hooks 挂载）。
 *
 * 本文件收编原 `argp-engine.ts` 构造器里的五个宿主事件监听器（2026-12-09 搬家批，
 * 行为逐字节冻结，仅 `this.`→`host.`）：
 *   ① session/event —— 声明窗缓存 / 外来事务实证 / 缓存审计+隐思考闩 / usage 真锚
 *      + 钳制双闸门判定（只写标志）/ max-tokens 触发臂（TRG-21 三形消歧，
 *      只写标志＋plateau 经 §A 降档）/ 溢出重试计数复位；
 *   ② agent/status —— idle 复位重试计数；
 *   ③ agent/request-error（0.3.x）/ agent/request-finish（0.4.x）—— 思考义务 400
 *      自愈 / observedCap 学习 / 溢出恢复事务；
 *   ④ agent/request —— 声明输出预算捕获（钳制护栏判据的 L2 半）；
 *   ⑤ agent/pre-step —— 五步序与互斥（B2-2 拆出 `engine-trigger.ts`，本文件末尾
 *      委托注册——注册顺序=原构造器顺序不变）。
 * 计划接线缝后续批拆（B2-3）；本缝之外零触碰。
 *
 * 循环 import 规约（ratchet 9 面）：本文件**只**依赖 dsh 包与叶子模块，绝不 import
 * 组合根 `argp-engine`；引擎经 `installEngineHooks(ctx, this as unknown as
 * EngineHooksHost)` 单向注入（窄 host 模式先例：ArgpStatusHost / LifecycleHost /
 * BudgetHost——编译期窄接口断言、运行时同一实例，类上 private 成员经结构窄接口访问）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import { CONTEXT_WINDOW_EXCEEDED_CODE, isContextWindowExceededError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { turnOf } from './log-access.js'
import { isForeignCompactionId } from './preset-guard.js'
import { clampGateVerdict, clampStopReasonOf } from './clamp-gate.js'
import { maxTokensArmVerdict, maxTokensPlateauMatch } from './max-tokens-arm.js'
import { type EgressLineMode, type FactorEngine, type SlimMode } from './factor/engine.ts'
import { installPreStepTrigger } from './engine-trigger.js'
import { isThinkingObligation400 } from './thinking-hide.js'
import { formatModelKey, type ModelThresholdResolution } from './model-threshold.js'
import type { SessionRuntimeState } from './session-state.js'

/**
 * §A：从 400 溢出报文里解析**真实上下文上限**（observedCap）。只在报文带了明确
 * 数字上限时返回；pi-ai 通用文案（"detected context overflow"，无数）返回 undefined
 * ⇒ 调用方保留声明窗（行为不变）。返回的是模型窗（token），取报文里的"上限"侧数字。
 * 导出供单测（B2-1 起定义在挂载面；argp-engine 下行 re-export 维持公共 API）。
 */
export function parseObservedContextCap(message: string | undefined): number | undefined {
  if (message === undefined || message === '') return undefined
  const num = (s: string): number => parseInt(s.replace(/,/g, ''), 10)
  const rules: Array<[RegExp, (m: RegExpMatchArray) => number]> = [
    [/maximum context length[^0-9]*([0-9][0-9,]*)\s*tokens/i, m => num(m[1] as string)],
    [/context (?:window )?length\D*([0-9][0-9,]*)/i, m => num(m[1] as string)],
    [/prompt is too long[^0-9]*[0-9][0-9,]*\s*tokens?[^\d]*([0-9][0-9,]*)/i, m => num(m[1] as string)],
    [/([0-9][0-9,]*)\s*tokens?\s*(?:exceeds|>)\s*(?:the\s*)?(?:model'?s?\s*)?[^0-9]*([0-9][0-9,]*)/i, m => num(m[2] as string)],
    [/(?:max(?:imum)?|limit(?:\s+of)?|of)\D{0,15}([0-9][0-9,]*)\s*tokens/i, m => num(m[1] as string)],
  ]
  for (const [re, pick] of rules) {
    const m = message.match(re)
    if (m !== null) {
      const v = pick(m)
      if (Number.isFinite(v) && v >= 1024) return v
    }
  }
  return undefined
}

/**
 * 挂载面的窄 host 契约：四个监听器用到的引擎成员 + 触发面委托所需的超集
 * （pre-step 五步序的 `PreStepTriggerHost` 是其子集，结构类型直接传入）。由组合根以
 * `this as unknown as EngineHooksHost` 注入（结构访问运行时同一实例；成员在引擎类上
 * 的可见性以类侧为准，本接口只做编译期窄化断言）。
 */
export interface EngineHooksHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  /** 声明窗口缓存（request/context 事件写入；bindSession 冷扫回填）。 */
  declaredContextWindows: WeakMap<Session, number>
  /** 与 declaredContextWindows 同源的最近 `request/context` 模型键（`provider/model`）。 */
  declaredWindowModels: WeakMap<Session, string>
  /** §A observedCap（数字型 400 报文学习，更小者胜）。 */
  observedContextWindows: WeakMap<Session, number>
  /** 学习到 observedCap 时的模型键（会话内切模型时避免串用旧模型上限）。 */
  observedWindowModels: WeakMap<Session, string>
  /** 本次请求声明的输出预算（agent/request 捕获，可兑现线档② + 钳制护栏判据 L2 半）。 */
  requestMaxTokens: WeakMap<Session, number>
  /** 2.8.0：宿主 fitOutputCap 实际降额（finish.maxTokens）；钳制受害者实锤 + ε 校准。 */
  loweredRequestMaxTokens: WeakMap<Session, number>
  /** 2.8.0：可兑现线欠估校准倍率（每 lowering +1，上限 4）。 */
  egressMarginBoost: WeakMap<Session, number>
  /** TRG-21：上一枚 max-tokens 占用样本（plateau 坐实用，max-tokens-arm.ts）。 */
  maxTokensPlateau: WeakMap<Session, number>
  /** session → 最近一次溢出恢复的 agent（成功后复位计数用）。 */
  overflowAgents: WeakMap<Session, Agent>
  /** context-overflow 恢复：每 agent 重试计数。 */
  overflowRetries: WeakMap<Agent, number>
  maxOverflowRetries: number
  /** 会话态桶（溢出回收身分 compactRecoveryKind 瞬态位在桶内，session-state.ts）。 */
  stateOf(session: Session): SessionRuntimeState
  noteForeignCompaction(session: Session, compactionId: string, turn?: number | null): void
  /** 记录一次成功的压缩事务收尾（compaction/end 无 error ⇒ 事务游标+隐思考闩）。 */
  noteCompactionEnd(session: Session, event: unknown): void
  recordCacheSample(
    session: Session,
    event: unknown,
    usage: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number },
  ): void
  effectiveWindowFor(session: Session): number
  postPruneProjection(session: Session, extraTokens?: number): number
  compactIfNeeded(
    agent: CompactionAgentContext,
    trigger: CompactionTrigger,
    signal: AbortSignal,
    incomingTokens?: number,
  ): Promise<CompactionResult | null>
  bindSession(session: Session): void
  yieldedByPreset(session: Session): boolean
  slimMode: SlimMode
  factor: FactorEngine
  incomingTokens(messages: readonly unknown[]): number
  pressureTriggerEnabled: boolean
  factorPressure(agent: CompactionAgentContext & { steer(message: unknown): unknown }, incomingTokens?: number): Promise<void>
  /** 压缩阈值实时值（volatile thunk / 裸值两态兼容；0 或缺省 = 关）。 */
  readonly compactionThreshold: number
  /** 按本次请求实际模型解析生效压缩阈值（Issue #10；含命中规则来源）。 */
  resolveEgressThreshold(agent: CompactionAgentContext): ModelThresholdResolution
  egressGate(agent: CompactionAgentContext, signal: AbortSignal, incomingTokens: number, lineRatio?: number | null, lineMode?: EgressLineMode, thresholdRule?: ModelThresholdResolution): Promise<boolean | 'blocked'>
  consumeThinkingHide(session: Session): void
  emitThinkingHide(session: Session, st: SessionRuntimeState, force?: boolean): void
}

/** 把五个宿主事件监听器挂到 ctx 上（组合根构造器调用；挂载顺序=原构造器顺序）。 */
export function installEngineHooks(ctx: Context, host: EngineHooksHost): void {
  ctx.on('session/event', (session, event) => {
    // 声明窗口缓存（真环境联调实证）：request/context 事件携带适配器声明的
    // contextWindow（settings 模型条目），是权威口径。pre-step 压力检查可能早于首个
    // request/context 事件落账（新会话 turn-1），此缓存使后续检查/重启会话立即拿到
    // 声明值，不再退化为物理窗口探测（llama.cpp 场景 262144 vs 声明 32000，7.7× 口径差）。
    if (event.type === 'request/context') {
      const data = event.data as { contextWindow?: number; provider?: string; model?: string } | undefined
      const modelKey = formatModelKey(data?.provider, data?.model)
      if (modelKey !== undefined) host.declaredWindowModels.set(session, modelKey)
      const declared = data?.contextWindow
      if (typeof declared === 'number' && declared > 0) {
        const previous = host.declaredContextWindows.get(session)
        if (previous !== undefined && previous !== declared) {
          host.log.info(`[argp-engine] declared contextWindow changed: ${previous} -> ${declared}`)
        }
        host.declaredContextWindows.set(session, declared)
      }
    }
    // 外来压缩事务实证（真环境联调实证 + preset-guard v2 级②）：本插件的
    // compactionId 一律带 `argp-` 前缀；不带前缀的 compaction/start = 宿主原生或
    // 第三方压缩引擎在本会话上并写。guard 开 ⇒ 立即闩上整会话让位（指引 + 卡面
    // 审计）；guard 关 ⇒ 维持旧的仅可见性 warn（并写自负）。
    if (event.type === 'compaction/start') {
      const cid = (event.data as { compactionId?: unknown } | undefined)?.compactionId
      if (isForeignCompactionId(cid)) host.noteForeignCompaction(session, String(cid), turnOf(event))
    }
    // 缓存审计（2.2.3）：`compaction/end` 无 error = 事务成功收尾，记下事务 id 与
    // 收尾时刻；此后第一条带 usage 的应答即「压缩后首请求」，是唯一能直接读出
    // 「保留段是否整条重灌」的观测点（见 cache-audit.ts）。
    if (event.type === 'compaction/end') {
      host.noteCompactionEnd(session, event)
      // 隐思考触发（2026-12-07）：任何成功压缩事务（含宿主原生摘要——前缀反正已破）
      // 闩上待发；marker 落笔推迟到消费点（publish 边界内直发 append 会被宿主按
      // reentry 拒，本监听器只写标志——clampLatch 同纪律）。
      if ((event as { data?: { error?: unknown } }).data?.error === undefined) {
        host.stateOf(session).hidePending = true
      }
    }
    // 真实 token 锚点（2026-08-23）：assistant/message 携带 provider 回报的 usage，
    // inputTokens（未命中）+ cacheReadTokens（命中）+ cacheWriteTokens（写缓存，
    // Anthropic 风格 provider 上报；OpenAI 兼容端点缺省 0）= 本次请求的真实 prompt token。
    // pressure check 优先用它，避免 tokenMeter chars/4 低估导致的迟触发。
    // 与 UI ContextMeter 分子同口径（connection client contextPressureOf）。
    if (event.type === 'assistant/message') {
      const usage = (event as { data?: { usage?: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens?: number } } }).data?.usage
      const seq = (event as { seq?: unknown }).seq
      if (usage !== undefined && typeof usage.inputTokens === 'number') {
        const usageSt = host.stateOf(session)
        usageSt.lastRealPromptTokens = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
        // 2.3.3 锚点 out 精确入账（占用率线口径）：本条应答的 output（含 reasoning）
        // 以 usage.outputTokens 真值计入投影，锚点事件文本不再字符估算
        // （measureTokens anchored 支路，budget.ts）；未知/非正 ⇒ 0，回退字符估算。
        usageSt.lastRealOutTokens = typeof usage.outputTokens === 'number' && usage.outputTokens > 0 ? usage.outputTokens : 0
        if (typeof seq === 'number') usageSt.lastRealAnchorSeq = seq
        host.recordCacheSample(session, event, usage)
        // 钳制咬合双闸门（2.3.3）：stop='length' ∧ (face+out)>95%·W_eff ⇒ 闩上，
        // 本 handler 只写标志（sync 纯读，无 await——此处曾有的教训是异步路径
        // 焦点桶可被换装）。原 off/shadow 世界门控（审查 F5：旧世界不评估不闩）
        // 已随 C1 退役批退场——接管为唯一世界，直接评估。判据与护栏定理见 clamp-gate.ts 头注。
        const clampOut = usage.outputTokens ?? 0
        const clampVerdict = clampGateVerdict({
          stopReason: clampStopReasonOf((event as { data?: { message?: unknown } }).data?.message),
          faceTokens: usageSt.lastRealPromptTokens,
          outTokens: clampOut,
          windowEff: host.effectiveWindowFor(session),
          budgetTokens: host.requestMaxTokens.get(session),
          loweredBudgetTokens: host.loweredRequestMaxTokens.get(session),
        })
        if (clampVerdict === 'bite') {
          usageSt.clampLatch = true
          usageSt.clampBites += 1
          host.log.info('[argp-clamp-gate] bite: face=' + usageSt.lastRealPromptTokens
            + ' +out=' + clampOut
            + ' (occupancy=' + (usageSt.lastRealPromptTokens + clampOut) + ')'
            + ' winEff=' + host.effectiveWindowFor(session)
            + ' budget=' + String(host.requestMaxTokens.get(session))
            + ' → clamp recovery latched（下一 pre-step 处置；截断即死宿主上本闩为事后诊断，'
            + '防护由 2.8.0 可兑现出口闸在发送前完成）')
        } else if (clampVerdict === 'guard-advisory' && !usageSt.clampGuardWarned) {
          usageSt.clampGuardWarned = true
          host.log.warn('[argp-clamp-gate] 贴墙 length 观察但护栏不等式不成立'
            + '（5%·W_eff ≥ budget 或预算未知）——本会话降级为只观测，不触发事务')
        }
      }
      // 一次成功的模型应答 = 溢出恢复序列的终结点：重置该 agent 的重试计数，
      // 即使工具调用让同一 turn 继续（对齐 compaction-basic 的 overflowAgents 模式）。
      const agent = host.overflowAgents.get(session)
      if (agent !== undefined) host.overflowRetries.delete(agent)
    }
    // max-tokens 触发臂（TRG-21，2026-12-15）：宿主横幅同判据
    // `turn/end ∧ reason.kind='max-tokens'`（宿主 turn-max-tokens.ts 仅提示
    // 「发送『继续』」人工续写、零自动处置），本臂把同一识别直接用于单发回收。
    // 监听器只写标志（clampLatch/hidePending 同纪律：落账 publish 边界内直发
    // 事务会被宿主按 reentry 拒）。三形消歧与保守面判据见 max-tokens-arm.ts 头注。
    if (event.type === 'turn/end') {
      const reasonKind = (event.data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind
      if (reasonKind === 'max-tokens') {
        const armSt = host.stateOf(session)
        const seq = (event as { seq?: unknown }).seq
        // 新鲜锚纪律：lastRealAnchorSeq<0（从无 usage 锚）时 seq>-1 恒真是假新鲜
        // ——零占用判失真形是拿空账定罪，先挡。
        const armVerdict = maxTokensArmVerdict({
          anchorFresh: typeof seq === 'number' && armSt.lastRealAnchorSeq >= 0 && seq > armSt.lastRealAnchorSeq,
          faceTokens: armSt.lastRealPromptTokens,
          outTokens: armSt.lastRealOutTokens,
          windowEff: host.effectiveWindowFor(session),
          budgetTokens: host.requestMaxTokens.get(session),
        })
        // plateau 样本面（已裁保守边界）：只收钳制形∪失真形——自预算平台是
        // 输出预算墙、预算未知无从消歧，都不配采进上下文墙样本。
        if (armVerdict === 'clamp-owned' || armVerdict === 'distortion') {
          const sample = armSt.lastRealPromptTokens + armSt.lastRealOutTokens
          const plateauMatch = maxTokensPlateauMatch(host.maxTokensPlateau.get(session), sample)
          host.maxTokensPlateau.set(session, sample)
          // 单枚不降（首轮只记样本）；双枚 ±2% 带内坐实 ⇒ §A 通道更小者胜
          // ——effectiveWindowFor 的四个读点（出口闸/剪后硬拒/钳制线/预算投影）自动换锚。
          if (plateauMatch) {
            const prevCap = host.observedContextWindows.get(session)
            if (prevCap === undefined || sample < prevCap) {
              host.observedContextWindows.set(session, sample)
              host.log.warn('[argp-max-tokens] plateau 坐实：两枚 max-tokens 占用 ±2% 带内'
                + '（真实容量下界=' + sample + '）⇒ observedCap 降档：declared='
                + (host.declaredContextWindows.get(session) ?? 0)
                + ' → effective=' + host.effectiveWindowFor(session))
            }
          }
        }
        if (armVerdict === 'distortion') {
          armSt.maxTokensLatch = true
          armSt.maxTokensHits += 1
          host.log.info('[argp-max-tokens] distortion: face=' + armSt.lastRealPromptTokens
            + ' +out=' + armSt.lastRealOutTokens
            + ' (occupancy=' + (armSt.lastRealPromptTokens + armSt.lastRealOutTokens) + ')'
            + ' winEff=' + host.effectiveWindowFor(session)
            + ' budget=' + String(host.requestMaxTokens.get(session))
            + ' → 声明失真形（端点按不可见上限掐）⇒ max-tokens recovery latched（下一 pre-step 处置）')
        } else if (armVerdict === 'budget-unknown') {
          host.log.info('[argp-max-tokens] 预算未知 ⇒ 只观测不闩（自预算形无从排除，保守面）')
        }
      }
    }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') host.overflowRetries.delete(agent)
  })
  // 上下文溢出恢复（官方机制，与 compaction-basic 同构）：模型请求返回
  // 400 exceed_context_size_error（稳定错误码 CONTEXT_WINDOW_EXCEEDED，不写死
  // token 数）时，强制剪枝并把请求重发出去。识别靠 LlmFailure.code ——
  // provider 特定错误（DeepSeek 的 {"type":"exceed_context_size_error"}）由
  // dsh-llm 适配器归一化到该稳定码。
  // 宿主代际差（2026-12-27 适配批）：0.3.x 发 `agent/request-error`（仅失败时）；
  // 0.4.x 并入 `agent/request-finish`（每次尝试完成都发，含成功腿），失败挂在
  // `reason.kind='error'|'aborted'` 的 `reason.failure`。cordis 的 `on` 按字符串键
  // 注册、不校验事件名（不存在的名字永不触发），两代 retry action 又同为
  // `{kind:'retry'}` 结构形 ⇒ 双挂即同时支持 0.3.x/0.4.x，运行时无版本分支。
  const recoverFromRequestFailure = async (
    agent: Agent,
    failure: { code?: string; message: string },
    signal: AbortSignal,
    next: () => Promise<{ kind: 'retry' } | undefined>,
  ): Promise<{ kind: 'retry' } | undefined> => {
    // 思考义务自愈（2026-12-07 批）：官方文档要求跨轮 reasoning_content 必须回传，
    // 当前实测不执法（P/R/Q/T/N 探针组全 200）；若端点改天执法 ⇒ 认签名 ⇒ 本会话翻
    // **桩模式**并重发（桩非空且逐枚唯一，非空判据 Q1-Q4 实锤够用；开轮侧本就只出
    // 桩，红线不动）。一次性由 hideStubMode 单调性保证：桩世界里同签名不再自愈。
    if (!signal.aborted && isThinkingObligation400(failure.message)) {
      const hideSt = host.stateOf(agent.session)
      if (!hideSt.hideStubMode) {
        hideSt.hideStubMode = true
        host.log.warn('[argp-hide-thinking] 400 报文执法「reasoning_content 必须回传」⇒ 翻桩模式重发（msg: '
          + (failure.message ?? '').slice(0, 140) + '）')
        host.emitThinkingHide(agent.session, hideSt, true)
        return { kind: 'retry' }
      }
    }
    // P6-④ 报错事件核验补强（2026-11-12，17+20 真实样本核验结论）：两报错类在生产
    // 已归一 CONTEXT_WINDOW_EXCEEDED——t24v 21 死轮实锤走 pi-ai usage-based
    // isContextOverflow 分支（模板消息 "pi-ai detected context overflow" 本身不过
    // isContextWindowExceededError 文本分类器，但 code 已是稳定码，钩子按 code 路由 ✓）。
    // 残余缺口 = pi-ai 通用适配器对**非词语化** 400（裸 exceed_context_size_error type、
    // 无词语文本）落 PI_AI_ERROR（classifyPiAiError 词面全不中）——加文本回兜：
    // message 命中 isContextWindowExceededError 同样进拦截；rate-limit/网络/余额词面
    // 判假已核（本地对照 5 例全过），回兜不误伤非溢出类。
    const overflowLike = failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
      || isContextWindowExceededError(failure.message ?? '')
    if (!overflowLike || signal.aborted) return next()
    // §A：报文若报了真实上限（如 "maximum context length is 131072 tokens"），
    // 学到 observedCap → 后续有效窗 = min(声明, 真实)，解开声明>真实的压力/散文闸死锁。
    // pi-ai 通用文案无数 ⇒ parse 返回 undefined ⇒ 不记（行为不变）。取更小者为准。
    const cap = parseObservedContextCap(failure.message)
    if (cap !== undefined) {
      const capModelKey = formatModelKey(agent.options?.provider, agent.options?.model) ?? host.declaredWindowModels.get(agent.session)
      const prevModelKey = host.observedWindowModels.get(agent.session)
      const sameModel = prevModelKey === undefined || capModelKey === undefined || prevModelKey === capModelKey
      const prev = sameModel ? host.observedContextWindows.get(agent.session) : undefined
      if (prev === undefined || cap < prev) {
        host.observedContextWindows.set(agent.session, cap)
        if (capModelKey !== undefined) host.observedWindowModels.set(agent.session, capModelKey)
        const declaredNow = host.declaredContextWindows.get(agent.session) ?? 0
        host.log.info(`[argp-engine] observedCap learned: ${cap} tokens`
          + (declaredNow > 0 ? ` (declared=${declaredNow}, effective=${Math.min(cap, declaredNow)})` : '')
          + `; 400 msg: ${(failure.message ?? '').slice(0, 140)}`)
      }
    }
    host.overflowAgents.set(agent.session, agent)
    const retries = host.overflowRetries.get(agent) ?? 0
    if (retries >= host.maxOverflowRetries) return next()
    // 溢出恢复只剩一步（forcePrune 后 retry）；重试上限缺省 1（对齐官方 compaction-basic）。
    const session = agent.session
    const genBefore = session.surface.replaceGeneration
    let result: CompactionResult | null
    try {
      // 出身分账（2.3.3）：报文驱动的溢出恢复 → summary.recoveryKind='endpoint-400'。
      host.stateOf(session).compactRecoveryKind = 'endpoint-400'
      result = await host.compactIfNeeded(agent, 'context-overflow', signal)
    } catch (recoveryError: unknown) {
      const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
      // 剪枝可能在摘要之类后续阶段抛错前已落地（模型无关的确定性占位
      // 替换）。只要 surface 换代了，这次减量就是重试的充分凭证，不丢弃。
      if (!signal.aborted && session.surface.replaceGeneration > genBefore) {
        // 审查 P1-1：durable surface progress ≠ 减够；仍 ≥ 窗则不 retry（同一超窗请求重发只会再 400）。
        const declaredAfterCatch = host.effectiveWindowFor(session)
        if (declaredAfterCatch > 0 && host.postPruneProjection(session) >= declaredAfterCatch) {
          host.log.warn(`[argp-engine] overflow prune partial progress but still ≥ window: ${message}; not retrying`)
          return next()
        }
        host.log.warn(`[argp-engine] overflow prune failed after durable surface progress: ${message}; retrying from the replacement surface`)
        host.overflowRetries.set(agent, retries + 1)
        return { kind: 'retry' }
      }
      host.log.warn(`[argp-engine] overflow prune failed: ${message}; ${signal.aborted ? 'cancellation prevents retry' : 'preserving the original request error'}`)
      return next()
    } finally {
      // 瞬态身分到此为止：catch 各分支的 return 也走 finally 清，防泄漏到后续无关事务。
      host.stateOf(session).compactRecoveryKind = undefined
    }
    if (signal.aborted || session.surface.replaceGeneration <= genBefore) return next()
    if (result !== null) {
      host.log.info(
        `[argp-engine] context-overflow prune: shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
      )
    }
    // 2026-11-13 T34 实锤：surface 换代 ≠ 减够。事务后二次测量；仍 ≥ 声明窗 ⇒ 不 retry
    // （重发同一超窗请求只会再吃一发 400），保留原始错误交给下一轮/用户。
    const declaredForGuard = host.effectiveWindowFor(session)
    if (declaredForGuard > 0) {
      const after = host.postPruneProjection(session)
      if (after >= declaredForGuard) {
        host.log.warn('[argp-engine] overflow prune 后仍 ≥ 声明窗（projected=' + after
          + ' ≥ ' + declaredForGuard + '）：不 retry 同一超窗请求')
        return next()
      }
    }
    // 溢出事务已换代 surface ⇒ 闩必已置；重发前消费（retry 不再经 pre-step，
    // 重发的请求必须带隐面）。异常自兜于方法内。
    host.consumeThinkingHide(session)
    host.overflowRetries.set(agent, retries + 1)
    return { kind: 'retry' }
  }
  const onLoose = ctx.on.bind(ctx) as unknown as (
    name: string,
    listener: (...args: never[]) => unknown,
  ) => void
  onLoose('agent/request-error', (
    { agent, failure, signal }: {
      agent: Agent
      failure: { code?: string; message: string }
      signal: AbortSignal
    },
    next: () => Promise<{ kind: 'retry' } | undefined>,
  ) => recoverFromRequestFailure(agent, failure, signal, next))
  onLoose('agent/request-finish', (
    { agent, reason, signal }: {
      agent: Agent
      reason: { kind: string; failure?: { code?: string; message: string }; maxTokens?: number }
      signal: AbortSignal
    },
    next: () => Promise<{ kind: 'retry' } | undefined>,
  ) => {
    // 2.8.0：宿主 fitOutputCap 降额经 finish.maxTokens 露出（dsh-llm index.ts:1162）。
    // 记录实际发出的预算，供 ε 校准与 clamp 护栏改判；不影响本监听器的 retry 语义。
    if (typeof reason.maxTokens === 'number' && reason.maxTokens > 0) {
      const declared = host.requestMaxTokens.get(agent.session)
      if (declared === undefined || reason.maxTokens < declared) {
        host.loweredRequestMaxTokens.set(agent.session, reason.maxTokens)
        const boost = host.egressMarginBoost.get(agent.session) ?? 1
        if (boost < 4) host.egressMarginBoost.set(agent.session, boost + 1)
      }
    }
    if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
    return recoverFromRequestFailure(agent, reason.failure ?? { message: '' }, signal, next)
  })
  // 本次请求声明的输出预算（L2 判据的一半）。只读 waterfall：不改配置，仅记录，供
  // assistant/message 落账时区分"输出被**外部**钳制"与"模型自己写满预算"。
  ctx.on('agent/request', async ({ agent }, next) => {
    const config = await next()
    // 2.8.0：降额观测按请求时效——新请求发出即清，clamp 护栏读到的 lowered
    // 恒属**本发**请求（request-finish 先于 assistant/message 落账，时序天然对齐）。
    host.loweredRequestMaxTokens.delete(agent.session)
    if (typeof config.maxTokens === 'number' && config.maxTokens > 0) {
      host.requestMaxTokens.set(agent.session, config.maxTokens)
    }
    return config
  })
  // ⑤ agent/pre-step 触发面状态机（五步序与互斥）B2-2 拆出 engine-trigger.ts，
  // 委托注册于挂载面末尾——五监听器注册顺序=原构造器顺序不变。
  installPreStepTrigger(ctx, host)
}
