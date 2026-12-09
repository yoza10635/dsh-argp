/**
 * 焦点尾窗计划（纯函数）：焦点整轮 → 尾窗收窄的降级计划面。
 *
 * 自 `factor/engine.ts` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：本尊即顶层纯函数，
 * `FocusTailPlan` + `planFocusTail` 原文搬家）。消费方 = `decide` 焦点降级臂与
 * `plan-thinking-hide.ts`；engine 保留 import + re-export（测试既有 import 路径
 * 不变，锁面零改动）。除 `Atom` 类型外零依赖——叶子模块，import 图零回边。
 */
import type { Atom } from '../argp-types.ts'

export interface FocusTailPlan {
  /** 是否触发降级（最新轮 A/R 占比 ≥ 阈值且该轮协议组数 > cap）。 */
  escalated: boolean
  /** 降级后的焦点原子集（最新 cap 组 A + 全部 live R）；未降级时为空集。 */
  focusSeqs: Set<number>
  /** 焦点区内（最近 focalTurns 轮）协议组总数（遥测）。 */
  groupCount: number
  /** 最新轮协议组数（触发判据原料）。 */
  latestTurnGroupCount: number
  /** 最新轮 A/R 字节 / 全部 A/R 字节。 */
  latestTurnShare: number
  /**
   * A1 降级带候选（2.2.1 包二，**仅非升级态**）：超出焦点名额的组（barrier/附件组豁免
   * 不占名额；open 区组不入带）。本函数只管位置与组形；**事实门**（全组 defined R 均
   * 被 superseded 判死）在 decide 裁决。升级态为空。
   */
  demotedGroups: number[][]
  /** δ·W_eff 收缩后本笔实际生效的名额数（遥测；窗未知 = 固化 N）。
   *  注意：升级态 cap=10 路径获胜，本字段仍是 δ 折算值（计算先于 cap 分流）——
   *  纯计算量非生效量；升级态 demotedGroups=[] 且 [argp-quota] 行不发（band=0），
   *  观察哨不会读到幻影名额。 */
  quotaUsed: number
}

/**
 * 焦点尾窗规划（2026-11-13 用户裁定）：**只在最新轮自身过大时**把焦点从整轮
 * 降级为该轮最新的至多 `cap` 个 A+R 协议组。正常轮（占比 <阈值或组数 ≤cap）
 * 原样返回 escalated=false，硬保护/组剪/排序全部走现行 turn 判据（零行为变化）。
 *
 * 判据用 A/R 字节占比作代理（本轮真实 token 密度未知；用户原话"最后一轮上下文
 * 占比超过已有的一半"）。组按 A 的 surface 位置排序，取最新 cap 组；焦点集含
 * A 与其全部 live R（闭包，组不拆分）。
 *
 * 2.2.1 包二（A1）追加：非升级态下产出**降级带候选**（超出焦点名额的旧组）——
 * 位置门放宽，事实门（superseded 判死）在 decide 裁决；升级态走原 cap 路径字节不变。
 */
export function planFocusTail(
  atoms: readonly Atom[],
  surfaceSeqs: readonly number[],
  opts: {
    protectFromTurn: number; cap: number; latestTurn: number; shareThreshold: number
    /** A1 名额（2.2.1）：非升级态硬保护的尾部组数 N（δ 收缩前上界）与折算参数。 */
    quotaGroups: number; openTurn: number | null; charsPerToken: number
    /** 附件 R 的 seq（barrier 面）：附件组豁免——不占名额、永不入降级带。 */
    attachmentSeqs: ReadonlySet<number>; quotaBudgetRatio: number
    /** W_eff（token）；未知/≤0 ⇒ 名额不收缩（manual 无快照回退 N）。 */
    windowEffTokens?: number
  },
): FocusTailPlan {
  const empty: FocusTailPlan = {
    escalated: false, focusSeqs: new Set(), groupCount: 0, latestTurnGroupCount: 0, latestTurnShare: 0,
    demotedGroups: [], quotaUsed: opts.quotaGroups,
  }
  if (!Number.isFinite(opts.protectFromTurn) || opts.cap <= 0) return empty
  const atomBySeq = new Map<number, Atom>()
  let allChars = 0
  let latestChars = 0
  for (const a of atoms) {
    // U 也入位置表：focalFromPos 要落在本轮 user 消息之后，clone A/R 的 turn=0
    // 才能被位置线收进焦点区（占比仍只算 A/R，U 不是可剪面）。
    atomBySeq.set(a.seq, a)
    if (a.type !== 'A' && a.type !== 'R') continue
    allChars += a.text.length
    if (a.turn === opts.latestTurn) latestChars += a.text.length
  }
  const latestTurnShare = allChars > 0 ? latestChars / allChars : 0
  // 位置守卫：焦点区起点 = 首个 turn ≥ 边界的 surface 位置（覆盖 clone turn=0）。
  let focalFromPos = Number.POSITIVE_INFINITY
  for (let i = 0; i < surfaceSeqs.length; i += 1) {
    const atom = atomBySeq.get(surfaceSeqs[i] as number)
    if (atom !== undefined && atom.turn >= opts.protectFromTurn) { focalFromPos = i; break }
  }
  if (!Number.isFinite(focalFromPos)) return { ...empty, latestTurnShare }
  const posOf = new Map<number, number>()
  for (let i = 0; i < surfaceSeqs.length; i += 1) posOf.set(surfaceSeqs[i] as number, i)
  const rByCall = new Map<string, Atom[]>()
  for (const a of atoms) {
    if (a.type !== 'R' || a.toolCallIds[0] === undefined) continue
    const cid = a.toolCallIds[0] as string
    const list = rByCall.get(cid)
    if (list === undefined) rByCall.set(cid, [a])
    else list.push(a)
  }
  const groups: { aSeq: number; turn: number; pos: number; seqs: number[] }[] = []
  for (const a of atoms) {
    if (a.type !== 'A' || a.toolCallIds.length === 0) continue
    const pos = posOf.get(a.seq)
    if (pos === undefined || pos < focalFromPos) continue
    const defined = a.toolCallIds.flatMap(cid => rByCall.get(cid) ?? [])
    groups.push({ aSeq: a.seq, turn: a.turn, pos, seqs: [a.seq, ...defined.map(r => r.seq)] })
  }
  groups.sort((a, b) => a.pos - b.pos)
  const latestTurnGroupCount = groups.filter(g => g.turn >= opts.latestTurn).length
  const escalated = latestTurnGroupCount > opts.cap && latestTurnShare >= opts.shareThreshold
  const focusSeqs = new Set<number>()
  if (escalated) {
    for (const g of groups.slice(-opts.cap)) for (const seq of g.seqs) focusSeqs.add(seq)
  }
  // A1 降级带（2.2.1 包二，仅非升级态）：open 区组不入带（本轮协议现场）；附件组豁免
  // 不占名额（附件本就不可文本召回，位置保护对它是恒保护）。可排名组按位置从新到旧
  // 取最新 quotaUsed 组仍硬保护，更旧的进候选带——**事实门**（全组 R 判死）在 decide
  // 裁决，这里只出位置与组形。名额 = min(N, ⌊δ·W_eff·cpt / 组均字节⌋)，下限 1；
  // 窗未知/折算不可得 ⇒ 回退 N（manual/无快照字节兼容旧形态）。
  let openFromPos = Number.POSITIVE_INFINITY
  if (opts.openTurn !== null) {
    for (let i = 0; i < surfaceSeqs.length; i += 1) {
      const atom = atomBySeq.get(surfaceSeqs[i] as number)
      if (atom !== undefined && atom.turn >= opts.openTurn) { openFromPos = i; break }
    }
  }
  const rankable = groups.filter(g =>
    g.pos < openFromPos && !g.seqs.some(s => opts.attachmentSeqs.has(s)))
  const rankableChars = rankable.reduce((n, g) =>
    n + g.seqs.reduce((m, s) => m + (atomBySeq.get(s)?.text.length ?? 0), 0), 0)
  const avgGroupChars = rankable.length > 0 ? rankableChars / rankable.length : 0
  const budgetChars = opts.windowEffTokens !== undefined && opts.windowEffTokens > 0
    && opts.charsPerToken > 0 && avgGroupChars > 0
    ? opts.quotaBudgetRatio * opts.windowEffTokens * opts.charsPerToken
    : undefined
  const quotaUsed = budgetChars === undefined
    ? opts.quotaGroups
    : Math.max(1, Math.min(opts.quotaGroups, Math.floor(budgetChars / avgGroupChars)))
  const demotedGroups = escalated ? []
    : rankable.slice(0, Math.max(0, rankable.length - quotaUsed)).map(g => [...g.seqs])
  return {
    escalated, focusSeqs, groupCount: groups.length, latestTurnGroupCount, latestTurnShare,
    demotedGroups, quotaUsed,
  }
}
