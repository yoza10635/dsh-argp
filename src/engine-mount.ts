/**
 * 引擎 hooks 挂载面（B2-1 拆分产物，治理 2026-12-09 §B2 三缝之一：hooks 挂载）。
 *
 * 本文件收编原 `argp-engine.ts` 构造器里的五个宿主事件监听器（2026-12-09 搬家批，
 * 行为逐字节冻结，仅 `this.`→`host.`）：
 *   ① session/event —— 声明窗缓存 / 外来事务实证 / 缓存审计+隐思考闩 / usage 真锚
 *      + 钳制双闸门判定（只写标志）/ 溢出重试计数复位；
 *   ② agent/status —— idle 复位重试计数；
 *   ③ agent/request-error —— 思考义务 400 自愈 / observedCap 学习 / 溢出恢复事务；
 *   ④ agent/request —— 声明输出预算捕获（钳制护栏判据的 L2 半）；
 *   ⑤ agent/pre-step —— 五步序与互斥：preset 让位 → clamp 消费 → 落地瘦身 →
 *      隐思考头侧 → 压力逃生口/出口闸/浓缩闸二（互斥门控）→ 隐思考尾侧。
 * 触发面状态机与计划接线两缝后续批拆（B2-2/B2-3）；本缝之外零触碰。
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
import type { Agent, PreStepDecision, RequestErrorAction } from '@deepseek-ai/dsh-agent'
import { turnOf } from './log-access.js'
import { isForeignCompactionId } from './preset-guard.js'
import { clampGateVerdict, clampStopReasonOf } from './clamp-gate.js'
import { resolveDispatchMode } from './factor/dispatch.ts'
import { resolveEgress, type FactorEngine, type SlimMode } from './factor/engine.ts'
import { isThinkingObligation400 } from './thinking-hide.js'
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
 * 挂载面的窄 host 契约：五个监听器用到的引擎成员。由组合根以
 * `this as unknown as EngineHooksHost` 注入（结构访问运行时同一实例；成员在引擎类上
 * 的可见性以类侧为准，本接口只做编译期窄化断言）。
 */
export interface EngineHooksHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  /** 声明窗口缓存（request/context 事件写入；bindSession 冷扫回填）。 */
  declaredContextWindows: WeakMap<Session, number>
  /** §A observedCap（数字型 400 报文学习，更小者胜）。 */
  observedContextWindows: WeakMap<Session, number>
  /** 本次请求声明的输出预算（agent/request 捕获，钳制护栏判据 L2 半）。 */
  requestMaxTokens: WeakMap<Session, number>
  /** session → 最近一次溢出恢复的 agent（成功后复位计数用）。 */
  overflowAgents: WeakMap<Session, Agent>
  /** context-overflow 恢复：每 agent 重试计数。 */
  overflowRetries: WeakMap<Agent, number>
  maxOverflowRetries: number
  /** 溢出回收出身分账（瞬态：动作点设置、finally 清；prune-tx 读它落 recoveryKind）。 */
  compactRecoveryKind: 'endpoint-400' | 'clamp' | undefined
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
  egressGate(agent: CompactionAgentContext, signal: AbortSignal, incomingTokens: number, lineRatio?: number | null): Promise<boolean | 'blocked'>
  condenseGate(agent: CompactionAgentContext, signal: AbortSignal, incomingTokens: number): Promise<void>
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
      const declared = (event.data as { contextWindow?: number } | undefined)?.contextWindow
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
        // 焦点桶可被换装）。世界门控：off/shadow 是旧世界字节级复现契约
        // （审查 F5），不评估、不闩。判据与护栏定理见 clamp-gate.ts 头注。
        if (resolveDispatchMode(process.env) === 'takeover') {
          const clampOut = usage.outputTokens ?? 0
          const clampVerdict = clampGateVerdict({
            stopReason: clampStopReasonOf((event as { data?: { message?: unknown } }).data?.message),
            faceTokens: usageSt.lastRealPromptTokens,
            outTokens: clampOut,
            windowEff: host.effectiveWindowFor(session),
            budgetTokens: host.requestMaxTokens.get(session),
          })
          if (clampVerdict === 'bite') {
            usageSt.clampLatch = true
            usageSt.clampBites += 1
            host.log.info('[argp-clamp-gate] bite: face=' + usageSt.lastRealPromptTokens
              + ' +out=' + clampOut
              + ' (occupancy=' + (usageSt.lastRealPromptTokens + clampOut) + ')'
              + ' winEff=' + host.effectiveWindowFor(session)
              + ' budget=' + String(host.requestMaxTokens.get(session))
              + ' → clamp recovery latched（下一 pre-step 处置）')
          } else if (clampVerdict === 'guard-advisory' && !usageSt.clampGuardWarned) {
            usageSt.clampGuardWarned = true
            host.log.warn('[argp-clamp-gate] 贴墙 length 观察但护栏不等式不成立'
              + '（5%·W_eff ≥ budget 或预算未知）——本会话降级为只观测，不触发事务')
          }
        }
      }
      // 一次成功的模型应答 = 溢出恢复序列的终结点：重置该 agent 的重试计数，
      // 即使工具调用让同一 turn 继续（对齐 compaction-basic 的 overflowAgents 模式）。
      const agent = host.overflowAgents.get(session)
      if (agent !== undefined) host.overflowRetries.delete(agent)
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
  ctx.on('agent/request-error', async (
    { agent, failure, signal },
    next,
  ): Promise<RequestErrorAction> => {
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
      const prev = host.observedContextWindows.get(agent.session)
      if (prev === undefined || cap < prev) {
        host.observedContextWindows.set(agent.session, cap)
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
      host.compactRecoveryKind = 'endpoint-400'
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
      host.compactRecoveryKind = undefined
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
  })
  // 本次请求声明的输出预算（L2 判据的一半）。只读 waterfall：不改配置，仅记录，供
  // assistant/message 落账时区分"输出被**外部**钳制"与"模型自己写满预算"。
  ctx.on('agent/request', async ({ agent }, next) => {
    const config = await next()
    if (typeof config.maxTokens === 'number' && config.maxTokens > 0) {
      host.requestMaxTokens.set(agent.session, config.maxTokens)
    }
    return config
  })
  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next): Promise<PreStepDecision> => {
    host.bindSession(agent.session) // A7（问题 3）：生产 resume 点，账目缺失时自动重建
    // preset 让位（skipPresets 静默 ∪ 冲突自检）必须在**所有**破坏性路径之前判：
    // 出口闸/浓缩闸二/压力逃生口/落地瘦身都在本钩子内直调事务，若只在
    // compactIfNeeded/compactNow 里判，minimal preset 会被浓缩链改写（"ARGP 不
    // 生效"承诺破裂）；冲突会话同理不许双引擎并写。命中即整钩子退场（含 next()）。
    if (host.yieldedByPreset(agent.session)) return next()
    // 钳制咬合双闸门消费点（2.3.3）：assistant/message 判定 bite 闩上后，在**一切
    // 计划通道之前**发一次溢出回收——宿主以钳代拒，400 永远不会来，这是 400 臂
    // 唯一能在僵尸小步继续堆叠前收手的时点。复用 'context-overflow' trigger：
    // 宿主 CompactionTrigger 钉死两值，且语义成立（钳制=事实拒收）；身分走
    // compactRecoveryKind='clamp' 进 summary.recoveryKind。事件驱动非重试循环：
    // 不占 overflowRetries 配额，消费即清，再触发须再截一次；compactIfNeeded 内部
    // 自带 preset 让位/churn 抑制/减不足守卫，异常只 warn（400 网仍在，严格不差
    // 于现状）。
    const clampSt = host.stateOf(agent.session)
    if (!signal.aborted && clampSt.clampLatch) {
      clampSt.clampLatch = false
      try {
        host.compactRecoveryKind = 'clamp'
        const clampResult = await host.compactIfNeeded(agent, 'context-overflow', signal)
        // recoveryKind 回读进日志：瞬态身分字段的事务内可见性（未发射=无 summary 落账）。
        host.log.info('[argp-clamp-gate] clamp recovery(recoveryKind='
          + String(host.compactRecoveryKind) + '): '
          + (clampResult !== null
            ? 'shadowed ' + clampResult.shadowedSeqs.length + ' surface nodes (seqs '
              + clampResult.shadowedRange.start + '-' + clampResult.shadowedRange.end + ')'
            : '事务未发射（无可剪面/守卫拦截）'))
      } catch (e) {
        host.log.warn('[argp-clamp-gate] clamp 回收事务失败（不阻断本步，400 网仍在）: '
          + (e instanceof Error ? e.message : String(e)))
      } finally {
        host.compactRecoveryKind = undefined
      }
    }
    // 落地精简（arrived 态；模式门控在此，off 连调用都不发）：新落盘
    // 大 R 即落即桩。钩位在破坏性路径侧（preset 跳过即不改写）、压力通道之前——
    // 落地与压力无关（不看 usage，看的是「刚落了什么」）。异常在此兜底：瘦身是
    // 表示层增益，任何失败不阻断本步（事务自身 error-end 自闭环于引擎内）。
    if (host.slimMode === 'arrived') {
      try {
        host.factor.slimArrivals(agent.session)
      } catch (e) {
        host.log.warn('[argp-slim] 落地瘦身钩子失败（不阻断本步）：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    // 隐思考消费·头侧（2026-12-07）：上一步/外部/手动世界已落账的事务（compaction/end
    // 置的闩）——破坏性路径之前先隐面；前缀已破，面顺带换，下一发不再带 thinking。
    host.consumeThinkingHide(agent.session)
    // factor 分发（P6-④ 触发收敛）：pre-step 估算驱动退役——破坏性改写只认
    // 手动 compact + context 报错两信号，外加 §9.37 出口闸（anchored 确定性容量算术，
    // 非估算驱动）。词表目录同步迁出 pre-step（变化时机 = 压缩时机，事务收尾冻结
    // 到 systemPrompt.context 快照；无该服务时退回 note）。
    // ARGP_FACTOR_PRESSURE=1 = 评测逃生口，恢复旧估算驱动路径。
    const incoming = host.incomingTokens(messages)
    if (!signal.aborted && host.pressureTriggerEnabled) {
      try {
        await host.factorPressure(agent, incoming)
      } catch (e) {
        host.log.warn('[argp-factor] pre-step 压力剪失败（不阻断本步）: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    // §9.37 出口闸（2026-11-25 起：接管世界缺省开；2.3.3 起线形=占用率线 line=W_eff；
    // off/shadow 缺省关，
    // ARGP_FACTOR_EGRESS=1 或设置「压缩阈值」>0 恒开）：必然超窗的请求根本不发——
    // 先剪后发，根除撞墙 400/钳位→重试→全量重灌链，并封死「宿主 max_tokens 钳制线
    // 低于 pressure 线」的贴线饿死带（大固定面会话，g7f58/g7e58 对照实锤）。
    // env=0 为对照硬覆盖（设置也不开）。
    // 返回真值=本步已发剪事务，浓缩闸顺延（同 step 不吃二次重铸）。
    const egress = resolveEgress(process.env, host.compactionThreshold)
    // 与 PRESSURE 逃生口互斥（审查 F5）：hatch=旧世界字节级复现契约，两 env 各管各的
    // 对照世界——要"旧世界+出口闸"的第三组合请显式改码，别靠 env 叠乘出第四态。
    let egressPruned = false
    if (!signal.aborted && egress.enabled && !host.pressureTriggerEnabled) {
      try {
        const gate = await host.egressGate(agent, signal, incoming, egress.lineRatio)
        if (gate === 'blocked') {
          // 剪后仍 ≥ 声明窗：不进入本步请求（宿主 PreStepDecision 硬拒）。但若本步已
          // claim 了用户消息，reject 会让这条 prompt 永久丢失（宿主 claim 已从 inbox
          // 移除）——此时绝不 reject，交 400 兜底网，下一轮再剪。
          if (messages.length > 0) {
            host.log.warn('[argp-factor-egress] 剪后仍超窗，但本步有用户输入：不硬拒（避免丢 prompt），交 400 兜底')
          } else {
            host.log.warn('[argp-factor-egress] pre-step 硬拒：事务后仍超窗，本步不发送')
            return { kind: 'reject' }
          }
        }
        egressPruned = gate === true
      } catch (e) {
        host.log.warn('[argp-factor-egress] pre-step 出口闸异常（不阻断本步）: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    // §9.36 浓缩通道闸二（ctx 闸）：上一请求 usage 已锚、下一请求未发——双闸合取里
    // "总上下文 ≥ windowRatio×声明窗"的把关位（闸一散文线在 condense 内）。
    // 接管世界（2.2.0 起）本独立通道不挂：正文浓缩主权在分派判据表——pressure 线与
    // 出口闸事务都经 dispatch 核准发 summarize 形（§G 缓存形与 G2 账单只在核准路径
    // 生效）；本闸五参直调不经核准，过线时以旧形（hrMode 退回 prose）绕过判据表发
    // 摘要且对 G2 隐形（发布前审查实锤：调用点原无世界门控）。旧世界 off/shadow 照旧。
    if (!signal.aborted && !egressPruned && resolveDispatchMode(process.env) !== 'takeover') {
      try {
        await host.condenseGate(agent, signal, incoming)
      } catch (e) {
        host.log.warn('[argp-factor-prose] pre-step ctx 闸异常（不阻断本步）: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    // 隐思考消费·尾侧（2026-12-07）：本步出口闸/压力/浓缩刚落账的事务。请求在
    // pre-step 之后组装 ⇒ marker 先落日志，本发即见隐面（§G「事务尾顺带全隐」）。
    host.consumeThinkingHide(agent.session)
    void step
    return next()
  })
}
