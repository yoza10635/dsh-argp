/**
 * 图剪本体（image-prune 设计稿 v5 §3/§4／c4 批）：压缩事务内、组剪决策之前的
 * pruner 步——面 tool/result 原子的 image 块原位换成路径桩文本行（§4 形制经
 * {@link buildImageStub} 单点产出），同调用后续 decide/组剪看到的是桩后的面
 * （C2 面视图旗翻自然生效：桩形 hasAttachment=false，R 自此可入组剪/R-only）。
 *
 * 发射形=**原位单节点 replace**（clone 只改 content，callId/id/source 逐字保留，
 * sourceEventSeqs=[本体]）：非剪枝事务外形，释放由后续组剪/slim 记账——c2 夹具
 * 同款且已过宿主 V4 strict 加载锁（factor-image-prune-c2 O4）。开轮门控
 * （detectOpenTurn 拒发）循 slim 两通道 2.2.2 教训：轮间隙无合法表达 ⇒ 整步跳过。
 *
 * 保留闸（§3，缺省保守向——宁可少剪）：
 *  - ①现场轮：open 轮（a.turn ≥ openTurn）与焦点轮（a.turn ≥ protectFromTurn，
 *    turn 制现行焦点线；尾窗降级态 focusSeqs ⊆ 本集合，恒保守不放宽）不剪；
 *  - ②找回族：{@link isRecallViewTool}（召回三件套 + read_image）无条件豁免——
 *    open 轮豁免已被①包含，本闸的价值在闭轮后跨轮豁免（轮闭的 read_image/召回
 *    副本=找回证据在场，slim-arrived 无条件豁免同源口径）；
 *  - ③每事务限额：回收估算 ≤ 声明窗 × {@link IMAGE_PRUNE_RECLAIM_RATIO}，
 *    最旧先剪（turn 升序、同轮面序），装不下即停（不跳拣，序完整）；不设龄闸；
 *  - ④file 块永不剪：候选收集走 collectImageBlocks（只认 type:'image'，
 *    attachment:file 预留位不在此域）。
 *
 * 视觉 token 估=**披露启发式**（官方 LlmImageRequestPricing 是 adapter 侧异步面，
 * 非本步可同步取）：有 dims 按瓦片面积 `max(85, ceil(w*h/750))`、无 dims 平
 * {@link IMAGE_VISUAL_TOKENS_FALLBACK}；§8.2 实测定标前以此账面（审计披露）。
 * 幂等由构造成立：桩形无 image 块 ⇒ 收集面天然为空，同面二次调用零发射。
 */
import type { Session } from '@deepseek-ai/dsh-session'
import { asSeq, asSeqs, detectOpenTurn, sessionEvents } from '../log-access.ts'
import type { PruneTxHost } from '../prune-tx.ts'
import type { SeqSet } from '../seq-bitset.ts'
import { DEFAULT_CHARS_PER_TOKEN } from '../constants.ts'
import { visibleCharStats } from '../budget.ts'
import { estTokensFromStats } from '../cjk.ts'
import type { EventLike } from './factor-atoms.ts'
import { indexCalls } from './factor-atoms.ts'
import { isImagePruneArmed } from './image-prune-arm.ts'
import { isRecallViewTool } from './recall-tools.ts'
import { buildImageStub, type ImagePathResolver } from './image-projection.ts'

/** 闸③限额比例：每笔压缩事务回收估算 ≤ 声明窗 × 本比例（设计稿 §3 固定比例）。 */
export const IMAGE_PRUNE_RECLAIM_RATIO = 0.25

/** 无 dims 图块的平估视觉 token（披露常数；§8.2 实测前口径，主流定价带保守上界）。 */
export const IMAGE_VISUAL_TOKENS_FALLBACK = 1000

/** 有 dims 图块的瓦片面积估（Anthropic 同款 tile 式：max(85, ceil(w·h/750))）。 */
export function estimateImageVisualTokens(ref: Record<string, unknown>): number {
  const w = ref.width
  const h = ref.height
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return IMAGE_VISUAL_TOKENS_FALLBACK
  }
  return Math.max(85, Math.ceil((Math.trunc(w) * Math.trunc(h)) / 750))
}

/** 窄宿主（循 SlimEmitHost 先例：engine 成员同名的结构子集，调用方直传）。 */
export interface ImagePruneHost {
  host: Pick<PruneTxHost, 'atomize' | 'log' | 'stateOf'>
  /** shadowed 集（组剪已带走的原子不在候选面）。 */
  shadowedSeqs(session: Session): SeqSet
  /** c4 路径 resolver 装配位（官方同款，缺席=无路径兜底桩）；ArgpEngine.ctx 接线。 */
  imageAttachmentAccess?: () => ImagePathResolver | null
}

export interface ImagePruneOutcome {
  /** 被 replace 的 R 原子数（面 seq 计数）。 */
  replacedAtoms: number
  /** 被桩替换的 image 枚数。 */
  prunedImages: number
  /** 本笔回收估算 tokens（闸③口径：视觉估 − 桩文本估，逐枚净和）。 */
  reclaimTokens: number
  /** 闸③本笔限额 tokens（遥测）。 */
  budgetTokens: number
}

const ZERO: ImagePruneOutcome = { replacedAtoms: 0, prunedImages: 0, reclaimTokens: 0, budgetTokens: 0 }

/**
 * 同 collectImageBlocks 遍历序（data.content → message.content → o.content 递归）
 * 把前 k 枚 image 块原位换成 makeStub 文本块（块位保留=多图展示序不漂）。
 * 就地改克隆，遍历一次消费一计数——与收集面同序 ⇒ k 语义逐枚对齐。
 */
function replaceFirstImageBlocks(data: Record<string, unknown>, k: number, makeStub: (block: Record<string, unknown>) => string): number {
  let left = k
  const scan = (blocks: unknown[]): void => {
    for (let i = 0; i < blocks.length && left > 0; i += 1) {
      const b = blocks[i]
      if (b === null || typeof b !== 'object') continue
      const o = b as Record<string, unknown>
      if (o.type === 'image') {
        blocks[i] = { type: 'text', text: makeStub(o) }
        left -= 1
        continue
      }
      if (Array.isArray(o.content)) scan(o.content as unknown[])
    }
  }
  if (Array.isArray(data['content'])) scan(data['content'] as unknown[])
  const msg = data['message'] as { content?: unknown } | undefined
  if (Array.isArray(msg?.content)) scan(msg.content as unknown[])
  return k - left
}

/**
 * 图剪步主入（compactIfNeeded 内、decide 之前调用；行臂闸内建——行关=空转零日志，
 * 与 slim-arrived 行闸同款 boot 期静态纪律）。异常由调用方兜（引擎薄方法 try/catch），
 * 本函数内部发射级异常逐枚吞并 warn（单枚坏形不炸整步）。
 */
export function imagePruneStepPlan(
  host: ImagePruneHost,
  session: Session,
  opts: { windowTokens: number; protectFromTurn: number },
): ImagePruneOutcome {
  if (!isImagePruneArmed()) return ZERO
  if (!Number.isFinite(opts.windowTokens) || opts.windowTokens <= 0) return ZERO
  const openTurn = detectOpenTurn(session)
  if (openTurn === null || openTurn < 0) {
    // 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达（2.2.2 教训现役，slim 同款）。
    host.host.log.info('[argp-image-prune] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本步跳过')
    return ZERO
  }
  const resolvePaths: ImagePathResolver = host.imageAttachmentAccess !== undefined
    ? (host.imageAttachmentAccess() ?? (() => undefined))
    : (() => undefined)
  const events = sessionEvents(session) as unknown as EventLike[]
  const shadowed = host.shadowedSeqs(session)
  const namesByCall = indexCalls(events)
  const budgetTokens = Math.ceil(opts.windowTokens * IMAGE_PRUNE_RECLAIM_RATIO)
  // 候选：面 R ∧ 非 shadowed ∧ 含 image 块 ∧ 过保留闸①②；序=turn 升序、同轮面序
  // （最旧先剪）。
  interface Cand { seq: number; turn: number; data: Record<string, unknown> }
  const cands: Cand[] = []
  for (const a of host.host.atomize(session)) {
    if (a.type !== 'R') continue
    if (shadowed.has(a.seq)) continue
    if (a.turn >= openTurn) continue // 闸①现场轮
    if (a.turn >= opts.protectFromTurn) continue // 闸①焦点轮（turn 制保守向）
    const cid = a.toolCallIds[0]
    if (typeof cid === 'string' && isRecallViewTool(namesByCall.get(cid)?.name ?? '')) continue // 闸②找回族
    const ev = events[a.seq] as { seq?: number; data?: Record<string, unknown> } | undefined
    if (ev?.seq !== a.seq || ev.data === undefined) continue // 稠密 seq 不变式（review #6）：错位即保守跳过
    cands.push({ seq: a.seq, turn: a.turn, data: ev.data })
  }
  cands.sort((x, y) => x.turn - y.turn || x.seq - y.seq)
  // 闸③：逐枚（原子内展示序）累计，装不下即停。收集在预算内完成，克隆/发射在后
  // （可抛工作全部推后进行，无半途状态）。
  const picked: Array<{ seq: number; data: Record<string, unknown>; stubCount: number }> = []
  let remaining = budgetTokens
  for (const c of cands) {
    if (remaining <= 0) break // 预算已耗尽：后续候选克隆后必取 0 枚，直接停（review #3）
    const data = structuredClone(c.data)
    const stubs: string[] = []
    for (const b of collectBlocksInOrder(c.data)) {
      const stub = buildImageStub(b, resolvePaths)
      const net = Math.max(0, estimateImageVisualTokens((b.attachment ?? {}) as Record<string, unknown>)
        - Math.ceil(stub.length / DEFAULT_CHARS_PER_TOKEN))
      if (net > remaining) break // 装不下即停（序完整，不跳拣）
      stubs.push(stub)
      remaining -= net
    }
    const took = stubs.length
    if (took === 0) continue
    const replaced = replaceFirstImageBlocks(data, took, () => stubs.shift() as string)
    if (replaced !== took) continue // 防御：收集/替换面失配（理论不可达，同序同域）
    picked.push({ seq: c.seq, data, stubCount: took })
  }
  if (picked.length === 0) return { ...ZERO, budgetTokens }
  let replacedAtoms = 0
  for (const p of picked) {
    try {
      session.append('tool/result', p.data as never, {
        surfaceOp: { op: 'replace', startSeq: asSeq(p.seq), endSeq: asSeq(p.seq) },
        sourceEventSeqs: asSeqs([p.seq]),
      })
      replacedAtoms += 1
    } catch (e: unknown) {
      host.host.log.warn('[argp-image-prune] 单枚 replace 被拒（跳过本枚）：seq=' + p.seq
        + ' ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  if (replacedAtoms === 0) return { ...ZERO, budgetTokens }
  const prunedImages = picked.reduce((n, p) => n + p.stubCount, 0)
  // 记账=桩文本入锚点全量重估（slim-emit 同构：防中间位替换副本被 delta 二次计价）。
  const rst = host.host.stateOf(session)
  const stats = visibleCharStats(session)
  rst.lastRealPromptTokens = Math.ceil(estTokensFromStats(stats.chars, stats.cjk))
  rst.lastRealOutTokens = 0
  rst.lastRealAnchorSeq = session.seq as unknown as number
  const reclaimTokens = budgetTokens - Math.max(0, remaining)
  host.host.log.info('[argp-image-prune] 图剪 ' + prunedImages + ' 枚图 / ' + replacedAtoms
    + ' 枚原子，估算回收 ~' + reclaimTokens + ' tokens（限额 ' + budgetTokens
    + '，openTurn=' + openTurn + '）')
  return { replacedAtoms, prunedImages, reclaimTokens, budgetTokens }
}

/** 收集遍历（与 replaceFirstImageBlocks/collectImageBlocks 同序同域）——预算内逐枚。 */
function collectBlocksInOrder(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const scan = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return
    for (const b of blocks) {
      if (b === null || typeof b !== 'object') continue
      const o = b as Record<string, unknown>
      if (o.type === 'image') out.push(o)
      scan(o.content)
    }
  }
  scan(data['content'])
  scan((data['message'] as { content?: unknown } | undefined)?.content)
  return out
}
