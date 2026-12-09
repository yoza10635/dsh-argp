/**
 * 计划接线（B2-3 拆分产物，治理 2026-12-09 §B2 三缝之一：`compactIfNeeded` 族调用面）。
 *
 * 本文件收编原 `argp-engine.ts` 组合根的 `compactIfNeeded`（pressure/overflow 双信号
 * 计划接线：分派快照 → takeover 走 `compactByDispatchPlan` 判据表主权，否则 factor
 * 分发发射）与私有 `compactByDispatch`（§B-2b 接管事务：形态发射 + churn 抑制 +
 * terminal-b6 计数）——2026-12-09 B2-3 搬家批，行为逐字节冻结、零语义改动（本尊为
 * `this`⇒`host` 机械替换 + 去缩进两格，抄本脚本拷贝零转录）。发射/抑制/计数语义
 * 以既有锁面为裁判；组合根只留 override 委托（`this as unknown as CompactPlanHost`
 * 一张契约，循 `ArgpStatusHost`/`LifecycleHost`/`BudgetHost` 窄宿主先例）。
 *
 * 循环 import 规约（ratchet 9 面）：本文件只依赖叶子模块（dispatch/prose-condenser/
 * engine/session-state）与 dsh 包，绝不回指组合根。
 */
import { appendFileSync } from 'node:fs'
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import { planForm, resolveDispatchMode, resolveDispatchShadowLogPath, CHURN_MIN_RELEASE_TOKENS, CHURN_RELEASE_FLOOR_RATIO, type DispatchDecision } from './factor/dispatch.ts'
import { summarySendTokens, summaryMaxTokensOut, type ProseCondenser } from './factor/prose-condenser.ts'
import type { FactorEngine } from './factor/engine.ts'
import type { SessionRuntimeState } from './session-state.js'

/**
 * 计划接线的窄 host 契约：compactIfNeeded 族用到的引擎成员——恒为组合根成员子集，
 * 以 `this as unknown as CompactPlanHost` 结构类型直传，组合根注入链一张契约不变。
 */
export interface CompactPlanHost {
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  yieldedByPreset(session: Session): boolean
  bindSession(session: Session): void
  resolveScaledBudgets(agent: CompactionAgentContext): Promise<{ windowTokens: number; retainTokens: number; declaredKnown: boolean }>
  readonly reserveTokens: number
  measureTokens(session: Session, extraTokens?: number, legacyPlain?: boolean): { contextTokens: number; surfaceTokens: number; source: 'anchored' | 'tokenMeter' | 'config' | 'chars' }
  effectiveWindowFor(session: Session): number
  b6RiskSummary(session: Session): { declaredWindow: number; nonPrunableTokens: number; ratioPct: number; warn: boolean }
  prose: ProseCondenser
  liveCharsPerToken(session: Session): number
  factor: FactorEngine
  stateOf(session: Session): SessionRuntimeState
  nativePruneToolResults(session: Session): { pruned: number; charsRemoved: number }
  refreshFactorNoteSafe(agent: CompactionAgentContext): Promise<void>
  /**
   * 接管事务臂（§B-2b）：调用点保持原 `this.compactByDispatch(…)` 形——类侧委托
   * `compactByDispatchPlan`，测试实例 patch（dispatch-takeover 形态注入钩）语义不变。
   */
  compactByDispatch(
    agent: CompactionAgentContext,
    session: Session,
    decision: DispatchDecision,
    windowTokens: number,
    retainTokens: number,
    incomingTokens: number,
    signal: AbortSignal,
  ): Promise<CompactionResult | null>
}

export async function compactIfNeededPlan(
  host: CompactPlanHost,
  agent: CompactionAgentContext,
  trigger: CompactionTrigger,
  signal: AbortSignal,
  /** 本步已 claim 未落盘的 user 消息估值（轮初专用；其余调用点省略）。 */
  incomingTokens = 0,
): Promise<CompactionResult | null> {
  const session = agent.session
  if (signal.aborted) return null // 进入即已取消：不动 surface，调用方各自的 aborted 分支接管
  // 让位谓词在此调用点兜住全部经本函数的事务发射：pre-step 三通道之外，
  // 400 overflow 恢复（'context-overflow'）也经此——skip/外来闩会话返回 null 后，
  // 调用方按 replaceGeneration 未变走 next()，不重试（overflow 传递覆盖，无独立旁路）。
  if (host.yieldedByPreset(session)) return null
  host.bindSession(session) // A7（问题 3）：compactIfNeeded 也走统一绑定（含账目懒重建）
  const { windowTokens, retainTokens, declaredKnown } = await host.resolveScaledBudgets(agent)
  // D2（beta.1 评审）：上面这个 await 的窗口内，其他会话的 pre-step 可能已把焦点桶
  // （host.rt）换装——恢复后必须先回绑本会话再继续，否则 measureTokens 的锚点
  // 等 getter 层字段全部落到别人的桶（多会话串台）。回绑幂等（焦点未动即早退）。
  host.bindSession(session)
  signal.throwIfAborted() // 取消优先于任何事务写点（错误分类：abort 不属于可重试类别）
  const thresholdTokens = windowTokens - host.reserveTokens
  // thresholdTokens 只用于压力口径的早退；context-overflow 是 provider 已确认超窗，
  // reserve 再大也必须尝试事务（否则 400 恢复被静默禁用，请求原样失败）。
  if (thresholdTokens <= 0 && trigger !== 'context-overflow') {
    host.log.info('[argp-engine] pressure check: reserveTokens exceeds windowTokens, skip')
    return null
  }
  let measurement = host.measureTokens(session, incomingTokens)
  // §B 分派（ARGP_FACTOR_DISPATCH=1 影子 / =2 接管）：只读采快照 → 纯函数定形态。
  // shadow 只记日志不改发射；takeover 按形态走 compactByDispatch（判据表主权）。
  const dispatchMode = resolveDispatchMode()
  let dispatchDecision: DispatchDecision | null = null
  if (dispatchMode !== 'off' && (trigger === 'context-overflow' || declaredKnown)) {
    try {
      const wEff = host.effectiveWindowFor(session)
      const b6 = host.b6RiskSummary(session)
      // 'exclude'：宿主再注入三件套不计散文（假量）。takeover 事务开头有结构去重
      // （dedupeReinjected），旧副本回收通道在接管形态下已闭合。
      // 口径注记（审查 F5）：shadow 世界照此 'exclude' 采快照，但其实际发射走旧双闸
      // （hrMode='prose'）——影子行的散文量与旧世界发射口径有系统性小偏差，仅记录面、
      // 不改发射；影子审计比数时按此折价。
      // 三桶合并扫描（§1.2）：total=旧 proseStats 口径字节不变；aged=span 实际可驱逐。
      const pst = host.prose.scanProseBuckets(session, 'exclude')
      const cpt = Math.max(1, host.liveCharsPerToken(session))
      const proseTok = Math.ceil(pst.totalChars / cpt)
      const sendTok = summarySendTokens(wEff)
      const cTok = measurement.contextTokens
      const snapshot = {
        trigger, contextTokens: cTok, retainTokens, windowEff: wEff,
        floorTokens: b6.nonPrunableTokens, prunableTokens: Math.max(0, cTok - b6.nonPrunableTokens),
        condensableProseTokens: proseTok, summarySendTokens: sendTok,
        condensableProseAgedTokens: Math.ceil(pst.agedChars / cpt),
        toolFaceTokens: Math.ceil(pst.toolFaceChars / cpt),
      }
      dispatchDecision = planForm(snapshot)
      const record = { t: Date.now(), mode: dispatchMode, ...snapshot, form: dispatchDecision.form, reason: dispatchDecision.reason, outBudget: dispatchDecision.outBudget }
      host.log.info('[argp-dispatch] ' + JSON.stringify(record))
      const dispatchLogPath = resolveDispatchShadowLogPath()
      if (dispatchLogPath !== undefined) {
        try { appendFileSync(dispatchLogPath, JSON.stringify(record) + '\n') } catch { /* 落盘失败不改变任何发射 */ }
      }
    } catch (e) {
      const msg = e instanceof Error ? (e.stack ?? e.message) : String(e)
      host.log.warn('[argp-dispatch] 分派决策异常（不影响发射）：' + msg)
      const failPath = resolveDispatchShadowLogPath()
      if (failPath !== undefined) {
        try { appendFileSync(failPath, JSON.stringify({ t: Date.now(), mode: dispatchMode, form: 'decision-failed', reason: msg.split('\n')[0] }) + '\n') } catch { /* 落盘失败不改变任何发射 */ }
      }
      dispatchDecision = null
    }
  }
  if (dispatchMode === 'takeover') {
    // dispatchDecision 非 null 已蕴含进入条件（overflow 或 declaredKnown）。
    // 主权闭环：决策缺失（快照异常/window 未知）不得落回旧双闸——旧闸 condense 是
    // legacy transcript 形（缓存不友好、绕过判据主权、G2 不可见，g5-focus 实锤漏道）；
    // 兜底形 = prune-only 0-LLM 求生剪（dedup+组剪，LLM 杠杆在无决策时禁用）。
      return await host.compactByDispatch(agent, session,
      dispatchDecision ?? { form: 'prune-only', reason: 'takeover 兜底：分派决策缺失（快照异常或窗口未知），禁用 LLM 通路' },
      windowTokens, retainTokens, incomingTokens, signal)
  }
  // ── factor 分发（P6-④ 触发收敛后口径）：本方法只被两信号驱进
  // （手动 compactNow / request-error 钩子的 context-overflow）——pre-step 估算驱动已
  // 退役（factorPressure 仅存于 ARGP_FACTOR_PRESSURE=1 逃生口）。事务内动作序：
  // A+R 组剪（0-LLM，整组归零；deficit = 真实口径 − retain）→ 原生 pruner 二次收紧
  // 剩余大 R（0-LLM，head/middle/tail；焦点/open 轮里组剪动不了的 read）→ 散文浓缩
  // （(sys+散文)÷声明窗 > 50% 才动，one-shot 原生式，factor 臂唯一 LLM 摘要通路）→
  // 词表 note 事务收尾（P6-② 违规点整改：note 变化时机 = 压缩时机）。
  if (trigger === 'context-overflow' || declaredKnown) {
    // 2026-11-14 用户裁定：先组剪、后 pruner。反序（pruner 先切）会把大 R 变成派生
    // 克隆，组剪随后按 root 建账认不到克隆，整组反而驱逐不了，留下永久配重。
    let pruned: CompactionResult | null = null
    const deficit = measurement.contextTokens - retainTokens
    if (deficit > 0) {
      // Issue5：deficit→chars 按 live 面样本混合密度（CJK 重的面同额 token 只需更少字符）
      // 包二 A1：W_eff 透传 ⇒ 焦点名额按 δ·W_eff 预算收缩（窗未知才回退固化 N）。
      pruned = host.factor.compactIfNeeded(session, Math.floor(deficit * host.liveCharsPerToken(session)),
        { windowEffTokens: host.effectiveWindowFor(session) })
    }
    let native = { pruned: 0, charsRemoved: 0 }
    if (trigger === 'context-overflow' || measurement.contextTokens > retainTokens) {
      native = host.nativePruneToolResults(session)
    }
    if (native.pruned > 0) {
      host.log.info('[argp-factor] 同笔压缩：组剪目标 ' + Math.max(0, deficit) + ' tok → native pruner 二次收紧 '
        + native.pruned + ' 枚 / ' + native.charsRemoved + ' chars')
    }
    let proseResult: CompactionResult | null = null
    // §9.36 闸二（ctx ≥ windowRatio×声明窗）契约="由调用点保证"：overflow 天然满足
    // （provider 已拒收）；'pressure' 现由 §9.37 出口闸驱进且线可低至任意 >0（设置
    // 压缩阈值比例线；占用率线=W_eff 时补检天然成立，2.3.3）——闸二必须在此补检，
    // LLM 浓缩链不得被自动通路提前触达（审查 F2；手动 compactNow 免闸二不受影响）。
    const proseGateOk = trigger === 'context-overflow' || measurement.contextTokens >= windowTokens
    if (declaredKnown && proseGateOk) {
      try {
        proseResult = await host.prose.condense(session, agent.options, windowTokens, signal, host.effectiveWindowFor(session))
      } catch (e) {
        host.log.warn('[argp-factor-prose] 散文浓缩异常（本轮不处置）：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    // note 只在**真有事务**时刷新：空转（无可剪面且无可浓缩段）也 replace note 会
    // 让 surface.replaceGeneration 增长——400 恢复钩子会把它误判成"已减量"而重发
    // 同一超窗请求（并且违背 note 变化时机=压缩时机的前缀纪律）。
    if (proseResult !== null || pruned !== null) await host.refreshFactorNoteSafe(agent)
    return proseResult ?? pruned
  }
  return null
}

/**
 * §B-2b 接管事务（ARGP_FACTOR_DISPATCH=2）：按分派形态发射，双闸主权在判据表。
 * 公共前缀：结构去重（宿主再注入旧副本回收，0-LLM）。形态语义：
 *  - prune-only → 组剪 + native 收紧，**不调**浓缩链；
 *  - summarize-then-prune → 先浓缩（dispatchApproved + 分派器输出预算）→ **复测**，
 *    仍有 deficit 才补组剪（§B 定稿：复测判据，不凭决策时的旧 deficit）；
 *  - summarize-only → 只浓缩；
 *  - terminal-b6 → 会话级连续计数：≥3 轮不空转（去重 + 上报，不再组剪），
 *    否则降级求生组剪（能减一点是一点）；
 *  - none → 如实上报（below-retain 不该进到这里 / stop+report）。
 * note 刷新沿用现不变量：有真事务才刷（空转不动 surface）。
 */
export async function compactByDispatchPlan(
  host: CompactPlanHost,
  agent: CompactionAgentContext,
  session: Session,
  decision: DispatchDecision,
  windowTokens: number,
  retainTokens: number,
  /** 本步已 claim 未落盘的 user 消息估值——必须与出口闸/进入判据**同口径**计入，
   *  否则每笔事务系统性欠剪「本轮启动量」一档（工具域实锤：残留高一档 → 出口闸
   *  再触发 → 入账笔数与累计驱逐翻倍，read 35→27）。 */
  incomingTokens: number,
  signal: AbortSignal,
): Promise<CompactionResult | null> {
  // §G 排序：摘要形态必须**先发 LLM**（P 还是热前缀，逐字节复用缓存），dedup/组剪
  // 等 surface 变更一律排在其后；其余形态 dedup 照旧打头。
  const isSummarize = decision.form === 'summarize-only' || decision.form === 'summarize-then-prune'
  let dedup: CompactionResult | null = isSummarize ? null : host.factor.dedupeReinjected(session)
  signal.throwIfAborted()
  let pruned: CompactionResult | null = dedup
  let proseResult: CompactionResult | null = null
  const st = host.stateOf(session)
  const doGroupPrune = (): CompactionResult | null => {
    // 复测口径：浓缩/去重后 surface 已变，deficit 用当前测量重算（含 incomingTokens）。
    const deficit = host.measureTokens(session, incomingTokens).contextTokens - retainTokens
    let r: CompactionResult | null = null
    // 包二 A1：W_eff 透传（复测口径下 surface 已变，名额按当前窗重折）。
    if (deficit > 0) r = host.factor.compactIfNeeded(session, Math.floor(deficit * host.liveCharsPerToken(session)),
      { windowEffTokens: host.effectiveWindowFor(session) })
    host.nativePruneToolResults(session)
    return r
  }
  switch (decision.form) {
    case 'terminal-b6': {
      st.b6Streak += 1
      if (st.b6Streak >= 3) {
        host.log.warn('[argp-dispatch] terminal-b6 连续 ' + st.b6Streak + ' 轮：不空转（仅去重+上报）：' + decision.reason)
        if (dedup !== null) await host.refreshFactorNoteSafe(agent)
        return dedup
      }
      host.log.warn('[argp-dispatch] terminal-b6（第 ' + st.b6Streak + ' 轮）：降级求生组剪：' + decision.reason)
      pruned = doGroupPrune() ?? dedup
      break
    }
    case 'summarize-only':
    case 'summarize-then-prune': {
      st.b6Streak = 0
      try {
        proseResult = await host.prose.condense(session, agent.options, windowTokens, signal,
          host.effectiveWindowFor(session),
          { approved: true, maxOutputTokens: decision.outBudget ?? summaryMaxTokensOut(host.effectiveWindowFor(session)) })
      } catch (e) {
        if (signal.aborted) throw e
        host.log.warn('[argp-dispatch] 散文浓缩异常（本轮不处置）：' + (e instanceof Error ? e.message : String(e)))
      }
      signal.throwIfAborted()
      host.bindSession(session) // D2：condense await 窗口内焦点可能换装——回绑再写 surface
      dedup = host.factor.dedupeReinjected(session) // 摘要请求已发出，surface 现在可以动了
      // §F：只有摘要**真的重建了面**才作废 churn 旧账。proseResult=null（barrier 断供/
      // 散点不发射/浓缩异常）⇒ surface 未动，此处清账会让断供轮每轮抹掉 §F 账、
      // g2 型浅剪连发复活（2.2.x 设计稿 §1.2 附带修复）。
      if (proseResult !== null) {
        st.lastPruneRelease = -1
        st.lastPruneEntryCtx = 0
      }
      pruned = (decision.form === 'summarize-then-prune' ? doGroupPrune() : null) ?? dedup
      break
    }
    case 'prune-only': {
      st.b6Streak = 0
      // §F 最小 churn 保护（两因子，缺一不可）：上一次 prune-only 事务**实际释放**
      // < 地板（事务无效——g2 实锤：26-29K 同一面 11 连发、bill 416K）∧ 本次入场
      // 相对上次处置点无 ≥地板 的增长（没有新可剪面进来）。健康锯齿（focus 求生剪
      // 每次释放 ~14K）第一因子即不成立，不受影响；结构去重照发（防再注入累积）。
      const churnFloor = Math.max(CHURN_MIN_RELEASE_TOKENS, Math.round(CHURN_RELEASE_FLOOR_RATIO * host.effectiveWindowFor(session)))
      const ctxBefore = host.measureTokens(session, incomingTokens).contextTokens
      if (st.lastPruneRelease >= 0 && st.lastPruneRelease < churnFloor
        && st.lastPruneEntryCtx > 0 && ctxBefore - st.lastPruneEntryCtx < churnFloor) {
        host.log.warn('[argp-dispatch] churn 抑制：上次 prune-only 仅释放 ' + st.lastPruneRelease +
          ' tok 且入场无新面（' + st.lastPruneEntryCtx + '→' + ctxBefore + '，地板 ' + churnFloor + '），本轮跳过组剪：' + decision.reason)
        st.lastPruneEntryCtx = ctxBefore
        pruned = dedup
        break
      }
      host.log.info('[argp-dispatch] prune-only：' + decision.reason)
      pruned = doGroupPrune() ?? dedup
      if (pruned !== null) {
        st.lastPruneRelease = ctxBefore - host.measureTokens(session, incomingTokens).contextTokens
        st.lastPruneEntryCtx = ctxBefore
      }
      break
    }
    default: {
      // 'none'（below-retain / stop+report）与不可达形态的防御出口：不动作，只上报。
      st.b6Streak = decision.form === 'none' && decision.reason.includes('无需压缩') ? 0 : st.b6Streak
      if (decision.reason.includes('停止并上报') || decision.form === 'prune-then-summarize') {
        host.log.warn('[argp-dispatch] stop+report：' + decision.reason)
      }
      pruned = dedup
    }
  }
  if (proseResult !== null || pruned !== null) await host.refreshFactorNoteSafe(agent)
  return proseResult ?? pruned
}
