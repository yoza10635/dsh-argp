/**
 * 事件触发隐思考·计划面（纯计划；发射与投影见 `../thinking-hide.ts`）。
 *
 * 自 `factor/engine.ts` `FactorEngine.planThinkingHide` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；docblock 随本尊搬家，其中「触发接线在
 * ArgpEngine」指组合根侧，随 B2-1 改名现名 `Engine`，别名链不断）。窄宿主 =
 * `{ cfg.focalTurns, observe }` 结构子集；焦点尾窗复用 `focus-tail.ts`；
 * import 图零回边。`mutation-ledger` EV-TH2/TH3 两枚锚随迁本文件。
 */
import type { Session } from '@deepseek-ai/dsh-session'
import { detectOpenTurn, sessionEvents } from '../log-access.ts'
import { DEFAULT_CHARS_PER_TOKEN, FOCUS_GROUP_CAP, FOCUS_QUOTA_BUDGET_RATIO, FOCUS_QUOTA_GROUPS, FOCUS_TURN_SHARE_THRESHOLD } from '../constants.ts'
import type { Atom } from '../argp-types.ts'
import type { EventLike, RTagInput } from './factor-atoms.ts'
import { THINKING_HIDE_EVENT, type ThinkHideTarget } from '../thinking-hide.ts'
import { planFocusTail } from './focus-tail.ts'

export interface PlanThinkingHideHost {
  cfg: { focalTurns(): number }
  /** 观察路结构子集（原子集 + 面事实视图；返回含 cwd/账本图为协变兼容。
   *  image-prune §2-C2：barrier 消费面键视图——行关态=根图别名逐字节照旧）。 */
  observe(session: Session): { atoms: Atom[]; surfaceTagsBySeq: Map<number, RTagInput> }
}

/**
 * 事件触发隐思考·计划面（2026-12-07 批；发射与投影见 src/thinking-hide.ts，
 * 触发接线在 ArgpEngine——本方法是纯计划，供锁直测）。
 *
 * 裁决（用户 2026-12-07 定稿）：
 *  - **跨轮**在面 assistant（含 reasoning 块者）⇒ `del`（零仿写面）；`stubMode`
 *    （400 签名翻档后）⇒ `stub`；
 *  - **开轮焦点槽**内 ⇒ 逐字保留（工作台）。槽=复用 planFocusTail 的裁决形：
 *    升级态=最新 FOCUS_GROUP_CAP 组（focusSeqs 并入）；非升级态=开区按位置的
 *    最新 quotaUsed 组（名额=min(20, ⌊0.3·W_eff·cpt÷组均字符⌋)，窗未知回退 20）；
 *  - **开轮出槽**（含无组的裸 A）⇒ `stub`（红线：开轮永不删块，wire 义务实锤）；
 *  - 覆盖账从日志里既有 `plugin:argp/thinking-hide` marker 按序重建（del/stub 幂等跳过；
 *    `stubMode` 翻档 ⇒ 历史 del 覆盖者重新点名补桩，stub 为终形不再回翻）；
 *  - 畸形日志（openTurn=-1 号读不出）⇒ 空计划拒发（宁缺勿错，prune-tx 同纪律）。
 */
/**
 * 事件触发隐思考·计划面（2026-12-07 批；发射与投影见 src/thinking-hide.ts，
 * 触发接线在 ArgpEngine——本方法是纯计划，供锁直测）。
 *
 * 裁决（用户 2026-12-07 定稿）：
 *  - **跨轮**在面 assistant（含 reasoning 块者）⇒ `del`（零仿写面）；`stubMode`
 *    （400 签名翻档后）⇒ `stub`；
 *  - **开轮焦点槽**内 ⇒ 逐字保留（工作台）。槽=复用 planFocusTail 的裁决形：
 *    升级态=最新 FOCUS_GROUP_CAP 组（focusSeqs 并入）；非升级态=开区按位置的
 *    最新 quotaUsed 组（名额=min(20, ⌊0.3·W_eff·cpt÷组均字符⌋)，窗未知回退 20）；
 *  - **开轮出槽**（含无组的裸 A）⇒ `stub`（红线：开轮永不删块，wire 义务实锤）；
 *  - 覆盖账从日志里既有 `plugin:argp/thinking-hide` marker 按序重建（del/stub 幂等跳过；
 *    `stubMode` 翻档 ⇒ 历史 del 覆盖者重新点名补桩，stub 为终形不再回翻）；
 *  - 畸形日志（openTurn=-1 号读不出）⇒ 空计划拒发（宁缺勿错，prune-tx 同纪律）。
 */
export function planThinkingHidePlan(
host: PlanThinkingHideHost,
session: Session,
opts: { windowEffTokens?: number; stubMode?: boolean },
): {
  targets: ThinkHideTarget[]
  stats: { del: number; stub: number; slot: number; skipped: number; openTurn: number | null }
} {
  const events = sessionEvents(session) as unknown as EventLike[]
  const surfaceSeqs = [...session.surface.nodes] as unknown as number[]
  const openTurn = detectOpenTurn(session)
  const empty = { targets: [] as ThinkHideTarget[], stats: { del: 0, stub: 0, slot: 0, skipped: 0, openTurn } }
  if (openTurn !== null && openTurn < 0) return empty
  // 覆盖账（冷 resume 同路：marker 在日志里，扫出来即现行覆盖）。
  const covered = new Map<number, ThinkHideTarget['mode']>()
  for (const e of events) {
    if (e.type !== THINKING_HIDE_EVENT) continue
    const ts = (e.data as { targets?: unknown } | undefined)?.targets
    if (!Array.isArray(ts)) continue
    for (const t of ts) {
      if (t === null || typeof t !== 'object') continue
      const row = t as { seq?: unknown; mode?: unknown }
      if (typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq)) continue
      if (row.mode !== 'del' && row.mode !== 'stub') continue
      covered.set(row.seq, row.mode)
    }
  }
  const { atoms, surfaceTagsBySeq } = host.observe(session)
  const latestTurn = atoms.reduce((m, a) => Math.max(m, a.turn), 0)
  const focalTurns = host.cfg.focalTurns()
  const protectFromTurn = focalTurns > 0 ? latestTurn - focalTurns + 1 : Number.POSITIVE_INFINITY
  // 附件 barrier 从**面视图**取（与 engine decide 的 barrierSeqs 同源同键域——下游
  // planFocusTail 拿面 seq 查集，根键图下克隆漏检；image-prune §2-C2「只换值不换键
  // =虚设」勘正的 TH 侧同改。行关态视图=根图别名 ⇒ 逐字节照旧）。
  const barrierSeqs = new Set<number>()
  for (const [seq, input] of surfaceTagsBySeq) if (input.hasAttachment === true) barrierSeqs.add(seq)
  const focusTail = planFocusTail(atoms, surfaceSeqs, {
    protectFromTurn, cap: FOCUS_GROUP_CAP, latestTurn, shareThreshold: FOCUS_TURN_SHARE_THRESHOLD,
    quotaGroups: FOCUS_QUOTA_GROUPS, quotaBudgetRatio: FOCUS_QUOTA_BUDGET_RATIO,
    openTurn, charsPerToken: DEFAULT_CHARS_PER_TOKEN, attachmentSeqs: barrierSeqs,
    windowEffTokens: opts.windowEffTokens,
  })
  // 开区组（pos ≥ 首个 turn≥openTurn 的原子位置；与 planFocusTail 的 openFromPos
  // 同构）：非升级态槽=按位置最新 quotaUsed 组的 A；升级态再并入 focusSeqs（其
  // 本身=最新 cap 组 A+R）。无 tool-call 的裸 A 不成组 ⇒ 天然出槽。
  const atomBySeq = new Map<number, Atom>()
  for (const a of atoms) atomBySeq.set(a.seq, a)
  const posOf = new Map<number, number>()
  for (let i = 0; i < surfaceSeqs.length; i += 1) posOf.set(surfaceSeqs[i], i)
  let openFromPos = Number.POSITIVE_INFINITY
  if (openTurn !== null) {
    for (let i = 0; i < surfaceSeqs.length; i += 1) {
      const at = atomBySeq.get(surfaceSeqs[i])
      if (at !== undefined && at.turn >= openTurn) { openFromPos = i; break }
    }
  }
  const openGroupASeqs: number[] = []
  if (openTurn !== null) {
    for (const a of atoms) {
      if (a.type !== 'A' || a.toolCallIds.length === 0) continue
      const p = posOf.get(a.seq)
      if (p === undefined || p < openFromPos) continue
      openGroupASeqs.push(a.seq)
    }
    openGroupASeqs.sort((x, y) => (posOf.get(x) ?? 0) - (posOf.get(y) ?? 0))
  }
  const slotTarget = focusTail.escalated ? FOCUS_GROUP_CAP : focusTail.quotaUsed
  const slotASeqs = new Set<number>(openGroupASeqs.slice(Math.max(0, openGroupASeqs.length - slotTarget)))
  if (focusTail.escalated) for (const s of focusTail.focusSeqs) slotASeqs.add(s)
  const crossMode: ThinkHideTarget['mode'] = opts.stubMode === true ? 'stub' : 'del'
  const targets: ThinkHideTarget[] = []
  let del = 0
  let stub = 0
  let slot = 0
  let skipped = 0
  for (const seq of surfaceSeqs) {
    const ev = events[seq]
    if (ev?.type !== 'assistant/message') continue
    const message = (ev.data as { message?: { content?: unknown; turn?: unknown } } | undefined)?.message
    const content = message?.content
    if (!Array.isArray(content) || !content.some(b => b !== null && typeof b === 'object'
      && (b as { type?: unknown }).type === 'reasoning')) continue
    const atom = atomBySeq.get(seq)
    const turn = atom?.turn ?? (typeof message?.turn === 'number' ? message.turn : undefined)
    if (turn === undefined) continue // 轮号读不出 ⇒ 不臆测（prune-tx 拒发同纪律）
    if (openTurn !== null && turn >= openTurn) {
      if (slotASeqs.has(seq)) { slot += 1; continue }
      if (covered.get(seq) === 'stub') { skipped += 1; continue } // 桩=终形，重发同文无增益
      targets.push({ seq, mode: 'stub' })
      stub += 1
      continue
    }
    const c = covered.get(seq)
    if (c === 'stub' || (c === 'del' && crossMode === 'del')) { skipped += 1; continue }
    targets.push({ seq, mode: crossMode })
    if (crossMode === 'del') del += 1
    else stub += 1
  }
  return { targets, stats: { del, stub, slot, skipped, openTurn } }
}
