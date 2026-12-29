/**
 * pre-step 两闸缝（外部结构审计 P2「三闸语义同族未拆成第四缝」，C1 合并批 2.5.0 落地）。
 *
 * 原 `engine-trigger.ts` 五步序里的压力逃生口/出口闸两枚容量驱动自动闸（语义同族：
 * 都在 pre-step 读容量信号、直调压缩事务、与对方互斥）沿 B2 搬家批纪律拆出本文件
 * ——2026-12-13 搬家，行为逐字节冻结、零语义改动（本尊为去缩进两格的脚本拷贝，
 * 注释随本尊搬家）。第三闸（浓缩闸二 condenseGate）已随 C1 退役批整枚退场，
 * 本缝只剩两闸；互斥条款（审查 F5：PRESSURE hatch 与 EGRESS 各管各的对照世界）
 * 原样保留。锁面 EG- 系为裁判（pre-step 经 installPreStepTrigger 委托，调用链不变）。
 *
 * 循环 import 规约（ratchet 9 面）：本文件只依赖叶子模块（factor/engine）与 dsh
 * 类型边，绝不回指触发面/挂载层/组合根。
 */
import type { CompactionAgentContext } from '@deepseek-ai/dsh-compaction'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { resolveEgress, type EgressLineMode } from './factor/engine.ts'
import type { ModelThresholdResolution } from './model-threshold.js'

/**
 * 两闸的窄 host 契约：pressure hatch 与出口闸用到的引擎成员——恒为
 * `PreStepTriggerHost`（engine-trigger.ts）的子集，触发面以结构类型直接传入，
 * 组合根注入链一张契约不变。
 */
export interface PreStepGatesHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  incomingTokens(messages: readonly unknown[]): number
  pressureTriggerEnabled: boolean
  factorPressure(agent: CompactionAgentContext & { steer(message: unknown): unknown }, incomingTokens?: number): Promise<void>
  /** 压缩阈值实时值（volatile thunk / 裸值两态兼容；0 或缺省 = 关）。 */
  readonly compactionThreshold: number
  /** 按本次请求实际模型解析生效压缩阈值（Issue #10；含命中规则来源）。 */
  resolveEgressThreshold(agent: CompactionAgentContext): ModelThresholdResolution
  egressGate(agent: CompactionAgentContext, signal: AbortSignal, incomingTokens: number, lineRatio?: number | null, lineMode?: EgressLineMode, thresholdRule?: ModelThresholdResolution): Promise<boolean | 'blocked'>
}

/**
 * 跑压力逃生口 → 出口闸（顺序即语义，互斥门控在闸内）。
 * @returns 非 null = 出口闸硬拒（宿主 PreStepDecision），调用方必须原样转发并
 *   跳过后续步（尾侧隐思考与 next() 都不许走——原返回位形逐字保留）。
 */
export async function runPreStepGates(
  host: PreStepGatesHost,
  // 与 factorPressure 契约同形（steer 面由调用方监听器载荷天然带上）；egressGate
  // 取窄形，协变兼容。
  agent: CompactionAgentContext & { steer(message: unknown): unknown },
  messages: readonly unknown[],
  signal: AbortSignal,
): Promise<PreStepDecision | null> {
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
  // §9.37 出口闸（缺省开；2.8.0 起缺省线=可兑现线 line=W_eff−maxTokens−ε，
  // 镜像宿主服务端钳位谓词；ARGP_FACTOR_EGRESS=occupancy 退回 2.3.3 占用率线，
  // 设置「压缩阈值」>0 恒开比例线）：必然超窗或兑现不了预算承诺的请求根本不发——
  // 先剪后发，根除撞墙 400/钳位→重试→全量重灌链，并封死「宿主 max_tokens 钳制线
  // 低于 pressure 线」的贴线饿死带（大固定面会话，g7f58/g7e58 对照实锤）与
  // 「截断即死宿主」的钳制处决带（2026-12-29 36 分钟实跑）。
  // env=0 为对照硬覆盖（设置也不开）。
  // 返回真值=本步已发剪事务；'blocked'=剪后仍超窗（下方按有无用户输入分岔）。
  const thresholdRule = host.resolveEgressThreshold(agent)
  const egress = resolveEgress(process.env, thresholdRule.threshold)
  // 与 PRESSURE 逃生口互斥（审查 F5）：hatch=旧世界字节级复现契约，两 env 各管各的
  // 对照世界——要"旧世界+出口闸"的第三组合请显式改码，别靠 env 叠乘出第四态。
  if (!signal.aborted && egress.enabled && !host.pressureTriggerEnabled) {
    try {
      const gate = await host.egressGate(agent, signal, incoming, egress.lineRatio, egress.lineMode, thresholdRule)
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
    } catch (e) {
      host.log.warn('[argp-factor-egress] pre-step 出口闸异常（不阻断本步）: ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  return null
}
