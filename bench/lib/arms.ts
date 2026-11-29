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
import { ESTIMATED_TOKEN_CHAR_DIVISOR, METER_TO_REAL, estimateTokens, summaryOutputReserve } from './token-estimate.ts'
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
    compactSourceCommandId: undefined,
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
      'graph-prune',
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
  /** 会话创建后、首轮之前的补挂（C+ 的 grep 工具要绑 session）。 */
  afterAgent?: (agent: Agent) => void
}

export async function mountCompactionArm(ctx: Context, arm: Arm, profile: PressureProfile): Promise<ArmMount> {
  if (arm === 'D') {
    // 生产 patch 语义（cordis.patch.yml）：compaction-basic disabled + insert dsh-argp。
    // compactionThreshold = 1.0（用户裁定 2026-11-28 的撞墙线）：确定性剪枝零 LLM 输出，
    // 贴着声明窗触发 = 被测的利用率优势本身；B/C 线 = W−摘要预留（见 B/C 分支注释）。
    // 线的 asymmetry 是被测设计组成，不做任何补偿（token-estimate.ts D_EGRESS_THRESHOLD）。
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
  await ctx.plugin(BasicCompactionEngine, {
    // Basic 阈值 = min(W×ratio, W−max−headroom)，与 meter.measure 的 totalTokens（真实
    // usage 锚读数）比较——ratio 取 egressLine/W 使越线值 = B/C 线（W−摘要输出预留）的
    // 真实 token 值；retain 仍按 meter 单位换算（selectCompactableRange 逐节点累计的是
    // meter 价节点）。maxTokens = 摘要输出预算（与触发线的预留同源，token-estimate.ts）。
    thresholdRatio: profile.egressLineTokens / profile.windowTokens,
    retainTokens: Math.round(profile.retainTokens / METER_TO_REAL),
    headroomTokens: profile.headroomTokens,
    maxTokens: summaryOutputReserve(profile.windowTokens),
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
