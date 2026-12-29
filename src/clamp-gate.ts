/**
 * 钳制咬合双闸门（2.3.3；400 臂兜底）。
 *
 * 病灶（MC-Clone v4.1 马拉松实测，2026-12-06）：宿主把 max_tokens 钳到
 * `W − prompt`，钳完的请求 prompt+budget ≡ W **恰好合法**——端点拒收（400）
 * 永远不来。贴窗请求于是分两种死法：
 *  - 可见腰斩（stop='length'）：预算被 reasoning 吃光或句子切半，实测 20/20
 *    全部发生在 face ≥ 99.4%·W 处；
 *  - 僵尸小步（stop='toolUse'）：预算只够一个小工具调用，**形态上完全清白**，
 *    实测 56/76 贴窗步属此类——本闸门对其天然失明（已知盲区，如实披露，
 *    零伤害识别只有发送前预算算术一条路，见 audit §10 2.3.3 行）。
 *
 * 双闸合取：`stop='length' ∧ (face + out) > 95%·W_eff`。占用率口径（用户
 * 裁定 2026-12-06）：判定时点 = 应答刚回、tool 结果未落盘，此刻窗内真实内容
 * ≡ prompt + 本条应答输出，所以线判据必须算上 `usage.outputTokens`——纯 face
 * 口径会把钳制步 `face ∈ (W−budget, 95%·W]`（out ≥ 5%W 才填得过线）整段漏掉；
 * 钳制情形 `face + out ≡ W` 恒 >95% 线，占用率口径把该漏检带闭合。
 *
 * 越过 95% 线的「模型自打预算」length（`out = budget` 且未被钳）**同样回收**
 * ——这不是误伤：此刻物理占用已 >95%W，下一条请求的 prompt 地板就是 face+out，
 * 本步不回收下一步必撞墙。低占用退化循环（face+out 不过线）仍被排除，这是
 * 排除面的正确落点（原 face-only 定理用它做「钳制 vs 自打预算」消歧，占用率
 * 口径下不再需要——两种成因都该处置，判据回归物理占用）。
 *
 * 护栏（降级而非误伤，语义随占用率口径降级为保守契约）：`5%·W_eff ≥ budget`
 * （或预算未知）时判定降为 'guard-advisory'——只观测不触发。**勿**用窗比例
 * 的绝对值当配置下限：谁把输出预算配到低于 5%·W_eff，本闸门即静默降为观测态，
 * 这是声明的契约而非缺陷。
 *
 * 世界门控在调用方（argp-engine 只在 takeover 形态评估）：off/shadow 是旧世界
 * 字节级复现契约（审查 F5），本模块只提供纯函数，不读 env。
 */

/** 贴墙武装线：face 超过有效窗的此比例才可能判咬合。 */
export const CLAMP_ARMS_RATIO = 0.95

export type ClampGateVerdict =
  /** 双闸合取成立且护栏前提成立：宿主钳制截断坐实，应触发 clamp 回收。 */
  | 'bite'
  /** 双闸合取成立但护栏不等式断裂（5%·W_eff ≥ budget 或预算未知）：只观测。 */
  | 'guard-advisory'
  /** 未合闸或未截断：与钳制回收无关。 */
  | 'no-bite'

export interface ClampGateInput {
  /** 本步停止原因（{@link clampStopReasonOf} 提取）。 */
  stopReason: string | undefined
  /** 本请求真实 prompt 占用（provider usage 口径，同 lastRealPromptTokens）。 */
  faceTokens: number
  /** 本条应答的输出占用（`usage.outputTokens`，reasoning 亦计入；未知/缺失按 0）。 */
  outTokens: number | undefined
  /** §A 有效上下文窗（min(声明, observedCap)；0=未知）。 */
  windowEff: number
  /** agent/request 瀑布观测到的本次请求输出预算（未知=undefined）。 */
  budgetTokens: number | undefined
  /** 2.8.0：宿主 fitOutputCap 实际降额发给适配器的预算；在场且低于声明值时
   *  = 宿主自己承认「这发请求预算没兑现」的实锤，跳过 5%·W 护栏直接 bite。 */
  loweredBudgetTokens?: number | undefined
}

/**
 * 双闸门纯判定。任何一项不满足即不触发；无副作用、无 env 读取，可全表测试。
 * 线判据 = 判定时点的窗内真实占用 `face + out`（钳制 ⇒ ≡ W；见头注口径裁定）。
 * 护栏改判（2.8.0）：低预算保留契约只在「宿主未降额」时适用——宿主已把预算
 * 下调（loweredBudgetTokens < budgetTokens）仍 length 截断，是钳制受害者的直接
 * 实锤，此时 5%·W ≥ budget 的降级会把真 bite 漏掉，故跳过护栏。
 */
export function clampGateVerdict(input: ClampGateInput): ClampGateVerdict {
  const { stopReason, faceTokens, outTokens, windowEff, budgetTokens, loweredBudgetTokens } = input
  if (stopReason !== 'length') return 'no-bite'
  // windowEff ≤ 0（窗未知）时 0.95×W=0 会让任何占用过闸——先挡未知窗。
  if (!(windowEff > 0)) return 'no-bite'
  const occupancy = faceTokens + (typeof outTokens === 'number' && outTokens > 0 ? outTokens : 0)
  if (!(occupancy > CLAMP_ARMS_RATIO * windowEff)) return 'no-bite'
  const loweredProof = typeof loweredBudgetTokens === 'number'
    && loweredBudgetTokens > 0
    && typeof budgetTokens === 'number'
    && loweredBudgetTokens < budgetTokens
  if (loweredProof) return 'bite'
  if (typeof budgetTokens !== 'number' || !(budgetTokens > 0)) return 'guard-advisory'
  if ((1 - CLAMP_ARMS_RATIO) * windowEff >= budgetTokens) return 'guard-advisory'
  return 'bite'
}

/**
 * 从 assistant/message 事件的 message 形里提停止原因。
 * 实测字段位（session.v4 日志 1946/1946 样本）：**只**存在于
 * `message.source.replayState.response.stopReason`，顶层 `stopReason` 恒缺；
 * 保留顶层读取作旧形/其他适配器回兜。replayState 优先（实测权威位）。
 */
export function clampStopReasonOf(message: unknown): string | undefined {
  const m = message as {
    stopReason?: unknown
    source?: { replayState?: { response?: { stopReason?: unknown } } }
  } | undefined
  const fromReplay = m?.source?.replayState?.response?.stopReason
  if (typeof fromReplay === 'string') return fromReplay
  return typeof m?.stopReason === 'string' ? m.stopReason : undefined
}
