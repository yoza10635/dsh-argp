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
 * 双闸合取：`stop='length' ∧ face > 95%·W_eff`。95% 线的数学性质（定理，
 * 依赖护栏不等式）：`5%·W_eff < budget` 成立时，95% 线以上的 length **必然**
 * 出自宿主钳制——face > 95%W ⇒ 预算 = W−face < 5%W < budget ⇒ 必被钳 ⇒
 * `face + out ≡ W`。因此不需要 usage 加法，占位线自动完成「钳制截断 vs
 * 模型自打预算」的消歧（后者 = 退化循环，不该由本闸门处置）。
 *
 * 护栏（降级而非误伤）：`5%·W_eff ≥ budget`（或预算未知）时定理前提断裂，
 * 判定降为 'guard-advisory'——只观测不触发。**勿**用窗比例的绝对值当配置
 * 下限：谁把输出预算配到低于 5%·W_eff，本闸门即静默降为观测态，这是声明的
 * 契约而非缺陷。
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
  /** 本请求真实占用（provider usage 口径，同 lastRealPromptTokens）。 */
  faceTokens: number
  /** §A 有效上下文窗（min(声明, observedCap)；0=未知）。 */
  windowEff: number
  /** agent/request 瀑布观测到的本次请求输出预算（未知=undefined）。 */
  budgetTokens: number | undefined
}

/**
 * 双闸门纯判定。任何一项不满足即不触发；无副作用、无 env 读取，可全表测试。
 */
export function clampGateVerdict(input: ClampGateInput): ClampGateVerdict {
  const { stopReason, faceTokens, windowEff, budgetTokens } = input
  if (stopReason !== 'length') return 'no-bite'
  // windowEff ≤ 0（窗未知）时 0.95×W=0 会让任何 face>0 过闸——先挡未知窗。
  if (!(windowEff > 0) || !(faceTokens > CLAMP_ARMS_RATIO * windowEff)) return 'no-bite'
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
