/**
 * ARGP 预算/度量模块：比例预算纯函数（scaleBudgets）+ token-meter 获取
 * （acquireTokenMeter）+ surface 可见字符（visibleChars）+ 预算解析
 * （resolveScaledBudgets）+ token 测量（measureTokens）。
 * scaleBudgets / visibleChars / acquireTokenMeter 为纯函数（无 host）。
 *
 * 循环 import 规避：本模块**不** import hub 运行时。需要读/写引擎可变字段的函数
 * （resolveScaledBudgets / measureTokens）接收窄接口 {@link BudgetHost} 而非具体
 * class；hub 的 class 以 `this as unknown as BudgetHost` 传入（编译期断言，运行时
 * 即真实实例，私有字段经 host 类型可读写/重赋值）。依赖方向：hub → budget（单向）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type { CompactionAgentContext } from '@deepseek-ai/dsh-compaction'
import { DEFAULT_WINDOW_TOKENS, DEFAULT_RETAIN_TOKENS, DEFAULT_WINDOW_RATIO, DEFAULT_RETAIN_RATIO } from './constants.js'
import { countCjkChars, estTokensFromStats } from './cjk.js'
import { eventText } from './log-access.js'

/** 比例预算纯函数：window = ctx × windowRatio；retain = window × retainRatio（缺省回退）。导出供测试。 */
export function scaleBudgets(
  contextWindow: number | undefined,
  opts: { windowRatio?: number; retainRatio?: number; explicitWindow?: number; explicitRetain?: number; fallbackWindow?: number; fallbackRetain?: number; reserveTokens?: number },
): { windowTokens: number; retainTokens: number } {
  const windowRatio = opts.windowRatio ?? DEFAULT_WINDOW_RATIO
  const retainRatio = opts.retainRatio ?? DEFAULT_RETAIN_RATIO
  const reserve = opts.reserveTokens ?? 0
  if (opts.explicitWindow !== undefined && opts.explicitRetain !== undefined) {
    return { windowTokens: opts.explicitWindow, retainTokens: capRetain(opts.explicitRetain, opts.explicitWindow, reserve) }
  }
  if (contextWindow === undefined || contextWindow <= 0) {
    const fbW = opts.fallbackWindow ?? DEFAULT_WINDOW_TOKENS
    return { windowTokens: fbW, retainTokens: capRetain(opts.fallbackRetain ?? DEFAULT_RETAIN_TOKENS, fbW, reserve) }
  }
  const windowTokens = opts.explicitWindow ?? Math.floor(contextWindow * windowRatio)
  const retainTokens = opts.explicitRetain !== undefined
    ? capRetain(opts.explicitRetain, windowTokens, reserve)
    : Math.min(Math.floor(windowTokens * retainRatio), capRetain(windowTokens, windowTokens, reserve))
  return { windowTokens, retainTokens }
}

/**
 * retain 绝对上界：`min(目标, windowTokens − reserve − headroom)`。
 *
 * 病灶：retain 一直只是**比例目标**（windowTokens × retainRatio），与"塞进真实窗口还剩
 * 多少余量"无关——窗口小 / reserve 大 / 输出预算（maxTokens）大的部署上，按 0.2 比例
 * 保留的量可能根本放不进窗口（Qwen 实测 82% 压缩率失真的根因之一：压完了仍然超）。
 * headroom 固定取 windowTokens 的 10%（输出与组装误差的安全垫；宿主 compaction-basic
 * 同式：retain ≤ context − maxTokens − reserve）。floor 0：极端小窗口时上界可为负，
 * 调用方按 ≤0 视为"无保留空间"处理（图剪降级链会自然走 force/fail）。
 */
export function capRetain(retainTokens: number, windowTokens: number, reserveTokens: number): number {
  const headroom = Math.floor(windowTokens * 0.1)
  const ceiling = windowTokens - reserveTokens - headroom
  if (ceiling <= 0) return 0
  return Math.max(0, Math.min(retainTokens, ceiling))
}

/** dsh token-meter 服务的最小结构（measure 返回 total/surface token）。 */
export interface TokenMeter { measure(session: Session): { totalTokens: number; surfaceTokens: number } }

/**
 * 从 ctx 获取 dsh token-meter 服务（构造期；缺失时 undefined）。
 * 原 constructor 内联 try/catch 段提升为纯函数：tokenMeter 不作为 required inject
 * （避免测试/最小化组合缺少该服务时构造失败），运行时尝试从 ctx 获取；真会话中
 * dsh-token-meter 已挂载即可使用。
 */
export function acquireTokenMeter(ctx: Context): TokenMeter | undefined {
  try {
    return (ctx as any).tokenMeter ?? (ctx as any).get?.('tokenMeter')
  } catch {
    return undefined
  }
}

/** surface 可见字符总量（与 spike 4 同基准）。原 class 私有方法，纯函数（无 this）。 */
export function visibleChars(session: Session): number {
  let total = 0
  for (const seq of session.surface.nodes) total += eventText(session, seq).length
  return total
}

/**
 * surface 可见字符统计对（Issue5）：total + 白名单 CJK 计数。
 * 加权 token 估算的 surface 侧入口；与 visibleChars 同遍历形状（单趟）。
 */
export function visibleCharStats(session: Session): { chars: number; cjk: number } {
  let total = 0
  let cjk = 0
  for (const seq of session.surface.nodes) {
    const t = eventText(session, seq)
    total += t.length
    cjk += countCjkChars(t)
  }
  return { chars: total, cjk }
}

/**
 * live surface 样本混合密度（Issue5）：token→chars 反向换算用
 * （deficit→chars、recall 预算、浓缩闸一容量线）。混合密度 = chars/estTokens，
 * 非 CJK-only 样本精确回 3.5（等价锁）；空 surface 回退常数密度。
 */
export function liveBlendCharsPerToken(session: Session, fallback: number): number {
  const s = visibleCharStats(session)
  // 空 surface 与非 CJK 样本走常数回退：非 CJK 路径逐字等价锁（chars/(chars/3.5)
  // 在浮点上不保证精确回 3.5，边界 floor 会抖 1——显式短路）。
  if (s.chars === 0 || s.cjk === 0) return fallback
  return s.chars / estTokensFromStats(s.chars, s.cjk)
}

/**
 * 预算/度量模块函数访问引擎状态所需的窄接口。
 * 仅列出 resolveScaledBudgets / measureTokens 实际读写的字段；
 * hub 的 ArgpEngine 以 `this as unknown as BudgetHost` 满足它。
 * windowRatio/retainRatio/charsPerToken 在 class 上是 getter——经 host 读取时
 * getter 以真实实例为 this 调用，语义与 this.windowRatio 完全一致。
 */
export interface BudgetHost {
  explicitWindowTokens: boolean
  windowTokens: number
  explicitRetainTokens: boolean
  retainTokens: number
  reserveTokens: number
  declaredContextWindows: WeakMap<Session, number>
  /** §A observedCap：从数字型 400 学到的真实上限（未学到 ⇒ undefined，不封顶）。 */
  observedContextWindow?: (session: Session) => number | undefined
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }
  windowRatio: number
  retainRatio: number
  /** 会话分桶访问（D2，beta.1 评审）：resolvedWindowTokens / usage 锚点都落到
   *  **调用方会话**的桶——await 探测窗口内焦点桶可能已被其他会话换装，经 host 字段
   *  读/写会串台（/argp 曾用焦点锚点测非焦点会话）。 */
  stateOf: (session: Session) => { resolvedWindowTokens: number; lastRealAnchorSeq: number; lastRealPromptTokens: number; lastRealOutTokens: number }
  charsPerToken: number
  tokenMeter: TokenMeter | undefined
  tokenMeterFn?: (session: Session) => { contextTokens: number; surfaceTokens: number }
  ctx: Context
}

/**
 * 预算解析：显式配置用显式值；否则从适配器声明的 contextWindow 按比例推导——
 *  windowTokens = contextWindow × windowRatio（默认 0.8），retainTokens = windowTokens × retainRatio（默认 0.2）。
 *  上下文容量由其他插件（模型适配器声明）决定，本引擎不硬编码。
 *  解析顺序：1) session.requestContext()（request/context 事件，真会话最可靠）；
 *           2) llm.resolveModelInfo(provider, model)；3) 静态默认值。
 *
 * 原 class 私有方法；this.x → host.x（resolvedWindowTokens 经 host 重赋值落到真实字段）。
 */
export async function resolveScaledBudgets(
  host: BudgetHost,
  agent: CompactionAgentContext,
): Promise<{ windowTokens: number; retainTokens: number; declaredKnown: boolean }> {
  const explicitWindow = host.explicitWindowTokens ? host.windowTokens : undefined
  const explicitRetain = host.explicitRetainTokens ? host.retainTokens : undefined
  let contextWindow: number | undefined
  // 1) 真会话中 request/context 事件会写入 session.requestContext()，优先读取。
  try {
    const reqCtx = (agent.session as unknown as { requestContext?: () => { contextWindow?: number } | undefined }).requestContext?.()
    if (reqCtx?.contextWindow !== undefined && reqCtx.contextWindow > 0) {
      contextWindow = reqCtx.contextWindow
    }
  } catch {
    contextWindow = undefined
  }
  // 1.5) 声明窗口缓存（request/context 事件的 WeakMap 副本）：覆盖 requestContext()
  // 尚未落账但事件已流经的时序（pre-step 检查早于首个请求的落账窗口）。
  if (contextWindow === undefined) {
    const cached = host.declaredContextWindows.get(agent.session)
    if (cached !== undefined && cached > 0) contextWindow = cached
  }
  // 2) fallback 到 llm.resolveModelInfo（旧路径/测试路径）。
  if (contextWindow === undefined) {
    try {
      const provider = agent.options?.provider
      const model = agent.options?.model
      const llm = host.ctx.get('llm') as
        | { resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ context?: { contextWindow?: number } }> }
        | undefined
      if (llm?.resolveModelInfo !== undefined && provider !== undefined && model !== undefined) {
        // P1.3（2026-09-21）：旧代码用 new AbortController().signal 但该 controller 从未被
        // abort——LLM 服务挂起时这个 await 无限阻塞 pre-step（外层 try/catch 只对 rejection
        // 生效，对 hang 无效）。5s 超时把 hang 转成 rejection，落入既有 contextWindow=
        // undefined 降级（declaredKnown=false 路径，宁缺勿错）。
        const ac = new AbortController()
        const t = setTimeout(() => ac.abort(), 5000)
        try {
          const info = await llm.resolveModelInfo(provider, model, ac.signal)
          contextWindow = info.context?.contextWindow
        } finally {
          clearTimeout(t)
        }
      }
    } catch {
      contextWindow = undefined
    }
  }
  // 3) 声明值完全未知（新会话首个 pre-step，且探测路径不可信/缺失）：标记
  // declaredKnown=false，宁缺勿错——物理窗口口径（llama.cpp n_ctx）会让阈值放大
  // 7×+，形同禁用。显式配置 windowTokens 的场景不依赖声明值，不受影响。
  const declaredKnown = explicitWindow !== undefined
    || (contextWindow !== undefined && contextWindow > 0)
  // 解析出的声明窗回填会话缓存：散文输出预算 / 出口闸 / 日志都读同一个 WeakMap。
  // 只靠活 request/context 写入会在 resolveModelInfo / requestContext 路径上留空档
  // （小窗模型拿到 20480 常数输出预算）。
  if (contextWindow !== undefined && contextWindow > 0) {
    host.declaredContextWindows.set(agent.session, contextWindow)
  }
  if (!declaredKnown) {
    host.log.info('[argp-engine] declared contextWindow not yet known; early pressure checks will skip until the first request/context lands')
  }
  // §A：用有效窗喂预算比例——真实上限 < 声明窗时按真实上限定 trigger/retain，
  // 否则「0.8×声明」这条线在真实上限处永远够不到、压缩不触发（死锁）。
  const observedCap = host.observedContextWindow?.(agent.session)
  const effectiveWindow = observedCap !== undefined && observedCap > 0 && contextWindow !== undefined && contextWindow > 0
    ? Math.min(contextWindow, observedCap)
    : contextWindow
  const scaled = scaleBudgets(effectiveWindow, {
    explicitWindow, explicitRetain,
    windowRatio: host.windowRatio, retainRatio: host.retainRatio,
    fallbackWindow: host.windowTokens, fallbackRetain: host.retainTokens,
    reserveTokens: host.reserveTokens,
  })
  // D2：写入调用方会话的桶（不依赖此刻的焦点——见 BudgetHost.stateOf 注释）。
  host.stateOf(agent.session).resolvedWindowTokens = scaled.windowTokens
  return { ...scaled, declaredKnown }
}

/** 测量当前上下文 token。优先「真实 usage 锚点 + 增量估算」（2026-08-23，
 *  替代 tokenMeter chars/4 低估导致的迟触发/窗口保护失效）；无锚点才回退
 *  dsh tokenMeter / 配置函数 / 字符估算。source 标注估计来源（2026-08-29：
 *  压力日志与实验审计需要区分 anchored 真值路径与启发式回退路径）。
 *  `extraTokens`：本步**已 claim 但尚未落盘**的 user 消息估值。轮初它既不在
 *  surface 里、也不在锚点覆盖范围内，漏掉就等于漏算"这一轮的启动量"——而用户恰恰
 *  常在轮初粘贴大段文本，旧实现轮初估值偏低就是漏了这块。
 *
 * 原 class 私有方法；this.x → host.x。
 *
 * `legacyPlain=true`（ADV-1 裁定 2026-11-17）：估算分量冻结在 1.x 朴素密度
 * （chars/host.charsPerToken，Issue5 加权不生效）——**仅供 ARGP_FACTOR_PRESSURE=1
 * 逃生口**维持「旧世界字节级复现」契约；正常链恒传 false，usage 真值锚点分量两种模式
 * 下都零动。
 */
export function measureTokens(host: BudgetHost, session: Session, extraTokens = 0, legacyPlain = false): { contextTokens: number; surfaceTokens: number; source: 'anchored' | 'tokenMeter' | 'config' | 'chars' } {
  // Issue5：字符估算换 CJK 加权（estTokensFromStats）；非 CJK 输入 = chars/3.5 精确等价。
  const sstats = visibleCharStats(session)
  const surfaceTokens = legacyPlain
    ? Math.ceil(sstats.chars / host.charsPerToken)
    : Math.ceil(estTokensFromStats(sstats.chars, sstats.cjk))
  const st = host.stateOf(session)
  if (st.lastRealAnchorSeq >= 0 && st.lastRealPromptTokens > 0) {
    // 真实锚点（上轮 provider usage）覆盖的是**锚点事件之前**的 prompt；锚点事件
    // 本身（assistant/message）属于下一请求，必须计入——2.3.4 占用率线口径（用户
    // 裁定「usage 就是 prompt+output，或者再加上工具结果的估算」）：
    //  `usage.outputTokens`（含 reasoning）有真值读数时，output 分量直接以真值入账、
    //  锚点事件文本**不再**字符估算（估算会漏 reasoning——可见文本之外的隐形面）；
    //  增量循环相应收窄为 `>`。out 未知（无 outputTokens/非正）回退 `>=` 锚点文本
    //  字符估算，旧行为逐字节原样。legacyPlain（逃生口字节复现契约 2026-11-17）
    //  冻结本改进：估算分量与 out 真值都不生效，两种模式的旧路径逐字保留。
    // 增量通常远小于全量，估算偏差只作用于增量 → 总误差从 ±30% 降到几个百分点。
    // 已知局限（保守或单步窗口）：压缩换代后锚点重置为纯 surface 估算（不含
    // system+tools）→ 低估一个 step，下一次 assistant/message usage 回到精确锚定。
    // 增量估算同样换加权（Issue5）：锚点基数=usage 真值零动，仅增量分量加权。
    const outPrecise = !legacyPlain && st.lastRealOutTokens > 0
    let deltaChars = 0
    let deltaCjk = 0
    for (const seq of session.surface.nodes) {
      if (outPrecise ? seq > st.lastRealAnchorSeq : seq >= st.lastRealAnchorSeq) {
        const t = eventText(session, seq)
        deltaChars += t.length
        deltaCjk += countCjkChars(t)
      }
    }
    const deltaTokens = legacyPlain
      ? Math.ceil(deltaChars / host.charsPerToken)
      : Math.ceil(estTokensFromStats(deltaChars, deltaCjk))
    return {
      contextTokens: st.lastRealPromptTokens + (outPrecise ? st.lastRealOutTokens : 0) + deltaTokens + extraTokens,
      surfaceTokens,
      source: 'anchored',
    }
  }
  if (host.tokenMeter !== undefined) {
    try {
      const m = host.tokenMeter.measure(session)
      return { contextTokens: m.totalTokens + extraTokens, surfaceTokens: m.surfaceTokens, source: 'tokenMeter' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      host.log.warn('[argp-engine] tokenMeter.measure failed, falling back: ' + message)
    }
  }
  if (host.tokenMeterFn !== undefined) {
    const measured = host.tokenMeterFn(session)
    return { ...measured, contextTokens: measured.contextTokens + extraTokens, source: 'config' }
  }
  return { contextTokens: surfaceTokens + extraTokens, surfaceTokens, source: 'chars' }
}
