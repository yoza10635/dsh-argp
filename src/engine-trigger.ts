/**
 * 触发面状态机（B2-2 拆分产物，治理 2026-12-09 §B2 三缝之一：pre-step 五步序与互斥）。
 *
 * 本文件收编原 `engine-mount.ts` 挂载层里的 `agent/pre-step` 监听器（2026-12-09 B2-2
 * 搬家批，行为逐字节冻结，零语义改动）：让位 → 钳制消费 → 落地瘦身 → 隐思考头侧 →
 * 压力逃生口/出口闸（互斥门控）→ 隐思考尾侧 → next()。五步序的**顺序即语义**
 * （preset 让位先于一切破坏性路径、clamp 消费先于计划通道、头尾两次隐思考消费夹住
 * 本步事务落账），改序=改行为，锁面 TH5/EG-/SL-/RE- 系为裁判。浓缩闸二（CG- 系
 * 独立通道）已随 C1 退役批（2.5.0）退场——正文浓缩主权单点在分派判据表（接管事务）。
 *
 * 注册委托：挂载层 `installEngineHooks` 末尾调本函数——五监听器注册顺序=原构造器
 * 顺序不变（pre-step 恒最后）。两闸（压力逃生口/出口闸）本体在 `engine-gates.ts`
 * （外部结构审计 P2 第四缝，C1 合并批拆出），本文件保持步序与互斥位序的裁判面。
 * 循环 import 规约（ratchet 9 面）：本文件只依赖 dsh 包与叶子模块（engine/gates），
 * 绝不 import 组合根或挂载层。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { runPreStepGates } from './engine-gates.ts'
import { type EgressLineMode, type FactorEngine, type SlimMode } from './factor/engine.ts'
import type { ModelThresholdResolution } from './model-threshold.js'
import type { SessionRuntimeState } from './session-state.js'

/**
 * 触发面的窄 host 契约：pre-step 五步序用到的引擎成员——恒为
 * `EngineHooksHost`（engine-mount.ts）的子集，挂载层以结构类型直接传入，
 * 组合根注入链不变（`this as unknown as EngineHooksHost` 一张契约）。
 */
export interface PreStepTriggerHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  stateOf(session: Session): SessionRuntimeState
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
}

/** 把 pre-step 触发面监听器挂到 ctx 上（挂载层 installEngineHooks 末尾委托；原注册位序不变）。 */
export function installPreStepTrigger(ctx: Context, host: PreStepTriggerHost): void {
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
    // 会话桶 compactRecoveryKind='clamp' 进 summary.recoveryKind。事件驱动非重试循环：
    // 不占 overflowRetries 配额，消费即清，再触发须再截一次；compactIfNeeded 内部
    // 自带 preset 让位/churn 抑制/减不足守卫，异常只 warn（400 网仍在，严格不差
    // 于现状）。
    const clampSt = host.stateOf(agent.session)
    if (!signal.aborted && clampSt.clampLatch) {
      clampSt.clampLatch = false
      try {
        clampSt.compactRecoveryKind = 'clamp'
        const clampResult = await host.compactIfNeeded(agent, 'context-overflow', signal)
        // recoveryKind 回读进日志：瞬态身分字段的事务内可见性（未发射=无 summary 落账）。
        host.log.info('[argp-clamp-gate] clamp recovery(recoveryKind='
          + String(clampSt.compactRecoveryKind) + '): '
          + (clampResult !== null
            ? 'shadowed ' + clampResult.shadowedSeqs.length + ' surface nodes (seqs '
              + clampResult.shadowedRange.start + '-' + clampResult.shadowedRange.end + ')'
            : '事务未发射（无可剪面/守卫拦截）'))
      } catch (e) {
        host.log.warn('[argp-clamp-gate] clamp 回收事务失败（不阻断本步，400 网仍在）: '
          + (e instanceof Error ? e.message : String(e)))
      } finally {
        clampSt.compactRecoveryKind = undefined
      }
    }
    // max-tokens 触发臂消费点（TRG-21）：turn/end 判失真形闩上后同纪律处置——
    // 与 clamp 块**并联**而非合并：两形在同一锚点上互斥（钳制形占用>95%线、
    // 失真形不过线），同时为真只可能来自不同样本，各清各闩、日志各自归因
    // （clamp 块字节不动，2.3.3 契约锁不碎）。复用 'context-overflow' trigger
    // （语义成立：端点以 200 静默截断代拒收=事实拒收）；身分走
    // compactRecoveryKind='max-tokens' 进 summary.recoveryKind 出身分账。
    if (!signal.aborted && clampSt.maxTokensLatch) {
      clampSt.maxTokensLatch = false
      try {
        clampSt.compactRecoveryKind = 'max-tokens'
        const armResult = await host.compactIfNeeded(agent, 'context-overflow', signal)
        host.log.info('[argp-max-tokens] max-tokens recovery(recoveryKind='
          + String(clampSt.compactRecoveryKind) + '): '
          + (armResult !== null
            ? 'shadowed ' + armResult.shadowedSeqs.length + ' surface nodes (seqs '
              + armResult.shadowedRange.start + '-' + armResult.shadowedRange.end + ')'
            : '事务未发射（无可剪面/守卫拦截）'))
      } catch (e) {
        host.log.warn('[argp-max-tokens] max-tokens 回收事务失败（不阻断本步，400 网仍在）: '
          + (e instanceof Error ? e.message : String(e)))
      } finally {
        clampSt.compactRecoveryKind = undefined
      }
    }
    // 落地精简（arrived 态；env 模式门控在此，off 连调用都不发；FAC-50 行闸在
    // slimArrivalsPlan 首行——行未挂载=B 态整体空转，两层门序 env>行）：新落盘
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
    // 两闸委托（外部结构审计 P2 第四缝，C1 合并批）：压力逃生口/出口闸语义同族，
    // 本体逐字节搬至 engine-gates.ts——pressure→egress→尾侧隐思考的步序仍是本文件
    // 调用位序；硬拒（PreStepDecision reject）原样转发，命中即跳过尾侧消费与 next()。
    const gateDecision = await runPreStepGates(host, agent, messages, signal)
    if (gateDecision !== null) return gateDecision
    // 隐思考消费·尾侧（2026-12-07）：本步出口闸/压力/浓缩刚落账的事务。请求在
    // pre-step 之后组装 ⇒ marker 先落日志，本发即见隐面（§G「事务尾顺带全隐」）。
    host.consumeThinkingHide(agent.session)
    void step
    return next()
  })
}
