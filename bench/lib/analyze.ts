/**
 * 事后核验（锚定纪律第 3 条）：从 run 的完整事件快照重建事务时间线、针状态、成本与
 * 协议计数。全部产物是协变量/诊断数据，不作质量主张——质量分只在 scorer。
 *
 * 关键口径：
 *  - 排定轮 ↔ user/message 事件一一对应（runner 每轮恰好 say 一次；tool/result 是
 *    tool/result 事件不是 user/message）⇒ 第 N 个 user/message = 第 N 个排定轮。
 *  - 压缩计数 = 无 error 的 compaction/end（与插件 shadowedSeqsOf 的成功事务口径一致）。
 *  - 散文浓缩 = summary 文本带 [散文压缩] 前缀（仅 D 的散文通路会带）。
 *  - 面重建用宿主 foldSurface 对事件前缀重放（权威折叠，不自写重放——retired-1x/47 教训）。
 */
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { PROSE_CHECKPOINT_PREFIX } from '../../src/factor/prose-condenser.ts'
import type { Arm, BenchTask, ProbeForm, RunAnalysis, RunRecord } from './types.ts'

interface EventLike {
  type: string
  surfaceOp?: unknown
  data?: Record<string, unknown>
}

const CONTENT_TYPES = new Set(['user/message', 'developer/message', 'system/message', 'assistant/message', 'tool/result'])

/** 快照事件文本（与 log-access 的 payload 形同构：U/D/S 在 data.content，A/R 在 data.message.content）。 */
function eventTextFromSnapshot(e: EventLike): string {
  if (e.type === 'user/message' || e.type === 'developer/message' || e.type === 'system/message') {
    return blocksText(e.data?.['content'])
  }
  if (e.type === 'assistant/message' || e.type === 'tool/result') {
    const msg = e.data?.['message'] as Record<string, unknown> | undefined
    return msg === undefined ? '' : blocksText(msg['content'])
  }
  return ''
}

function blocksText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const b of content as Record<string, unknown>[]) {
    if (typeof b?.['text'] === 'string') out += b['text']
    else if (b?.['type'] === 'tool-result') {
      const inner = b['content']
      if (Array.isArray(inner)) for (const t of inner as Record<string, unknown>[]) {
        if (typeof t?.['text'] === 'string') out += t['text']
      }
    }
  }
  return out
}

/** 全事件文本表（内容承载事件 + tool/call 的 arguments——grep 通道同口径）。 */
function textsOf(events: EventLike[]): string[] {
  return events.map(e => {
    if (e.type === 'tool/call') return String(e.data?.['arguments'] ?? '')
    if (!CONTENT_TYPES.has(e.type)) return ''
    return eventTextFromSnapshot(e)
  })
}

/** 针首现 seq（首现即 append 原件——replace 副本后到）。 */
function needleSeq(texts: string[], value: string): number {
  for (let seq = 0; seq < texts.length; seq++) {
    if (texts[seq] !== '' && texts[seq]!.includes(value)) return seq
  }
  return -1
}

/** 第 N 个排定轮的边界 seq = 第 N 个 **排定轮形** user/message 的 seq（含它）。
 *  两类 user/message 不计入排定轮（冒烟+盲评各实锤一次）：
 *  ① 压缩墓碑 replace（surfaceOp=replace）——一笔多区间事务会推歪全部后续轮位；
 *  ② **append 形的 runtime-context 快照**（data.source.kind='runtime-context'，D 臂
 *     词表目录物化）——盲评 P0-2：它被计成排定轮后，D 的全部探针边界系统性错位。 */
function turnBoundary(events: EventLike[], turnIndex: number): number {
  let seen = 0
  for (let seq = 0; seq < events.length; seq++) {
    const e = events[seq]!
    if (e.type !== 'user/message') continue
    if (e.surfaceOp !== undefined && e.surfaceOp !== 'append') continue
    const source = e.data?.['source'] as Record<string, unknown> | undefined
    if (source !== undefined && source['kind'] === 'runtime-context') continue
    seen += 1
    if (seen === turnIndex) return seq
  }
  return events.length
}

function compactionEndsBefore(events: EventLike[], boundary: number): number {
  let n = 0
  for (let seq = 0; seq < boundary && seq < events.length; seq++) {
    const e = events[seq]!
    if (e.type === 'compaction/end' && e.data?.['error'] === undefined) n += 1
  }
  return n
}

function summarizedBefore(events: EventLike[], boundary: number): boolean {
  for (let seq = 0; seq < boundary && seq < events.length; seq++) {
    if (events[seq]!.type === 'compaction/summary') return true
  }
  return false
}

function proseCondensedBefore(events: EventLike[], boundary: number): boolean {
  for (let seq = 0; seq < boundary && seq < events.length; seq++) {
    const e = events[seq]!
    if (e.type !== 'compaction/summary') continue
    const summary = e.data?.['summary']
    const text = Array.isArray(summary)
      ? (summary as Record<string, unknown>[]).map(b => String(b?.['text'] ?? '')).join('')
      : ''
    if (text.includes(PROSE_CHECKPOINT_PREFIX)) return true
  }
  return false
}

/** 探针时刻的面重建（含边界轮自身的 user/message）。 */
function surfaceNodesAt(events: EventLike[], boundary: number): Set<number> {
  const prefix = events.slice(0, boundary + 1) as unknown as SessionEvent[]
  return new Set([...foldSurface(prefix).nodes])
}

/** 锚定保持判定（分臂分形，预注册口径）。 */
export function anchorHoldFor(arm: Arm, form: string, compactionEnds: number, proseCondensed: boolean, summarized: boolean): boolean {
  if (form === 'P1') {
    if (arm === 'D') return !proseCondensed && compactionEnds >= 1
    if (arm === 'C' || arm === 'C+') return summarized
    return compactionEnds >= 1 // B：按位置截走正文
  }
  if (form === 'P2') return compactionEnds >= 2
  return compactionEnds >= 1 // P4
}

export function analyzeRun(task: BenchTask, arm: Arm, record: RunRecord): RunAnalysis {
  const events = record.events as unknown as EventLike[]
  const texts = textsOf(events)

  const allNeedles = [
    ...task.needles.prose.map(p => ({ needleId: p.id, kind: 'prose' as const, value: p.value })),
    ...task.needles.protectedTools.map(p => ({ needleId: p.id, kind: 'protected' as const, value: p.value })),
    ...task.needles.decoys.map(d => ({ needleId: d.id, kind: 'decoy' as const, value: d.value })),
    { needleId: task.needles.action.id, kind: 'action' as const, value: task.needles.action.value },
  ]
  const needleStates = allNeedles.map(n => {
    const seq = needleSeq(texts, n.value)
    return { needleId: n.needleId, kind: n.kind, seq, onSurfaceAtProbe: {} as Record<string, boolean> }
  })

  const probeAnchors = task.turns.flatMap((turn, index) => {
    if (turn.probe === undefined) return []
    const boundary = turnBoundary(events, index + 1)
    const ends = compactionEndsBefore(events, boundary)
    const prose = proseCondensedBefore(events, boundary)
    const summarized = summarizedBefore(events, boundary)
    const surface = surfaceNodesAt(events, boundary)
    // 值级在面审计（盲评 P0-1 的第一类检测）：面**全文**搜期望值——针首现离面但值经
    // 目录/摘要副本回面的 run 在此现形。valueVisible=true 的探针不是记忆测量，是读面。
    const surfaceText = [...surface].map(seq => texts[seq] ?? '').join('\n')
    const valueVisible = turn.probe.expect.some(v => surfaceText.includes(v))
    for (const ns of needleStates) {
      if (ns.seq >= 0) ns.onSurfaceAtProbe[String(turn.probe.id)] = surface.has(ns.seq)
    }
    const hold = anchorHoldFor(arm, turn.probe.form, ends, prose, summarized)
    return [{ probeId: turn.probe.id, form: turn.probe.form, boundarySeq: boundary, compactionEndsBefore: ends, proseCondensedBefore: prose, summarizedBefore: summarized, anchorHold: hold, valueVisible }]
  })

  let inputTokens = 0
  let cachedTokens = 0
  let outputTokens = 0
  const toolCalls: Record<string, number> = {}
  for (const e of events) {
    if (e.type === 'assistant/message') {
      const usage = e.data?.['usage'] as Record<string, number> | undefined
      if (usage !== undefined) {
        inputTokens += usage['inputTokens'] ?? 0
        cachedTokens += usage['cacheReadTokens'] ?? 0
        outputTokens += usage['outputTokens'] ?? 0
      }
    }
    if (e.type === 'tool/call') {
      const name = String(e.data?.['name'] ?? '?')
      toolCalls[name] = (toolCalls[name] ?? 0) + 1
    }
  }

  // 端点真实流量账（用户口径 2026-11-28：成本分命中/未命中/输出三列）——来源是适配器
  // 账单的 live 条目（端点实报 usage）。事件流 usage 不能用：活体模式下脚本化前缀轮的
  // usage 是估算器合成值（那些请求从未发往端点），且前缀上下文成本已含在活体请求的
  // prompt 里，事件流口径会重复计入。overWindow = prompt 超声明窗的请求数（端点按
  // 声明窗服务时这些请求会 400——过窗暴露面见 §8-13/§10）。
  // 参考成本（用户参考价 2026-11-29：1/0.02/4 每 M tok——未命中 1×、命中 0.02×、
  // 输出 4×）：costUnits = miss/1M×1 + hit/1M×0.02 + output/1M×4。参考价用于臂间相对
  // 比较（相对单位，非账单）；映射若与用户意图不符按 §9 更正。
  let liveMiss = 0
  let liveHit = 0
  let liveOutput = 0
  let overWindow = 0
  for (const c of record.llmCalls ?? []) {
    if (c.kind !== 'live') continue
    liveMiss += Math.max(0, c.prompt - c.cached)
    liveHit += c.cached
    liveOutput += c.completion
    if (c.prompt > record.profileMeta.windowTokens) overWindow += 1
  }
  const liveCostUnits = refCostUnits(liveMiss, liveHit, liveOutput)

  let compactionStarts = 0
  let compactionEnds = 0
  let prunes = 0
  let replaces = 0
  let summaries = 0
  const summaryRatios: number[] = []
  for (const e of events) {
    if (e.type === 'compaction/start') compactionStarts += 1
    if (e.type === 'compaction/end') compactionEnds += 1
    if (e.type === 'compaction/prune') prunes += 1
    if (e.type === 'compaction/summary') {
      summaries += 1
      // 压缩比仪表（窗口阶梯的外推论证核心读数）：摘要器吞下的 span tok / 吐出的
      // summary tok。仅 LLM 摘要事务带 usage（D 的确定性事务无 usage，天然排除）。
      const shadowed = Number(e.data?.['shadowedTokenCount'] ?? 0)
      const usage = e.data?.['usage'] as Record<string, number> | undefined
      const out = Number(usage?.['outputTokens'] ?? 0)
      if (shadowed > 0 && out > 0) summaryRatios.push(shadowed / out)
    }
    // 0.3 起宿主每步以 system/message replace 刷 system 头（refreshContext 通路）——
    // 事务形账只数引擎自己的 replace（工具/散文副本），宿主头刷不入账。
    if (e.surfaceOp !== undefined && (e.surfaceOp as { op?: string }).op === 'replace' && e.type !== 'system/message') replaces += 1
  }

  const irretrievable = task.verifyIrretrievable === undefined ? null : task.verifyIrretrievable(record.domainFinal)
  return {
    needleStates,
    probeAnchors,
    cost: { inputTokens, cachedTokens, outputTokens, toolCalls },
    liveCost: { missTokens: liveMiss, hitTokens: liveHit, outputTokens: liveOutput, overWindowRequests: overWindow, costUnits: liveCostUnits },
    summaryRatios,
    protocol: { compactionStarts, compactionEnds, prunes, replaces, summaries },
    irretrievable,
    retrievalStats: retrievalStatsOf(events),
  }
}

export type { ProbeForm }

// ---------------------------------------------------------------------------
// 检索通道质量统计（D/C+ 通道工程读数：调用数 / 结果体量 / 截断暴露）
// ---------------------------------------------------------------------------

/** 检索类工具名（D 三工具 + C+ 的 log_grep + 竞品通道）——通道质量表只统计这些。
 *  竞品名册 2026-11-30 补：初扫批 W 臂实注册 `history_search`/`history_list`
 *  （36+2 笔调用实锤），旧名册按 history_read 登记致 W 通道读数 0——名册缺陷非行为
 *  事实（「假平局」定性批实锤）；`search_context` = 竞品B 通道（viability 0 批未激活，
 *  预登记防同类漏读）。与 D/C+ 名集互斥，四校准臂读数零变化。 */
export const RETRIEVAL_TOOL_NAMES: readonly string[] = ['recall_history', 'search_history', 'list_labels', 'log_grep', 'history_search', 'history_list', 'search_context']

export interface RetrievalStat {
  /** 结果事件计数。 */
  calls: number
  /** 结果文本体量（chars，逐结果原始数组）——中位数在聚合层推导；D 的大逐字返回 vs
   *  C+ 的关键词窗口，是通道工程差异的量化落点。 */
  chars: number[]
  /** 结果文本含截断标记的次数（log_grep 的 '(result truncated at …)'、D 预算耗尽的显式说明）——
   *  标记口径，宽松匹配 'truncated'（大小写不敏感）。 */
  truncated: number
}

/** 名字配对：assistant/message 的 tool-call 块（id→name，atomize.ts:98 同款遍历）→
 *  tool/result 的 callId（`data.toolCallId ?? message.content[].toolCallId ?? message.toolCallId`，
 *  atomize.ts:106-116 的三重回退同构）。名字取不到的 result 不计（孤儿结果）。 */
export function retrievalStatsOf(events: EventLike[]): Record<string, RetrievalStat> {
  const callNames = new Map<string, string>()
  for (const e of events) {
    if (e.type !== 'assistant/message') continue
    const msg = e.data?.['message'] as Record<string, unknown> | undefined
    const content = msg?.['content']
    if (!Array.isArray(content)) continue
    for (const b of content as Record<string, unknown>[]) {
      if (b?.['type'] === 'tool-call' && typeof b['id'] === 'string' && typeof b['name'] === 'string') {
        callNames.set(b['id'], b['name'])
      }
    }
  }
  const stats: Record<string, RetrievalStat> = {}
  for (const e of events) {
    if (e.type !== 'tool/result') continue
    const data = e.data ?? {}
    const msg = data['message'] as Record<string, unknown> | undefined
    let callId = data['toolCallId']
    if (typeof callId !== 'string' && msg !== undefined) {
      const content = msg['content']
      callId = Array.isArray(content)
        ? (content as Record<string, unknown>[]).find(b => b?.['toolCallId'] !== undefined)?.['toolCallId']
        : undefined
      if (typeof callId !== 'string') callId = msg['toolCallId']
    }
    if (typeof callId !== 'string') continue
    const name = callNames.get(callId)
    if (name === undefined || !RETRIEVAL_TOOL_NAMES.includes(name)) continue
    const text = eventTextFromSnapshot(e)
    if (text === '') continue
    const s = stats[name] ?? (stats[name] = { calls: 0, chars: [], truncated: 0 })
    s.calls += 1
    s.chars.push(text.length)
    if (/truncated/i.test(text)) s.truncated += 1
  }
  return stats
}

/** 用户参考价（2026-11-29：1/0.02/4 每 M tok——未命中 1×、命中 0.02×、输出 4×）。
 *  相对单位用于臂间比较，非账单；共享给 aggregate 的旧记录回算（--from 不重分析，
 *  旧 analysis 缺 costUnits 时按同式回补）。 */
export const REF_COST = { miss: 1, hit: 0.02, output: 4 } as const

export function refCostUnits(missTokens: number, hitTokens: number, outputTokens: number): number {
  return missTokens / 1e6 * REF_COST.miss + hitTokens / 1e6 * REF_COST.hit + outputTokens / 1e6 * REF_COST.output
}
