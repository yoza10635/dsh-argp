/**
 * 跨宿主事件日志兼容回归测试：锁定 `sessionEvents()` 的双分支 dispatch。
 *
 * 背景：dsh 0.1.2-alpha.4 的 breaking 重构 `27bf1039db refactor(session)!`
 * 移除了 `Session.events` getter（运行时 undefined），替代为 `snapshotEvents()`。
 * rc.2 仍有 `events` getter；**1.1.0 起支持基线上移到 0.1.5-rc.1（现为 0.2.x）**，
 * `events` 已彻底消失、`snapshotEvents()` 是唯一真实路径。`sessionEvents()`（src/log-access.ts）是
 * ARGP 全代码库唯一允许触碰事件日志的入口——全部调用点都经由它（A1：后端判别也收口在
 * 同文件的 `detectLogReadBackend`，`scripts/doctor.mjs` 另做宿主声明文件探针）。
 * 本测试把各条 dispatch 路径固化进 CI，任何宿主升级（新增/移除事件 API）都会在这里炸响：
 *
 *   1) modern 分支：宿主提供 `snapshotEvents` → 调它（且 `this` 绑定必须正确）
 *   2) modern 优先：两个 API 同时存在时必须走 `snapshotEvents`（防未来宿主
 *      保留 `events` 别名时静默走错分支）
 *   3) 当前基线实证：0.2.x 真 Session 只暴露 `snapshotEvents`、不暴露 `events`
 *      （2026-09-10 由 rc.2「回归 events getter」改写——前提已反转，见下）
 *   4) legacy 分支：无 `snapshotEvents` → 回退 `events` getter。该分支在受支持的
 *      基线上已不可达，用 stub 而非真 Session 覆盖（真 Session 不再有 events）
 *   5) 两者皆无 → throw（明确的版本不兼容报错，而非 undefined 级联崩溃）
 *   6) 后端判别 / 按位读取 / boot 探针（A1）：判别只有一处，`eventAt` 与 `sessionEvents`
 *      读同一快照，缺 API 时的报错点名契约与 doctor 补救
 *   7) seq↔下标对齐探针（P0-3 刀 5）：真宿主判 aligned；seq≠下标 / eventAt 解析分叉的
 *      stub 判 DIVERGED；宿主无 eventAt 或空日志如实 checked:false 不判定
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { detectLogReadBackend, eventAt, inspectLogAccess, probeSeqAlignment, sessionEvents } from '../src/log-access.ts'

test('sessionEvents: modern 分支调用 snapshotEvents 且 this 绑定正确', () => {
  // mock alpha.4 形态宿主：snapshotEvents 从 this 私有日志读快照——
  // 若 helper 用现代方法调用（modern()）而非 modern.call(session)，this 会丢失并抛错。
  const log = [
    { type: 'turn/start' as const, data: { turn: 1 } },
    { type: 'user/message' as const, data: { text: 'hello' } },
  ]
  let thisArg: unknown = null
  const modernSession = {
    _log: log,
    snapshotEvents(this: { _log: readonly { type: string; data: unknown }[] }) {
      thisArg = this
      if (!this._log) throw new Error('this binding lost: helper must call snapshotEvents.call(session)')
      return Object.freeze([...this._log]) as readonly { type: string; data: unknown }[]
    },
  } as unknown as Session
  const events = sessionEvents(modernSession)
  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'turn/start')
  assert.equal(thisArg, modernSession, 'snapshotEvents must be invoked with the session as this')
  assert.ok(Object.isFrozen(events), 'modern path must return a frozen snapshot')
})

test('sessionEvents: 两 API 并存时 modern 分支优先（防 legacy 别名静默接管）', () => {
  const modernSession = {
    snapshotEvents() { return Object.freeze(['modern']) },
    events: Object.freeze(['legacy']) as never,
  } as unknown as Session
  const events = sessionEvents(modernSession)
  assert.deepEqual([...events], ['modern'], 'snapshotEvents must win when both APIs exist')
})

test('sessionEvents: 0.2.x 真 Session 走 modern 分支（当前基线实证）', async () => {
  // 基线是 0.2.x：真 Session 只暴露 snapshotEvents，events getter 已移除。
  // 这条同时是"宿主再次改名/移除 snapshotEvents"的哨兵——届时本测试先炸。
  const session = await mkSession('session-events-compat')
  assert.equal(typeof session.snapshotEvents, 'function',
    'precondition: 0.2.x Session exposes snapshotEvents')
  assert.equal(typeof (session as { events?: unknown }).events, 'undefined',
    'precondition: 0.2.x Session no longer exposes the legacy events getter')
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'who ate the cookie?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })

  const events = sessionEvents(session)
  assert.equal(events.length, session.seq, 'modern path length must equal session.seq')
  assert.equal(events[0].type, 'turn/start')
  assert.ok(Object.isFrozen(events), 'snapshotEvents returns a frozen snapshot')

  // 快照语义：后续 append 不得增长已返回的数组
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'and the milk?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  assert.equal(events.length, 2, 'returned snapshot must not grow on later append')
  assert.equal(session.seq, 3, 'session.seq reflects the new append')
})

test('sessionEvents: legacy 分支回退 events getter（stub 覆盖，受支持基线上已不可达）', () => {
  // 该分支为 rc.2 时代残留的防御路径：0.1.5 真 Session 已无 events getter，
  // 故用 stub 固化其语义（长度与 seq 对齐），避免将来误删导致宿主形态回退时静默失守。
  const log = [
    { type: 'turn/start' as const, data: { turn: 1 } },
    { type: 'user/message' as const, data: { text: 'hello' } },
  ]
  const legacySession = {
    seq: 2,
    events: Object.freeze([...log]) as never,
  } as unknown as Session
  const events = sessionEvents(legacySession)
  assert.equal(events.length, 2, 'legacy path must read the events getter')
  assert.equal(events[0].type, 'turn/start')
  assert.ok(Object.isFrozen(events), 'legacy path must return a frozen snapshot')
})

test('sessionEvents: 两 API 皆无 → throw 明确的版本兼容错误', () => {
  const orphan = {} as unknown as Session
  assert.throws(
    () => sessionEvents(orphan),
    /neither events nor snapshotEvents/,
    'must fail loudly with an actionable version-compatibility error, not cascade from undefined',
  )
})

test('detectLogReadBackend: 判别集中在一处（modern / legacy / 皆无）', async () => {
  const real = await mkSession('log-read-backend')
  assert.equal(detectLogReadBackend(real), 'snapshotEvents', 'real Session must be detected as modern')

  const legacy = { seq: 0, events: Object.freeze([]) } as unknown as Session
  assert.equal(detectLogReadBackend(legacy), 'events', 'legacy stub must be detected through the events getter')

  assert.equal(detectLogReadBackend({} as unknown as Session), null, 'neither API must report null')
})

test('eventAt: 按 seq 取事件，越界返回 undefined（与宿主同义）', async () => {
  const session = await mkSession('log-read-event-at')
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }), { surfaceOp: 'append' })

  assert.equal(eventAt(session, 0)?.type, 'turn/start')
  assert.equal(eventAt(session, 1)?.type, 'user/message')
  assert.equal(eventAt(session, 2), undefined, 'out-of-range seq must return undefined, not throw')
  assert.equal(eventAt(session, 0), sessionEvents(session)[0], 'eventAt must read the same single snapshot')
})

test('inspectLogAccess: boot 探针报告后端与日志长度；缺 API 时报可行动错误', async () => {
  const session = await mkSession('log-read-inspect')
  session.append('turn/start', { turn: 1 })
  assert.deepEqual(inspectLogAccess(session), { backend: 'snapshotEvents', length: 1 })

  assert.throws(
    () => inspectLogAccess({} as unknown as Session),
    /requires synchronous session reads/,
    'probe must name the missing contract and the doctor remedy',
  )
})

// ── 7) seq↔下标对齐探针（P0-3 刀 5，观测面）────────────────────────────
// 本模块 at(seq)=snapshot()[seq] 的按位读假设 seq≡快照下标；探针与宿主权威解析器
// eventAt(seq) + 事件自带 seq 字段对账。分叉形态（fork 继承前缀/重编号）用 stub 实证，
// 真宿主判 aligned（当前基线事实）。

test('probeSeqAlignment: 真宿主 aligned（seq 从 0 连续、eventAt 读同一快照）', async () => {
  const session = await mkSession('seq-align-real')
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  assert.deepEqual(probeSeqAlignment(session), {
    checked: true, aligned: true, length: 2, headSeq: 0, tailSeq: 1,
  })
})

test('probeSeqAlignment: seq≠下标（fork 式偏移）判 DIVERGED，host 解析正确也照判', () => {
  // 事件自带 seq 从 100 起（宿主自身 eventAt 解析无误），但快照下标 0/1——
  // 本模块按位读 snapshot[seq] 会全体越界/错位，探针必须报分叉而不是被 eventAt 一致骗过。
  const log = Object.freeze([
    { type: 'turn/start', seq: 100, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 101, time: 2, data: { turn: 1 } },
  ])
  const session = {
    snapshotEvents: () => log,
    eventAt(seq: number) { return log.find(e => e.seq === seq) },
  } as unknown as Session
  assert.deepEqual(probeSeqAlignment(session), {
    checked: true, aligned: false, length: 2, headSeq: 100, tailSeq: 101,
  })
})

test('probeSeqAlignment: 下标对齐但宿主 eventAt 解析分叉，同样判 DIVERGED', () => {
  const log = Object.freeze([
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 2, data: { turn: 1 } },
  ])
  const session = {
    snapshotEvents: () => log,
    eventAt: (seq: number) => log[seq === 0 ? 1 : 0], // 解析到另一枚——宿主视图与快照错位
  } as unknown as Session
  const r = probeSeqAlignment(session)
  assert.equal(r.checked, true)
  assert.equal(r.aligned, false, 'eventAt 与快照对象同一性断裂必须判分叉')
})

test('probeSeqAlignment: 宿主无 eventAt / 空日志如实 checked:false（不造假绿也不假红）', async () => {
  const noResolver = { snapshotEvents: () => Object.freeze([{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }]) } as unknown as Session
  assert.deepEqual(probeSeqAlignment(noResolver), {
    checked: false, aligned: true, length: 1, headSeq: 0, tailSeq: 0,
  })
  const empty = await mkSession('seq-align-empty')
  assert.deepEqual(probeSeqAlignment(empty), {
    checked: false, aligned: true, length: 0, headSeq: undefined, tailSeq: undefined,
  })
})
