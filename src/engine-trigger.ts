/**
 * 触发面状态机（B2-2 拆分产物，治理 2026-12-09 §B2 三缝之一：pre-step 五步序与互斥）。
 *
 * 本文件收编原 `engine-mount.ts` 挂载层里的 `agent/pre-step` 监听器（2026-12-09 B2-2
 * 搬家批，行为逐字节冻结，零语义改动）：让位 → 钳制消费 → 落地瘦身 → 隐思考头侧 →
 * 压力逃生口/出口闸/浓缩闸二（互斥门控）→ 隐思考尾侧 → next()。五步序的**顺序即语义**
 * （preset 让位先于一切破坏性路径、clamp 消费先于计划通道、头尾两次隐思考消费夹住
 * 本步事务落账），改序=改行为，锁面 TH5/EG-/CG-/SL-/RE- 系为裁判。
 *
 * 注册委托：挂载层 `installEngineHooks` 末尾调本函数——五监听器注册顺序=原构造器
 * 顺序不变（pre-step 恒最后）。循环 import 规约（ratchet 9 面）：本文件只依赖 dsh 包
 * 与叶子模块（dispatch/engine），绝不 import 组合根或挂载层。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { resolveDispatchMode } from './factor/dispatch.ts'
import { resolveEgress, type FactorEngine, type SlimMode } from './factor/engine.ts'
import type { SessionRuntimeState } from './session-state.js'

/**
 * 触发面的窄 host 契约：pre-step 五步序用到的引擎成员——恒为
 * `EngineHooksHost`（engine-mount.ts）的子集，挂载层以结构类型直接传入，
 * 组合根注入链不变（`this as unknown as EngineHooksHost` 一张契约）。
 */
export interface PreStepTriggerHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  stateOf(session: Session): SessionRuntimeState
  /** 溢出回收出身分账（瞬态：clamp 消费臂设置、finally 清；prune-tx 读它落 recoveryKind）。 */
  compactRecoveryKind: 'endpoint-400' | 'clamp' | undefined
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
