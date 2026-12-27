/**
 * 四臂装配。公平性纪律：B/C/C+/D 四臂同一压力剖面（deriveProfile），**双线设计**
 * （用户裁定 2026-11-28：线的 asymmetry = 被测设计，不做补偿）——D 出口闸线 = 声明窗
 * × compactionThreshold（1.0 撞墙线）；B/C 线 = W − summaryOutputReserve(W)。臂间唯一
 * 差异 = 驱逐策略与检索通道；逐臂装配参数的复现清单见 docs/bench-quality-suite.md §2.1。
 *
 * 实施期实证（bench/probe-basic.ts，2026-11-28）：
 *  - tokenMeter 由 runner 按 preset 底座统一挂载（sdk-minimal 显式行，四臂全挂）；
 *  - Basic 默认 headroomTokens=65536，小窗下压力预算为负 ⇒ 每轮静默跳过（TargetPressureConfigError
 *    被吞成一次性 warn）——必须显式给小 headroom；
 *  - Basic 事务形 = start→summary→end（无 compaction/prune 事件）⇒ C+ 的检索通道走纯
 *    grep（直接扫原始日志），不经过插件的 shadowedSeqsOf 账本。
 */
import { Context } from '@deepseek-ai/cordis'
import { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ArgpEngine } from '../../src/argp-engine.ts'
import { pruneIntervals } from '../../src/prune-tx.ts'
import type { PruneTxHost } from '../../src/prune-tx.ts'
import { createSessionRuntimeState } from '../../src/session-state.ts'
import type { SessionRuntimeState } from '../../src/session-state.ts'
import { atomize } from '../../src/atomize.ts'
import { eventText, sessionEvents, turnOf } from '../../src/log-access.ts'
import { FACTOR_COMPACTED_MARKER } from '../../src/constants.ts'
import { describeWorld } from '../../src/env-world.ts'
import { ESTIMATED_TOKEN_CHAR_DIVISOR, METER_TO_REAL, estimateTokens, summaryOutputReserve } from './token-estimate.ts'
import WeaveEngineEntry from 'dsh-compaction-weave/engine'
import LiveCompactEntry from 'dsh-live-compact'
import AcpCompactionEngine from 'billion-context-dsh'
import type { Arm, PressureProfile } from './types.ts'

// ---------------------------------------------------------------------------
// B 臂：朴素截断引擎（位置优先驱逐最旧面节点，中性墓碑，无检索通道）
// ---------------------------------------------------------------------------

interface MeterLike {
  measure(session: Session, header?: unknown): {
    totalTokens: number
    surfaceTokens: number
    nodes: { seq: number; tokens: number }[]
  }
}

/** B 臂 PruneTxHost 桩：pruneIntervals 只触达窄接口字段（照 factor-egress-gate 的桩形）。 */
function makePruneTxHost(states: WeakMap<Session, SessionRuntimeState>): PruneTxHost {
  return {
    bindSession: () => undefined,
    atomize: (session: Session) => atomize({ session: null }, session),
    log: {
      info: (msg: string) => console.log('[bench-arm-B]', msg),
      warn: (msg: string) => console.warn('[bench-arm-B]', msg),
      error: (msg: string) => console.error('[bench-arm-B]', msg),
    },
    stateOf: (session: Session) => stateOfSession(states, session),
    // 瞬态出身位 compactSourceCommandId 已入会话桶（2026-12-11 入桶批）——桶由 stateOf 供给，桩不再挂扁平字段。
    // 遥测换算口径：chars → 真实 token（受控标定除数，token-estimate.ts）。
    charsPerToken: ESTIMATED_TOKEN_CHAR_DIVISOR,
    telemetryCap: 100,
  }
}

function stateOfSession(states: WeakMap<Session, SessionRuntimeState>, session: Session): SessionRuntimeState {
  let st = states.get(session)
  if (st === undefined) {
    st = createSessionRuntimeState()
    states.set(session, st)
  }
  return st
}

export class NaiveTruncationEngine extends CompactionEngine {
  static inject = ['tokenMeter']
  static Config = undefined

  private readonly thresholdTokens: number
  private readonly retainTokens: number
  private readonly states = new WeakMap<Session, SessionRuntimeState>()

  constructor(ctx: Context, config?: { thresholdTokens?: number; retainTokens?: number }) {
    super(ctx)
    this.thresholdTokens = config?.thresholdTokens ?? 0
    this.retainTokens = config?.retainTokens ?? 0
    if (this.thresholdTokens <= 0 || this.retainTokens <= 0 || this.retainTokens >= this.thresholdTokens) {
      throw new Error('bench-arm-B: thresholdTokens/retainTokens 必须为正且 retain < threshold')
    }
    this.registerPreStep()
  }

  private registerPreStep(): void {
    this.ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      if (!signal.aborted) {
        try {
          await this.compactIfNeeded(agent, 'pressure', signal)
        } catch (error) {
          console.warn('[bench-arm-B] pre-step truncate failed:', (error as Error).message)
        }
      }
      return next()
    })
  }

  private meter(): MeterLike {
    return this.ctx.get('tokenMeter') as unknown as MeterLike
  }

  async compactIfNeeded(agent: { session: Session }, _trigger: 'pressure' | 'context-overflow', _signal: AbortSignal): Promise<CompactionResult | null> {
    const session = agent.session
    const header = session.requestHeader()
    if (header === undefined) return null
    const m = this.meter().measure(session, header)
    if (m.totalTokens < this.thresholdTokens) return null
    return this.truncateOldest(session, m)
  }

  async compactNow(agent: { session: Session }, _signal: AbortSignal, _sourceCommandId?: unknown): Promise<CompactionResult | null> {
    const m = this.meter().measure(agent.session)
    return this.truncateOldest(agent.session, m)
  }

  /** 抽象成员的形式实现：bench 的 B 臂只走位置截断，不支持区域摘要语义。 */
  async compactRegion(_start: unknown, _end: unknown, _agent: { session: Session }, _signal?: AbortSignal): Promise<CompactionResult> {
    throw new Error('bench-arm-B: compactRegion 不支持（B 臂只有位置截断语义）')
  }

  /** 位置优先：从面头（跳过 system 头节点）起累计逐出，直到面估 ≤ retain。
   *  逐出量**与引擎同源计价**（用户口径 2026-11-28：与 ARGP 同一统计方式）：面节点价
   *  取 meter 的逐节点计价（与 Basic selectCompactableRange 同源），×METER_TO_REAL
   *  换算真实单位；仍**不吃** meter 的信封开销（系统提示+工具 schema）——首轮实锤：
   *  用 totalTokens 算 need 会把开销记到面节点头上，一笔清空整面（T13 面剩 35 chars）。
   *  旧算式 surfaceTokens(meter) − retainTokens(real) 单位错配，靠循环里的实数密度
   *  估算偶然吸收、pre-step 重入自纠掩盖（一轮只逐出真实盈余的 ~37%，多轮补齐）。 */
  private truncateOldest(session: Session, m: ReturnType<MeterLike['measure']>): CompactionResult | null {
    const needEvict = m.surfaceTokens * METER_TO_REAL - this.retainTokens
    if (needEvict <= 0) return null
    const nodes = session.surface.nodes
    const events = sessionEvents(session)
    const price = new Map<number, number>(m.nodes.map(n => [n.seq as unknown as number, n.tokens * METER_TO_REAL]))
    const seqs: number[] = []
    let acc = 0
    let cutPos = -1
    for (let pos = 1; pos < nodes.length; pos++) {
      if (acc >= needEvict) break
      const seq = nodes[pos] as unknown as number
      seqs.push(seq)
      acc += Math.max(1, price.get(seq) ?? estimateTokens(eventText(session, seq)))
      cutPos = pos
    }
    if (seqs.length === 0) return null
    // 工具配对完整性：截断按**整轮**收口——tool/call 与 tool/result 同轮成对，半轮截断
    // 会让宿主 tool-pairing 不变量报 corrupt surface（16K 活体校准实锤）。最后一根被逐
    // 节点的同轮后续节点全部并入。
    const lastSeq = seqs[seqs.length - 1]!
    const lastTurn = turnOf(events[lastSeq] as never)
    if (lastTurn !== undefined && lastTurn !== null && cutPos >= 0) {
      for (let pos = cutPos + 1; pos < nodes.length; pos++) {
        const seq = nodes[pos] as unknown as number
        const t = turnOf(events[seq] as never)
        if (t !== lastTurn) break
        seqs.push(seq)
      }
    }
    const chars = seqs.reduce((sum, seq) => sum + eventText(session, seq).length, 0)
    const host = makePruneTxHost(this.states)
    const result = pruneIntervals(
      host, session,
      [{ seqs, chars, atoms: [] }],
      1, false,
      [{ type: 'user', text: FACTOR_COMPACTED_MARKER }],
      // B 臂（朴素截断）基线桩：整轮截断语义与组剪最近；本臂只回 CompactionResult、
      // 不消费回执文案（`.summary` 零引用），kind 选哪个都不影响读数。
      'factor-prune',
    )
    return result
  }
}

// ---------------------------------------------------------------------------
// C+ 臂：纯 grep 检索通道（零插件机制：扫原始日志内容承载事件，逐字返回命中）
// ---------------------------------------------------------------------------

const GREP_CONTENT_TYPES = new Set(['user/message', 'developer/message', 'system/message', 'assistant/message', 'tool/result', 'tool/call'])

/** 预注册口径：硬字符上限是实现必要性（防一次命中把会话撑爆），不是设计防护。 */
export function makeLogGrepTool(getSession: () => Session, cap: number): ReturnType<typeof defineTool> {
  return defineTool({
    name: 'log_grep',
    description: 'Search the raw session log for a literal substring (no regex). Returns verbatim matching events with seq/type/turn.',
    parameters: {
      keyword: { type: 'string', description: 'literal substring, 2-100 chars' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
    execute: async (args): Promise<string> => {
      const keyword = String((args as { keyword?: unknown }).keyword ?? '')
      if (keyword.length < 2 || keyword.length > 100) {
        return 'error: keyword must be 2-100 chars, got ' + keyword.length
      }
      const session = getSession()
      const events = sessionEvents(session) as unknown as { type: string; data?: Record<string, unknown> }[]
      const out: string[] = []
      let total = 0
      for (let seq = 0; seq < events.length; seq++) {
        const e = events[seq] as { type: string; data?: Record<string, unknown> }
        if (!GREP_CONTENT_TYPES.has(e.type)) continue
        const text = e.type === 'tool/call' ? String(e.data?.['arguments'] ?? '') : eventText(session, seq)
        const hitAt = text.indexOf(keyword)
        if (text === '' || hitAt < 0) continue
        // 单命中按关键词窗口裁剪（±160 chars 逐字保留）——整事件可能上万字符，
        // 一条就把总量上限吃光（冒烟实锤：首命中 4.7K 日志体 ⇒ 输出纯截断提示零命中）。
        const from = Math.max(0, hitAt - 160)
        const to = Math.min(text.length, hitAt + keyword.length + 160)
        const window = (from > 0 ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '')
        const turn = turnOf(events[seq] as never)
        const line = '[seq=' + seq + ' type=' + e.type + ' turn=' + (turn ?? '?') + '] ' + window
        if (total + line.length > cap) {
          out.push('(result truncated at ' + cap + ' chars; refine keyword)')
          break
        }
        out.push(line)
        total += line.length
      }
      return out.length === 0 ? 'no hits for ' + JSON.stringify(keyword) : out.join('\n---\n')
    },
  })
}

// ---------------------------------------------------------------------------
// 装配入口
// ---------------------------------------------------------------------------

export interface ArmMount {
  /** 会话创建后、首轮之前的补挂（C+ 的 grep 工具要绑 session；ACP 的会话 API 垫片）。 */
  afterAgent?: (agent: Agent) => void
}

/** 竞品引擎的 durability 契约垫片：weave 的压缩事务提交前调 ctx.sessions.flush(session)
 *  并要求「持久化监听者参与」（返回 false 即拒绝提交，recovery.js flushSession）。
 *  bench 无进程外持久化面——run 末的 domain/events 快照就是 bench 的持久化契约——这里把
 *  flush 的参与语义接到该契约上（返回 true 放行）。不改引擎、不改模型可见面。 */
function wrapFlushParticipation(ctx: Context): void {
  const sessions = ctx.get('sessions') as unknown as { flush?: (s: unknown) => Promise<unknown> } | undefined
  if (sessions === undefined || typeof sessions.flush !== 'function') return
  const orig = sessions.flush.bind(sessions)
  try {
    ;(sessions as { flush: (s: unknown) => Promise<unknown> }).flush = async (s: unknown) => {
      const r = await orig(s)
      return r === false ? true : r
    }
  } catch (error) {
    console.warn('[bench-arms] sessions.flush 参与垫片挂载失败（受控代理拒写）：', (error as Error).message)
  }
}

export async function mountCompactionArm(ctx: Context, arm: Arm, profile: PressureProfile): Promise<ArmMount> {
  if (arm === 'D') {
    // 生产 patch 语义（cordis.patch.yml）：compaction-basic disabled + insert dsh-argp。
    // compactionThreshold = 1.0（用户裁定 2026-11-28 的撞墙线）：确定性剪枝零 LLM 输出，
    // 贴着声明窗触发 = 被测的利用率优势本身；B/C 线 = W−摘要预留（见 B/C 分支注释）。
    // 线的 asymmetry 是被测设计组成，不做任何补偿（token-estimate.ts D_EGRESS_THRESHOLD）。
    // 瘦身两态旗（2026-11-30；随剪态 retention 已退役——D 两面成对批裁定基座
    // arrived/off，docs §9。**缺省开翻转批**：旗子缺省随引擎缺省=arrived，
    // `BENCH_ARGP_SLIM=off|0` ⇒ off 面）——**恒置位**是臂纯度纪律（同 LC 的
    // SPINE_STOCK_FAIL）：resolveSlimMode 是构造期快照，外层 shell 若残留
    // ARGP_FACTOR_SLIM 会无声污染对照臂的 off 面；须在 ctx.plugin 前落定
    // （boot 快照时机）。缺省语义翻转的跨批口径：历史 off 面批次 `argpSlim=off`
    // （当时缺省=off），新批缺省记 arrived——跨批合并读 argpSlim 列+批次归属
    // （types.ts / docs §9）。开关对跑须同批（天气配平，成本灰区）。
    const SLIM_ENV = 'ARGP_FACTOR_SLIM'
    const slimFace: 'off' | 'arrived' =
      process.env.BENCH_ARGP_SLIM === 'off' || process.env.BENCH_ARGP_SLIM === '0' ? 'off' : 'arrived'
    process.env[SLIM_ENV] = slimFace === 'off' ? '0' : 'arrived'
    // 名实锁（试水批实锤 2026-11-30）：左值名曾误写 ARP_FACTOR_SLIM（缺 RG）——
    // 引擎读 ARGP_FACTOR_SLIM 构造快照，错名 ⇒ bench 两态恒缺省档且零报错（env 名
    // 不进 typecheck，域内锁直传 slimMode 构造参数也触不到这条线）。现左值走
    // SLIM_ENV 常量，装配后再用世界指纹核对「旗 ⇒ 实际生效档」，错名/漏接线当场抛。
    const slimWorld = describeWorld(process.env).facts.find(f => f.name === 'slim')?.value ?? 'off'
    const want = slimFace
    if (slimWorld !== want) throw new Error('arms: D-slim env 名实不符（world=' + slimWorld + ' 期望=' + want + '）')
    await ctx.plugin(ArgpEngine, {
      engine: 'factor',
      windowTokens: profile.windowTokens,
      retainTokens: profile.retainTokens,
      compactionThreshold: profile.engineCompactionThreshold,
    })
    return {}
  }
  if (arm === 'B') {
    // 阈值与 meter.measure(session, header) 的 totalTokens 同单位——真实 usage 锚 +
    // meter 价增量（token-meter lib measure() L855-867），**不是纯 chars/4**。128K 异常
    // 抽查实锤：按 meter 换算的 52,712 阈值使 B 在真实 53,029 tok 越线（0.40×W）——
    // 线必须直接传真实 token 值（egressLineTokens = W−摘要预留，用户裁决几何）。
    await ctx.plugin(NaiveTruncationEngine, { thresholdTokens: profile.egressLineTokens, retainTokens: profile.retainTokens })
    return {}
  }
  if (arm === 'W') {
    // 竞品臂 dsh-compaction-weave（npm 0.6.0）：生产形态就是同槽位替换 dsh-compaction-basic，
    // 配置面与 Basic 同形（thresholdRatio/headroomTokens/retainTokens/maxTokens）⇒ 触发线给
    // C 同款几何（egressLine/W + 摘要输出预算同源）；其自身设计旋钮（cachePreservePrefix/
    // minGrowthTokens/summaryConcurrency/windowFallback 等）全留默认 = 原样装配。窗口按
    // provider/model 路由锁定（lib/window.js），经 ctx.llm.resolveModel 读到声明的 131,072。
    // history_list/history_read（回查）与 context_compact（主动压缩）由其 apply 经
    // ctx.inject(['tools']) 自行注册，缺席只少工具不炸引擎（其设计）。
    await ctx.plugin(WeaveEngineEntry as never, {
      thresholdRatio: profile.egressLineTokens / profile.windowTokens,
      retainTokens: Math.round(profile.retainTokens / METER_TO_REAL),
      headroomTokens: profile.headroomTokens,
      maxTokens: summaryOutputReserve(profile.windowTokens),
      // 窗口映射优先于探测（lib/window.js「配置映射优先决定 window」）——bench 适配器的
      // resolveModelInfo 链路未必按 weave 期望的形状回窗（0.1.x/0.2.x 差异），探测失败会
      // 落 windowFallback 200K → 线算成 168K → 触发迟滞（实测整 run 只压 1 次）。路由
      // 固定 a/m，映射给声明窗即确定性几何。
      windowProviderMap: { 'a/m': profile.windowTokens },
    } as never)
    wrapFlushParticipation(ctx)
    return {}
  }
  if (arm === 'LC') {
    // 竞品臂 dsh-live-compact（npm 1.1.14）：**SPINE_STOCK_FAIL=1 必须置位**——其生产
    // 逻辑在自身构造失败时静默回退原版 Basic（shell.js），回退即污染臂；置位后失败走
    // UnavailableCompaction（compact 调用显性 reject），run 报错可见。触发线给 C 同款
    // 几何（其 ENGINE_DEFAULTS 同 Basic 形，engineConfig 透传）；自身设计旋钮
    // （minTokens/keepRounds/chunkMax/bigGate 等轮后小切语义）全留默认 = 原样装配。
    process.env.SPINE_STOCK_FAIL = '1'
    // headroomTokens 双重语义陷阱（2026-11-30 首跑实锤）：stock Basic 的
    // maxTokens = config.maxTokens ?? headroomTokens（resolveConfig）——宿主几何的
    // headroom=128 若不显式给 maxTokens，会经 LC→Basic 兜底链把摘要出参钳到 128
    // （49/49 笔出参恰 128）。显式 65536 = LC 原样装配的实际生效值（其
    // ENGINE_DEFAULTS.headroomTokens=65536 经同链兜底）；headroomTokens 保持宿主值
    // 是因为它同时进触发预算（threshold = min(W×ratio, W−reserved−headroom)），
    // 改用 LC 默认 65536 会把触发线塌到窗半，破坏宿主同款触发几何。
    await ctx.plugin(LiveCompactEntry as never, {
      thresholdRatio: profile.egressLineTokens / profile.windowTokens,
      retainTokens: Math.round(profile.retainTokens / METER_TO_REAL),
      headroomTokens: profile.headroomTokens,
      maxTokens: 65536,
    } as never)
    return {}
  }
  if (arm === 'ACP') {
    // 竞品臂 billion-context-dsh（npm 0.3.0，模型驱动 ACP）：显式窗关掉自动探测（bench
    // 适配器无宿主 projection，explicit wins 语义由其文档保证）；模型用量走 agent 流
    // （compress 工具自带摘要，无独立摘要调用）。四个模型工具（compress/decompress/
    // search_context/acp_status）与系统提示（systemPrompt.section，order 150）由引擎
    // 自行注册——testkit 提供 systemPrompt/tools 服务；nudge 阈值用其预设默认 = 原样装配。
    // 版本注记：peer 声明只认 dsh-compaction 0.1.x，本仓 0.2.2-rc.1 上 legacy 安装运行——
    // 冒烟通过即接受，失败如实降级并记录（docs §9）。
    if (process.env.BENCH_DEBUG_LOGGER === '1') {
      // 竞品装配诊断：pre-step 链路追踪（ACP 步前静默死的定位探针）。
      ctx.on('agent/pre-step', async (payload, next) => {
        console.log('[probe-acp] pre-step enter, surface nodes =', payload?.agent?.session?.surface?.nodes?.length)
        try {
          const d = await next()
          console.log('[probe-acp] pre-step ok, decision kind =', String(d?.kind))
          return d
        } catch (e) {
          console.log('[probe-acp] pre-step THREW:', String((e as Error)?.stack ?? e).slice(0, 600))
          throw e
        }
      })
    }
    await ctx.plugin(AcpCompactionEngine as never, {
      modelContextLimit: profile.windowTokens,
      autoModelContextLimit: false,
    } as never)
    wrapFlushParticipation(ctx)
    return {
      afterAgent: (agent: Agent) => {
        // 0.1.x↔0.2.x 会话 API 兼容垫片：ACP 的 AcpStateStore.stateFor 直接读
        // session.events.some(...)（0.1.x Session 的数组形字段，缺失即 pre-step TypeError
        // → 步前静默死）；0.2.2-rc.1 的事件承载是格式化结构（src/log-access.ts 的
        // sessionEvents 是正门）。挂惰性 getter 把数组视图补回会话对象——模型可见面
        // 零变化，仅补 API 形。
        const session = agent.session
        try {
          if (!Object.prototype.hasOwnProperty.call(session, 'events')) {
            Object.defineProperty(session, 'events', { configurable: true, get: () => sessionEvents(session) })
          }
        } catch (error) {
          console.warn('[bench-arms] ACP session.events 垫片挂载失败：', (error as Error).message)
        }
      },
    }
  }
  await ctx.plugin(BasicCompactionEngine, {
    // Basic 阈值（0.4.0 起）= min(W×ratio, W−headroom)，与 meter.measure 的 totalTokens
    // （真实 usage 锚读数）比较——ratio 取 egressLine/W 使越线值 = B/C 线（W−摘要输出
    // 预留）的真实 token 值；retain 仍按 meter 单位换算（selectCompactableRange 逐节点
    // 累计的是 meter 价节点）。maxTokens = 摘要输出预算（与触发线的预留同源，
    // token-estimate.ts）。
    thresholdRatio: profile.egressLineTokens / profile.windowTokens,
    // 0.4.0 缺省 retainTail=false（尾窗保留改为 quote 近话模型），本基准的保留几何
    // 是显式尾窗 retainTokens（宿主旧缺省形）——不锁则 retainTokens 被忽略、C/C+
    // 保留面与历史测量不可比。
    retainTail: true,
    retainTokens: Math.round(profile.retainTokens / METER_TO_REAL),
    headroomTokens: profile.headroomTokens,
    maxTokens: summaryOutputReserve(profile.windowTokens),
    // 0.4.0 新增 minSummaryTokens（缺省 min(16384, maxTokens)）对触发点的摘要出参
    // 空间设闸；bench 用 16K 玩具窗 + 脚本化摘要，该闸的前提（真摘要模型满窗）不成立，
    // 缺省值会令 TargetPressureConfigError 静默跳过全部自动压缩（2026-12-27 首跑实锤）。
    // 显式置 1 = 关闭该 sanity 闸，保住上面预注册的触发线不变。
    minSummaryTokens: 1,
  })
  if (arm === 'C+') {
    return {
      afterAgent: (agent: Agent) => {
        const session = agent.session
        ctx.tools.register(makeLogGrepTool(() => session, profile.channelCharCap))
      },
    }
  }
  return {}
}
