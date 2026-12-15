/**
 * max-tokens 撞墙触发臂（TRG-21，2026-12-15）。
 *
 * 病灶（session-02f9754a 实锤，2026-12-15）：声明窗 > 真实容量且端点**以 200 静默
 * 截断代 400** 时，四层防线全部哑火——出口闸/剪后硬拒/钳制咬合双闸都锚在
 * W_eff=min(声明, observedCap) 上，声明虚高把线推到够不着处；400 兜底网等的是
 * 拒收报文，静默截断不给。唯一显形的信号是宿主自己打的横幅：
 * `turn/end ∧ reason.kind='max-tokens'`（宿主 turn-max-tokens.ts 同款判据，
 * @dsh-v0.3.0-rc.2 历史形），宿主端仅提示「发送『继续』」人工续写、零自动处置。
 * 本臂把同一识别直接用于触发溢出回收（动作档裁定 2026-12-15），拦截人工绕行。
 *
 * 三形消歧（同一 turn/end 信号下的三种成因，判据全在 usage 锚点上）：
 *  - 钳制形：`face + out > 95%·W_eff` ⇒ TRG-3 钳制双闸管辖（assistant/message
 *    时刻同锚点同线已判），本臂**不抢**——回收事务同枚即可，重复触发零增益；
 *  - 自预算形：`out ≡ 声明输出预算`（容差 1 token，stop token 计数差）⇒ 模型
 *    自己写满请求预算，物理占用可能很低，回收无益——**永不触发**（误伤即
 *    拿小预算正常干活的用户每轮白挨一刀剪枝）；
 *  - 声明失真形：max-tokens ∧ out ≢ 预算 ∧ 占用不过 95% 线 ⇒ 端点按**我们
 *    看不见的真实上限**掐的（02f9754a 形：out≡262144−face，恰为 gateway
 *    max_model_len，声明 1M 纯属虚构）⇒ 单发回收（闩+下一 pre-step 消费，
 *    与 clampLatch 同纪律：事件驱动非重试循环、消费即清、不占 overflowRetries）。
 *
 * 保守面（已裁边界，2026-12-15）：
 *  - 预算未知 ⇒ `budget-unknown`：自预算形无从排除，只观测不闩（guard-advisory
 *    同族语义）；
 *  - 本轮无新鲜 usage 锚（turn/end 的 seq 未越过 lastRealAnchorSeq）⇒
 *    `no-anchor`：拿旧锚判形是拿上一轮的数据猜本轮，只观测；
 *  - plateau 降档的样本面只收 `clamp-owned ∪ distortion`（上下文墙候选），
 *    自预算/预算未知不采样本——自预算平台是输出预算墙不是上下文墙，降档
 *    W_eff 会把窗钉死在输出预算上（误伤面）。
 *
 * plateau 降档（TRG-21 双轨之二，保守坐实）：跨轮 ≥2 枚 max-tokens 占用样本
 * 落在 ±2% 带内 ⇒ 该占用即真实容量下界的实证 ⇒ `observedCap := min(声明,
 * plateau)` 走 §A 通道（observedContextWindows 更小者胜）⇒ effectiveWindowFor
 * 的四个读点（出口闸线/剪后硬拒/钳制线/预算投影）自动换锚。残余风险如实
 * 披露：稳定 face + out≡端点缺省输出上限的形也会被坐实，届时 W_eff 钉在
 * face+缺省上限上——回收仍受 prune 守卫约束（churn 抑制/减不足），且 §A
 * 学习本就无回抬通道（与 400 报文学习同一存续期），不比既有学习面更险。
 *
 * 世界门控在调用方（同 clamp-gate：接管为唯一世界）；本模块只提供纯函数，
 * 不读 env、不碰事件形状——turn/end 的形状提取与闩写全在挂载层。
 */

import { CLAMP_ARMS_RATIO } from './clamp-gate.js'

/** plateau 坐实容差：相邻两枚 max-tokens 占用样本相对差 ≤2% 视为同一堵墙。 */
export const MAX_TOKENS_PLATEAU_TOLERANCE = 0.02

export type MaxTokensVerdict =
  /** 本轮无新鲜 usage 锚：seq 未越过 lastRealAnchorSeq，只观测。 */
  | 'no-anchor'
  /** 占用已过 95%·W_eff 线：钳制双闸（TRG-3）管辖，本臂不抢。 */
  | 'clamp-owned'
  /** 自预算形：out ≡ 声明输出预算（容差 1），模型自打满，永不触发。 */
  | 'self-budget'
  /** 预算未知：自预算形无从排除，保守只观测（guard-advisory 同族）。 */
  | 'budget-unknown'
  /** 声明失真形：max-tokens ∧ out ≢ 预算 ∧ 占用不过线 ⇒ 单发回收。 */
  | 'distortion'

export interface MaxTokensArmInput {
  /** turn/end 的 seq 严格大于 lastRealAnchorSeq（本轮应答的锚是新的）。 */
  anchorFresh: boolean
  /** 本请求真实 prompt 占用（lastRealPromptTokens 同口径）。 */
  faceTokens: number
  /** 本条应答输出占用（lastRealOutTokens；未知/非正按 0）。 */
  outTokens: number | undefined
  /** §A 有效上下文窗（min(声明, observedCap)；0=未知——未知不判钳制形）。 */
  windowEff: number
  /** agent/request 瀑布观测到的声明输出预算（未知=undefined）。 */
  budgetTokens: number | undefined
}

/**
 * 三形消歧纯判定。任何保守支路都不闩；无副作用、无 env 读取，可全表测试。
 * 钳制线复用 CLAMP_ARMS_RATIO（95%）——两臂同线是**管辖分界**而非巧合：
 * 过线样本在 assistant/message 时刻已被钳制闸评估，本臂再判也只是复读，
 * 抢着置闩只会让同锚点发两枚回收。
 */
export function maxTokensArmVerdict(input: MaxTokensArmInput): MaxTokensVerdict {
  if (!input.anchorFresh) return 'no-anchor'
  const out = typeof input.outTokens === 'number' && input.outTokens > 0 ? input.outTokens : 0
  const occupancy = input.faceTokens + out
  // windowEff ≤ 0（窗未知）时 0.95×W=0 会让任何占用过线——未知窗不判钳制形
  //（clamp-gate 同纪律），失真形判定本就不依赖窗。
  if (input.windowEff > 0 && occupancy > CLAMP_ARMS_RATIO * input.windowEff) return 'clamp-owned'
  const budget = input.budgetTokens
  if (typeof budget !== 'number' || !(budget > 0)) return 'budget-unknown'
  // 容差 1 token：provider 把 stop token 计入 output 时 out = budget+1 亦属自预算。
  if (out >= budget - 1) return 'self-budget'
  return 'distortion'
}

/**
 * plateau 坐实纯判据：与上一枚样本的相对差 ≤ 容差。prev 缺席（首轮）或
 * 样本非正 ⇒ 不坐实。样本值 = 截断时刻占用 `face + out`，是真实容量的
 * **下界**（应答填到那里才被掐），降档用它只会把线提前、不会放宽。
 */
export function maxTokensPlateauMatch(prevSample: number | undefined, sample: number): boolean {
  if (typeof prevSample !== 'number' || !(prevSample > 0) || !(sample > 0)) return false
  return Math.abs(sample - prevSample) <= MAX_TOKENS_PLATEAU_TOLERANCE * prevSample
}
