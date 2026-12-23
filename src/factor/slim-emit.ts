/**
 * 瘦身发射事务本尊（slim 层唯一事务形）。
 *
 * 自 `factor/engine.ts` `FactorEngine.emitSlimTx` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；原 docblock 随本尊搬家，见下）。
 * 窄宿主 `SlimEmitHost` = engine 类成员同名的结构子集，调用方
 * `this as unknown as SlimEmitHost` 直传（循 CompactPlanHost/EngineHooksHost 先例）。
 * import 图零回边：只依赖叶子模块与宿主包。
 */
import type { Session } from '@deepseek-ai/dsh-session'
import { toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import { asSeq, asSeqs, sessionEvents } from '../log-access.ts'
import { newArgpCompactionId, type PruneTxHost } from '../prune-tx.ts'
import { shadowedTokensOf } from '../constants.ts'
import { visibleCharStats } from '../budget.ts'
import { estTokensFromStats } from '../cjk.ts'
import { compactionSummaryText, estimateSurfaceRelease } from '../compaction-report.ts'
import type { EventLike, RTagInput } from './factor-atoms.ts'
import { slimResultText, type SlimCandidateInput, type SlimChannelGeometry } from './in-place-slim.ts'
import type { FactorLedger } from './factor-ledger.ts'

export interface SlimEmitHost {
  /** 组合根窄宿主（prune-tx 契约面）：日志 / 会话运行时态（出身命令 ID 瞬态位在桶内）。 */
  host: Pick<PruneTxHost, 'log' | 'stateOf'>
  /** 账本（双栖入账面；类成员同名）。 */
  ledgerOf(session: Session): FactorLedger
  /** 会话因子态结构子集（瘦身入账位；与全量 SessionFactorState 同一引用）。 */
  stateOf(session: Session): { slimmedSeqs: Set<number> }
}

/**
 * 瘦身发射段（slim 层**唯一**事务形）：start → summary（全跨度 claim）→ 逐枚
 * prune + 单节点 replace（头尾桩克隆 tool/result，callId 逐字）→ end → 双栖入账
 * （addPruned + slimmedSeqs）→ 锚点全量重估。span 守卫/配对护栏/error-end 兜底
 * 逐字共用；日志前缀由时机案别给出（`[argp-slim/arrived]` / `[argp-slim/wall]`），
 * 模式字样不得进任何模型可见面。
 */
export function emitSlimTxPlan(
  host: SlimEmitHost,
  session: Session,
  selection: SlimCandidateInput[],
  tagsBySeq: ReadonlyMap<number, RTagInput>,
  openTurn: number,
  caseLabel: 'arrived' | 'wall' = 'arrived',
  geo: SlimChannelGeometry | null = null,
): void {
  const st = host.stateOf(session)
  const eventLog = sessionEvents(session) as unknown as EventLike[]
  // 逐枚克隆构造（发射前完成全部可抛的构造期工作；selection 与 surface 之间无
  // await ⇒ 无陈旧窗口）。
  interface SlimPlan { seq: number; turn: number; data: Record<string, unknown>; stub: string; freed: number }
  const plans: SlimPlan[] = []
  for (const c of selection) {
    const ev = eventLog[c.seq]
    if (ev?.type !== 'tool/result' || ev.data === undefined) continue
    const stub = slimResultText(c.tool, c.text, geo)
    if (stub === null) continue
    const data = structuredClone(ev.data as unknown as Record<string, unknown>)
    const msg = data['message']
    if (msg === null || typeof msg !== 'object') continue
    ;(msg as Record<string, unknown>)['content'] = [{ type: 'text', text: stub }]
    const turnRaw = data['turn']
    plans.push({
      seq: c.seq, turn: typeof turnRaw === 'number' ? turnRaw : c.turn,
      data, stub, freed: c.text.length - stub.length,
    })
  }
  if (plans.length === 0) return
  // 全跨度 span（summary claim 的连续面切片，prune-tx 同守卫：首尾在面 + 不罩系统头）。
  const surfaceNodes = session.surface.nodes as unknown as number[]
  const first = plans[0]!.seq
  const last = plans[plans.length - 1]!.seq
  const startIdx = surfaceNodes.indexOf(first)
  const endIdx = surfaceNodes.indexOf(last)
  if (startIdx < 0 || endIdx < startIdx) {
    host.host.log.warn('[argp-slim] 跨度不在当前表面（发射前表面被改写？）：本笔跳过')
    return
  }
  if (startIdx === 0 && eventLog[surfaceNodes[0]!]?.type === 'system/message') {
    host.host.log.warn('[argp-slim] 跨度罩住受保护系统头：本笔跳过')
    return
  }
  const rangeSeqs = surfaceNodes.slice(startIdx, endIdx + 1) as unknown as number[]
  const compactionId = newArgpCompactionId() // wire 前缀纪律见生成缝 docblock（prune-tx）
  const lifecycle = { compactionId, turn: openTurn }
  const rt = host.host.stateOf(session)
  const sourceCommandIdField: Record<string, unknown> =
    rt.compactSourceCommandId === undefined ? {} : { sourceCommandId: rt.compactSourceCommandId }
  const startEvent = session.append('compaction/start', { ...lifecycle, ...sourceCommandIdField } as never)
  let ended = false
  try {
    const freedTotal = plans.reduce((n, p) => n + p.freed, 0)
    session.append('compaction/summary', {
      ...lifecycle, ...sourceCommandIdField,
      summary: [{
        type: 'text',
        text: compactionSummaryText('in-place-slim', {
          count: plans.length, intervals: plans.length, toolCalls: plans.length,
          releaseTokens: estimateSurfaceRelease(session, plans.map(p => p.seq), plans.map(p => p.stub).join('')),
        }),
      }],
      shadowedRange: { start: asSeq(first), end: asSeq(last) },
      shadowedSeqs: rangeSeqs,
      shadowedTokenCount: shadowedTokensOf(freedTotal),
      provider: 'argp',
      model: 'deterministic-guards',
    } as never)
    for (const p of plans) {
      const prune = session.append('compaction/prune', {
        shadowedRange: { start: asSeq(p.seq), end: asSeq(p.seq) },
        shadowedSeqs: asSeqs([p.seq]),
        shadowedTokenCount: shadowedTokensOf(p.freed),
      })
      // 原位单节点 replace：宿主 fold 对此形态只过 requireTurn（开轮已门控）；
      // callId/isError/消息 id 逐字保留 ⇒ 配对与投影不变；源声明含 start+prune+本体。
      session.append('tool/result', p.data as never, {
        surfaceOp: { op: 'replace', startSeq: asSeq(p.seq), endSeq: asSeq(p.seq) },
        sourceEventSeqs: asSeqs([startEvent.seq, prune.seq, p.seq]),
      })
    }
    session.append('compaction/end', { ...lifecycle, ...sourceCommandIdField } as never)
    ended = true
    // tool-pairing 观测护栏（prune-tx 同款：只观测不改写；callId 保留下本应恒真）。
    try {
      const postNodes = session.surface.nodes as unknown as number[]
      const tail = postNodes[postNodes.length - 1]
      if (tail !== undefined && !toolPairingBalancedAfter(session, tail as never)) {
        throw new Error('unanswered tool call crosses the trailing surface cut')
      }
    } catch (pairError: unknown) {
      host.host.log.error('[argp-slim] tool-pairing invariant violated after slim (observability only): '
        + (pairError instanceof Error ? pairError.message : String(pairError)))
    }
    // 双栖入账：原 seq 进被剪账本（rootSeq 去重幂等——在线/冷 resume 重放同路）
    // ⇒ recall_history(原标签) 逐字全文；被动目录收录等下一次压缩刷新（cadence
    // 锁压缩，见 slimArrivals 注记；list_labels 走活账本不受影响）。
    const ledger = host.ledgerOf(session)
    for (const p of plans) {
      const input = tagsBySeq.get(p.seq)
      if (input === undefined) continue
      ledger.addPruned({ rootSeq: p.seq, turn: p.turn, tags: input.tags, preview: input.preview })
      st.slimmedSeqs.add(p.seq)
    }
    // 锚点重置（prune-tx 换代语义同构：全 surface 重估，anchor=日志尾下一 seq，
    // 防中间位置替换副本被 delta 二次计价；arrived 态替换在面尾，此为重保守冗余）。
    const rst = host.host.stateOf(session)
    const anchorStats = visibleCharStats(session)
    rst.lastRealPromptTokens = Math.ceil(estTokensFromStats(anchorStats.chars, anchorStats.cjk))
    rst.lastRealOutTokens = 0 // 2.3.3：全量重估锚点不带残留 out（prune-tx 同构）
    rst.lastRealAnchorSeq = session.seq
    host.host.log.info('[argp-slim/' + caseLabel + '] 原位瘦身 ' + plans.length + ' 枚 / 释放 '
      + freedTotal + ' chars（openTurn=' + openTurn + '，候选 ' + selection.length + '）')
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    if (!ended) {
      try {
        session.append('compaction/end', { ...lifecycle, ...sourceCommandIdField, error: message } as never)
      } catch { /* 未配对 start 可被 inspectCompactionEntryState 检出 */ }
    }
    host.host.log.warn('[argp-slim/' + caseLabel + '] 原位瘦身事务失败（主流程不受影响）：' + message)
  }
}

