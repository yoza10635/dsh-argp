/**
 * 事件触发隐思考批（2026-12-07，thinking-hide.ts + engine.planThinkingHide）契约测试
 * ——真 Session（挂投影）+ FactorEngine 计划面（factor-slim.test.ts 同款宿主）。
 *
 * 契约一句话：压缩事务一旦成功，跨轮在面 assistant 的 reasoning 块**删**（零仿写面）、
 * 开轮出槽组**桩**（`[trunc·<seq>]` 逐枚唯一）、焦点槽内逐字保留；写通道 =
 * `plugin:argp/thinking-hide` ignorable 插件记录（appendPluginRecord——issue #5：
 * 裸 append 写不进 ignorable，未知类型非 ignorable 会被宿主格式校验整件拒收）
 * + 消息投影（宿主 assistant replace 双向锁死，见 thinking-hide.ts 头注裁定），
 * 日志逐字不动 ⇒「原文仍在日志里」。
 * 红线：开轮永不删块（官方带 tools 的开轮 reasoning_content 义务实锤）。
 * 兜底：400「reasoning_content 必须回传」执法 ⇒ 会话翻桩模式（补一枚 stub marker，
 * 后到覆盖先到）。
 *
 * 变异锁台账（TH；三面对齐 mutate.mjs EV-TH1..3）：
 *  TH1 裁决面锁：跨轮 del / 开轮出槽 stub / 槽内不点名 / 无组裸 A 出槽 stub；
 *      名额收缩（budget ⇒ quotaUsed=1）。变异：跨轮出槽混桩或开轮出 del ⇒ 红。
 *  TH2 投影字节序锁（live 路径）：del 后非 reasoning 块逐字节保真、reasoning 消失；
 *      stub 文本逐字节 `[trunc·seq]`；槽内逐字（与基线同文）；marker 不是 compaction
 *      事件（零 UI 回执）。变异：del 误伤 text/tool-call、stub 文本漂移 ⇒ 红。
 *  TH3 逐枚唯一锁：两枚 stub 文本互异且各含自身 seq（反仿写本体）。
 *      变异：桩文本改常量 ⇒ 红。
 *  TH4 红线不变量锁：targets 中不存在「mode=del ∧ turn ≥ openTurn」（独立于 TH1 的
 *      全量不变量）。变异：红线守卫摘除 ⇒ 红（EV-TH2）。
 *  TH5 覆盖幂等锁：同模式再计划 = 空手；stubMode 翻档 ⇒ 历史 del 覆盖者重新点名
 *      补桩、stub 覆盖者不再动（终形）。变异：覆盖账扫漏 ⇒ 重发洪泛/自愈失效。
 *  TH6 脏 marker 不炸锁：未知 seq / 非 assistant 目标 / 非法 mode ⇒ deriveMessages
 *      不抛且其余面逐字节不变（投影只跳不抛——折叠期抛 = 会话拒载）。
 *      变异：投影对脏数据 throw ⇒ 红（EV-TH3 面之一）。
 *  TH7 后到覆盖锁：del marker 后补 stub marker ⇒ 字段以桩形态补回（自愈重发形）。
 *  TH8 冷重放同解锁：全事件 seed 重开 + 投影 ⇒ derived 与 live 逐消息一致
 *      （覆盖账/marker 从日志重建 ⇒ resume 不追改也不欠改）。
 *  TH9 纯 reasoning 消息锁：del 后 content=[] ⇒ deriveEventMessage 判 null、整条
 *      离开 wire（不产空壳消息）；stub 侧永不整条消失（义务面）。
 *  TH10 400 签名谓词锁：docs 原句真、溢出报文假、undefined 假、大小写不敏感。
 *  TH11 让位不介入锁（裁定 2026-12-09，R 批一 G3）：外来压缩事务实证（无 `argp-` 前缀
 *      compaction/start）⇒ 让位会话 compaction/end **照常置闩**（机制面不变），但常规
 *      消费点全部让位早退 ⇒ hidePending 零消费、marker 零枚、模型面逐字节不变；
 *      控制组直调方法面真落 marker（方法体无门——400 臂可达性的另一面）⇒ 零消费
 *      源于调用方让位门而非夹具空转。变异：手动让位门摘除 ⇒ 红（EV-TH4）。
 *  TH12 ignorable 写入契约锁（issue #5·2.4.0 拒载事故）：marker 经 appendPluginRecord
 *      落笔 ⇒ 信封携 `ignorable: true`、类型名匹配 `^plugin:` 语法闸；全事件 seed 重开
 *      + 投影 ⇒ marker 仍被按名路由、面与 live 逐消息一致（未 ignorable 会被
 *      dsh-session-format-v3-to-v4 整件拒收，见 CHANGELOG）。夹具写通道与产线同源
 *      （commitMarker 走 appendPluginRecord，非裸 append）。
 *  TH13 产线 ignorable 锁：consumeThinkingHide → emitThinkingHide 产线写点落的 marker
 *      必须携 ignorable（TH12 锁宿主契约，本锁锁产线代码）。变异：写通道回拨裸
 *      session.append ⇒ 红（EV-TH5）。
 *  旧线纪律（CI oldest = 0.2.0-rc.1 树）：无 appendPluginRecord 通道 ⇒ 落笔锁
 *      TH2/3/5/6/7/8/9/11/12/13 按能力探测 skip（HIDE_SKIP），计划/谓词面
 *      TH1/TH4/TH10 照常。写通道探测走 namespace import——具名 import 缺失导出
 *      在 ESM 整模块崩载，2026-12-09 CI oldest 四格实锤。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import * as dshStore from '@deepseek-ai/dsh-session-store'
import { ArgpEngine } from '../src/argp-engine.ts'
import { FactorEngine, type FactorEngineHost } from '../src/factor/engine.ts'
import { detectOpenTurn, sessionEvents } from '../src/log-access.ts'
import {
  isThinkingObligation400, THINKING_HIDE_EVENT, thinkingHideProjection, thinkingHideStub,
} from '../src/thinking-hide.ts'

/**
 * 写通道能力探测（oldest CI 线 = 0.2.0-rc.1 树，与产线 argp-engine.ts 的
 * `appendPluginRecordSafe` 探测同纪律）：宿主 0.3 线通道在 `dsh-session-store`
 * （0.2 线在 dsh-session 且旧树无 store 包——oldest 臂将来复活须锚 ≥0.3 树的 tag，
 * 否则本 import 即崩载，CI 2026-12-09 教训同源）。具名 import 缺失的 ESM 导出会
 * **整模块崩载**（产线用 namespace import 规避的坑）。通道缺席树产线探测拒写 marker，夹具无从
 * 同源 ⇒ 依赖写通道的锁（TH2/3/5/6/7/8/9/11/12/13）在旧线 skip；计划面/谓词锁
 * （TH1/TH4/TH10）不落笔、照常跑。按能力探测而非 ARGP_OLDEST_DSH_LINE 环境变量
 * 判skip——锁的是通道真实存在性，环境变量撒谎即失真。
 */
const appendPluginRecord = (dshStore as unknown as {
  appendPluginRecord?: (session: Session, type: string, data: Record<string, unknown>) => unknown
}).appendPluginRecord
const HIDE_CHANNEL_MISSING = typeof appendPluginRecord !== 'function'
const HIDE_SKIP = HIDE_CHANNEL_MISSING
  ? '该宿主线无 appendPluginRecord 写通道（store 面探测空，产线拒写同源）'
  : false

async function makeHideEngine(): Promise<FactorEngine> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'hide test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  const host = engine as unknown as FactorEngineHost
  // focalTurns=2：让 turn2 的组进 rankable ⇒ 名额预算线可被小窗收缩（TH1 依赖）。
  return new FactorEngine(host, { slimMode: 'off', focalTurns: 2 })
}

/** 带 reasoning 的完整轮：每 step 一组 assistant(reasoning+text+tool-call)→call→result。 */
function buildGroups(session: Session, turn: number, callIds: string[], close: boolean): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '第' + turn + '轮指令' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  callIds.forEach((cid, i) => {
    const step = i + 1
    session.append('step/start', { turn, step } as never)
    session.append('assistant/message', {
      stream: [], turn, step,
      message: createAssistantMessage({
        source: { provider: 'test', model: 'test' },
        content: [
          { type: 'reasoning', text: '推理·' + cid + '·' + 'x'.repeat(80) },
          { type: 'text', text: 'doing ' + cid },
          { type: 'tool-call', id: cid, name: 'read', arguments: '{"file_path":"C:/Proj/' + cid + '.ts"}' } as never,
        ],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn, step, callId: cid, name: 'read', arguments: '{"file_path":"C:/Proj/' + cid + '.ts"}' } as never)
    session.append('tool/result', {
      turn, step,
      message: {
        role: 'tool', toolCallId: cid, isError: false,
        content: [{ type: 'text', text: 'result-' + cid + ' 内容' }],
        source: { kind: 'tool', callId: cid }, id: 'm_' + cid,
      },
    } as never, { surfaceOp: 'append' })
    session.append('step/end', { turn, step } as never)
  })
  if (close) session.append('turn/end', { turn, reason: { kind: 'completed' } } as never)
}

/** 开轮尾部裸 assistant（无 tool-call，只 reasoning+text）。 */
function appendBareAssistant(session: Session, turn: number, step: number, cid: string): void {
  session.append('step/start', { turn, step } as never)
  session.append('assistant/message', {
    stream: [], turn, step,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [
        { type: 'reasoning', text: '推理·' + cid + '·裸轮' },
        { type: 'text', text: 'doing ' + cid },
      ],
    }),
  } as never, { surfaceOp: 'append' })
}

async function makeHideSession(id: string): Promise<Session> {
  return mkSession(id, { projections: [thinkingHideProjection] })
}

/** 按 assistant 的 text 块找 seq（fixture 文本唯一）。 */
function findAssistantSeq(session: Session, textNeedle: string): number {
  for (const e of sessionEvents(session) as unknown as Array<{ seq: number; type: string; data?: { message?: { content?: Array<{ type?: string; text?: string }> } } }>) {
    if (e.type !== 'assistant/message') continue
    const blocks = e.data?.message?.content ?? []
    if (blocks.some(b => b.type === 'text' && b.text === 'doing ' + textNeedle)) return e.seq
  }
  throw new Error('fixture missing assistant for ' + textNeedle)
}

function findEventSeq(session: Session, type: string, pred: (data: Record<string, unknown>) => boolean): number {
  for (const e of sessionEvents(session) as unknown as Array<{ seq: number; type: string; data?: Record<string, unknown> }>) {
    if (e.type === type && pred(e.data ?? {})) return e.seq
  }
  throw new Error('fixture missing event ' + type)
}

/** 标准形：turn1/turn2 关闭轮各一组 + turn3 开轮 g3/g4/g5 三组 + 裸 A（step4）。 */
function buildStandard(session: Session): void {
  buildGroups(session, 1, ['c1'], true)
  buildGroups(session, 2, ['c2'], true)
  buildGroups(session, 3, ['c3', 'c4', 'c5'], false)
  appendBareAssistant(session, 3, 4, 'c6')
}

/** 派生面上按唯一 text 找 assistant 消息的 content 块（找不到 = null 判死）。 */
function derivedBlocks(session: Session, cid: string): Array<{ type?: string; text?: string }> | null {
  for (const msg of session.deriveMessages() as Array<{ role?: string; content?: unknown }>) {
    if (msg.role !== 'assistant') continue
    const blocks = (msg.content ?? []) as Array<{ type?: string; text?: string }>
    if (blocks.some(b => b.type === 'text' && b.text === 'doing ' + cid)) return blocks
  }
  return null
}

function reasoningTexts(blocks: Array<{ type?: string; text?: string }> | null): string[] {
  return (blocks ?? []).filter(b => b.type === 'reasoning').map(b => String(b.text))
}

/** 发一枚 marker（模拟消费点落笔）——与产线同源走 ignorable 插件记录通道（issue #5）。
 *  调用方全部带 HIDE_SKIP 门（旧线通道缺失即 skip，不可达本函数）。 */
function commitMarker(session: Session, targets: Array<{ seq: number; mode: 'del' | 'stub' }>): void {
  if (!appendPluginRecord) throw new Error('写通道缺失（oldest 线）——调用方门失效？')
  appendPluginRecord(session, THINKING_HIDE_EVENT, { targets })
}

test('TH1 裁决面：跨轮 del、开轮出槽 stub、槽内不点名、无组裸 A 出槽 stub', async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th1')
  buildStandard(s)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  const bySeq = new Map(plan.targets.map(t => [t.seq, t.mode]))
  assert.equal(bySeq.get(findAssistantSeq(s, 'c1')), 'del')
  assert.equal(bySeq.get(findAssistantSeq(s, 'c2')), 'del')
  assert.equal(bySeq.get(findAssistantSeq(s, 'c3')), 'stub')
  assert.equal(bySeq.get(findAssistantSeq(s, 'c4')), 'stub')
  // c5 = 最新一组的 A ⇒ 槽内（budget=0.3·50·4=60 chars ≪ 组均 ⇒ quotaUsed=1）不点名。
  assert.equal(bySeq.has(findAssistantSeq(s, 'c5')), false)
  assert.equal(bySeq.get(findAssistantSeq(s, 'c6')), 'stub')
  assert.deepEqual(
    { del: plan.stats.del, stub: plan.stats.stub, slot: plan.stats.slot, skipped: plan.stats.skipped },
    { del: 2, stub: 3, slot: 1, skipped: 0 },
  )
})

test('TH2 投影字节序：del 去块保真、stub 逐字节、槽内逐字、marker 非 compaction', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th2')
  buildStandard(s)
  // 基线：thinking 全在面。
  assert.equal(reasoningTexts(derivedBlocks(s, 'c1')).length, 1)
  const baseline = derivedBlocks(s, 'c5')
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan.targets)
  const evs = sessionEvents(s) as unknown as Array<{ type: string }>
  const last = evs[evs.length - 1]!
  assert.equal(last.type, THINKING_HIDE_EVENT)
  assert.equal(last.type.startsWith('compaction/'), false) // 零 UI 回执
  // del：reasoning 全消失，text/tool-call 逐字节。
  const after1 = derivedBlocks(s, 'c1')!
  assert.deepEqual(reasoningTexts(after1), [])
  assert.ok(after1.some(b => b.type === 'text' && b.text === 'doing c1'))
  assert.ok(after1.some(b => b.type === 'tool-call'))
  // stub：恰一枚、文本逐字节 `[trunc·seq]`。
  const stubSeq = findAssistantSeq(s, 'c3')
  const after3 = derivedBlocks(s, 'c3')!
  assert.deepEqual(reasoningTexts(after3), [thinkingHideStub(stubSeq)])
  assert.equal(after3[0]!.text, '[trunc·' + stubSeq + ']')
  assert.ok(after3.some(b => b.type === 'tool-call')) // 桩不动其它块
  // 槽内逐字：与基线同文（同序同文本）。
  assert.deepEqual(derivedBlocks(s, 'c5'), baseline)
})

test('TH3 逐枚唯一：桩文本互异且各含自身 seq', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th3')
  buildStandard(s)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan.targets)
  const t3 = reasoningTexts(derivedBlocks(s, 'c3'))[0]!
  const t4 = reasoningTexts(derivedBlocks(s, 'c4'))[0]!
  assert.notEqual(t3, t4)
  assert.equal(t3, '[trunc·' + findAssistantSeq(s, 'c3') + ']')
  assert.equal(t4, '[trunc·' + findAssistantSeq(s, 'c4') + ']')
})

test('TH4 红线不变量：targets 不存在「del ∧ 开轮」（开轮 reasoning_content 义务）', async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th4')
  buildStandard(s)
  const openTurn = detectOpenTurn(s)
  assert.equal(openTurn, 3)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50, stubMode: false })
  const turnBySeq = new Map<number, number>()
  for (const e of sessionEvents(s) as unknown as Array<{ seq: number; type: string; data?: { turn?: number } }>) {
    if (e.type === 'assistant/message' && typeof e.data?.turn === 'number') turnBySeq.set(e.seq, e.data.turn)
  }
  for (const t of plan.targets) {
    const turn = turnBySeq.get(t.seq)
    assert.notEqual(turn === undefined ? undefined : turn >= (openTurn ?? -9) && t.mode === 'del', true,
      '开轮组出现 del 目标 seq=' + t.seq)
  }
})

test('TH5 覆盖幂等：同模式空手；stubMode 翻档只重点名历史 del', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th5')
  buildStandard(s)
  const plan1 = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan1.targets)
  const plan2 = factor.planThinkingHide(s, { windowEffTokens: 50 })
  assert.deepEqual(plan2.targets, [])
  const plan3 = factor.planThinkingHide(s, { windowEffTokens: 50, stubMode: true })
  const bySeq = new Map(plan3.targets.map(t => [t.seq, t.mode]))
  // 历史 del 覆盖者（c1/c2）翻桩重发；历史 stub 覆盖者（c3/c4/c6）终形不动。
  assert.deepEqual([...bySeq.keys()].sort((a, b) => a - b),
    [findAssistantSeq(s, 'c1'), findAssistantSeq(s, 'c2')].sort((a, b) => a - b))
  assert.deepEqual([...new Set(bySeq.values())], ['stub'])
})

test('TH6 脏 marker 不炸：未知 seq/非 assistant/非法 mode 全跳，其余面逐字节不变', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th6')
  buildStandard(s)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan.targets)
  const before = JSON.stringify(sessionEvents(s).length >= 0 ? [...s.deriveMessages()] : [])
  const resultSeq = findEventSeq(s, 'tool/result', d => {
    const m = d['message'] as { toolCallId?: string } | undefined
    return m?.toolCallId === 'c1'
  })
  commitMarker(s, [
    { seq: 999_999, mode: 'del' },
    { seq: resultSeq, mode: 'del' },
    { seq: findAssistantSeq(s, 'c2'), mode: 'nope' as 'del' },
  ] as never)
  const after = JSON.stringify([...s.deriveMessages()])
  assert.equal(after, before)
})

test('TH7 后到覆盖：del 后补 stub marker ⇒ 字段以桩补回（自愈重发形）', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th7')
  buildStandard(s)
  const a1 = findAssistantSeq(s, 'c1')
  commitMarker(s, [{ seq: a1, mode: 'del' }])
  assert.deepEqual(reasoningTexts(derivedBlocks(s, 'c1')), [])
  commitMarker(s, [{ seq: a1, mode: 'stub' }])
  assert.deepEqual(reasoningTexts(derivedBlocks(s, 'c1')), ['[trunc·' + a1 + ']'])
})

test('TH8 冷重放同解：全事件 seed 重开 ⇒ derived 与 live 逐消息一致', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th8')
  buildStandard(s)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan.targets)
  const live = JSON.stringify([...s.deriveMessages()])
  const replay = await mkSession('th8-replay',
    { seed: [...sessionEvents(s)] as never, projections: [thinkingHideProjection] as never })
  assert.equal(JSON.stringify([...replay.deriveMessages()]), live)
})

test('TH9 纯 reasoning 消息：del 整条离面（不产空壳）；stub 侧字段必在', { skip: HIDE_SKIP }, async () => {
  const s = await makeHideSession('th9')
  s.append('turn/start', { turn: 1 })
  s.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '只想一下' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const step = 1
  s.append('step/start', { turn: 1, step } as never)
  s.append('assistant/message', {
    stream: [], turn: 1, step,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'reasoning', text: '纯粹思考·无正文' }],
    }),
  } as never, { surfaceOp: 'append' })
  s.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  const seq = findAssistantSeqPura(s)
  assert.ok(s.deriveMessages().length >= 2)
  commitMarker(s, [{ seq, mode: 'del' }])
  // 整条消失：derived 里不再有该消息（content=[] 判 null）。
  const still = (s.deriveMessages() as unknown as Array<{ role?: string; content?: Array<{ type?: string }> }>)
    .some(m => m.role === 'assistant' && (m.content ?? []).some(b => b.type === 'reasoning'))
  assert.equal(still, false)
  // stub 侧字段必在：del 后翻桩 ⇒ 头插一枚 `[trunc·seq]`（自愈重发形不整条消失）。
  commitMarker(s, [{ seq, mode: 'stub' }])
  const revived = (s.deriveMessages() as unknown as Array<{ role?: string; content?: Array<{ type?: string; text?: string }> }>)
    .filter(m => m.role === 'assistant')
  assert.equal(revived.length, 1)
  assert.deepEqual(revived[0]!.content, [{ type: 'reasoning', text: '[trunc·' + seq + ']' }])
  function findAssistantSeqPura(session: Session): number {
    for (const e of sessionEvents(session) as unknown as Array<{ seq: number; type: string }>) {
      if (e.type === 'assistant/message') return e.seq
    }
    throw new Error('no assistant')
  }
})

test('TH10 400 签名谓词：docs 原句真、溢出假、undefined 假、大小写不敏感', () => {
  assert.equal(isThinkingObligation400(
    'Error 400: The `reasoning_content` in the thinking mode must be passed back to the API.'), true)
  assert.equal(isThinkingObligation400(
    'error 400: the REASONING_CONTENT in the thinking mode must be passed back to the api.'), true)
  assert.equal(isThinkingObligation400(
    'This model\'s maximum context length is 8192 tokens. Please reduce the length of the messages.'), false)
  assert.equal(isThinkingObligation400(undefined), false)
  assert.equal(isThinkingObligation400(''), false)
})

interface YieldInternals {
  stateOf(session: Session): { hidePending: boolean }
  compactNow(agent: unknown, signal: AbortSignal): Promise<unknown>
  consumeThinkingHide(session: Session): void
}

test('TH11 让位不介入：外来事务照常置闩 ⇒ 常规消费零落笔；直调方法面照常落笔（控制组）', { skip: HIDE_SKIP }, async () => {
  // 夹具与 TH1..TH8 同款引擎（presetGuard 缺省开）；区别在事件经 ctx.emit 真走
  // `session/event` 监听器——置闩与外来实证都发生在监听器里，直调 internals 会绕过门。
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'hide test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  const internals = engine as unknown as YieldInternals
  const s = await makeHideSession('th11')
  buildStandard(s)
  // 外来压缩事务实证（preset-guard v2 级②）：compactionId 不带 `argp-` 前缀 ⇒
  // foreignCompactionSeen 闩上 ⇒ yieldedByPreset 整会话成立。合成事件带宿主同形
  // 日志序数（投影 drive 要 event.seq；监听器本身不读，序数只为穿过分发管道）。
  const lastSeq = Math.max(...(sessionEvents(s) as unknown as Array<{ seq: number }>).map(e => e.seq))
  // 合成事件不走类型化 emit 重载（SessionEvent 联合形不容合成体）——运行时分发同路。
  const emitEvent = (type: string, seq: number, data: Record<string, unknown>): void => {
    (ctx as unknown as { emit(name: string, ...args: unknown[]): void }).emit('session/event', s, { type, seq, data })
  }
  emitEvent('compaction/start', lastSeq, { compactionId: 'native-tx-1' })
  emitEvent('compaction/end', lastSeq + 1, { compactionId: 'native-tx-1' })
  // 机制面不变：置闩不查让位（监听器只写标志）——外来事务照常置闩。
  assert.equal(internals.stateOf(s).hidePending, true, '外来事务收尾照常置闩')
  // 后果面（裁定 2026-12-09：让位会话不介入）：手动 /compact 在 :1571 让位早退，
  // 事务尾消费点 :1625 不可达 ⇒ 零 marker 落账、面逐字节不变、闩原样挂着。
  const surfaceBefore = JSON.stringify([...s.deriveMessages()])
  const agent = {
    session: s, options: {},
    runMaintenance: async <T>(task: (sig: AbortSignal) => Promise<T>): Promise<T> => task(new AbortController().signal),
  }
  assert.equal(await internals.compactNow(agent, new AbortController().signal), null, '让位会话 /compact 空转 null')
  const countMarkers = (): number => (sessionEvents(s) as unknown as Array<{ type: string }>)
    .filter(e => e.type === THINKING_HIDE_EVENT).length
  assert.equal(countMarkers(), 0, '让位会话零隐（常规事务不介入）')
  assert.equal(JSON.stringify([...s.deriveMessages()]), surfaceBefore, '模型面逐字节不变')
  assert.equal(internals.stateOf(s).hidePending, true, '闩未被常规路消费')
  // 控制组：consumeThinkingHide 方法体自身无让位门（400 臂可达性即源于此）⇒ 直调
  // 照常落 marker——证明上面的零落笔来自调用方门，而非夹具空转/计划空手。
  internals.consumeThinkingHide(s)
  assert.equal(countMarkers(), 1, '控制组：方法面直调真落 marker')
  assert.equal(internals.stateOf(s).hidePending, false, '控制组：消费即清闩')
})


test('TH12 ignorable 写入契约（issue #5）：marker 信封携 ignorable:true、类型过 plugin: 语法闸、冷重放仍路由', { skip: HIDE_SKIP }, async () => {
  const factor = await makeHideEngine()
  const s = await makeHideSession('th12')
  buildStandard(s)
  const plan = factor.planThinkingHide(s, { windowEffTokens: 50 })
  commitMarker(s, plan.targets)
  // 信封契约：未知类型唯有 ignorable:true 才不被宿主格式校验整件拒收（issue #5 事故面）。
  const marker = (sessionEvents(s) as unknown as Array<{ type: string; ignorable?: boolean }>)
    .find(e => e.type === THINKING_HIDE_EVENT)
  assert.ok(marker, 'marker 未落账')
  assert.equal(marker.ignorable, true, 'marker 必须 ignorable:true，否则触发过隐思考的会话永久拒载')
  // 类型名语法闸（appendPluginRecord + 迁移器重命名目标态共同要求）。
  assert.match(THINKING_HIDE_EVENT, /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/)
  // 冷重放：全事件 seed 重开 + 投影 ⇒ ignorable marker 保留、按名路由、面与 live 逐消息一致。
  const live = JSON.stringify([...s.deriveMessages()])
  const replay = await mkSession('th12-replay',
    { seed: [...sessionEvents(s)] as never, projections: [thinkingHideProjection] as never })
  assert.ok((sessionEvents(replay) as unknown as Array<{ type: string }>)
    .some(e => e.type === THINKING_HIDE_EVENT), '冷重放 marker 未保留')
  assert.equal(JSON.stringify([...replay.deriveMessages()]), live)
})

test('TH13 产线 ignorable 锁（issue #5）：emitThinkingHide 经消费点落的 marker 必须携 ignorable', { skip: HIDE_SKIP }, async () => {
  // TH12 锁的是「appendPluginRecord 通道会写 ignorable」（宿主契约+夹具路）；本锁打的是
  // **产线代码**——consumeThinkingHide → emitThinkingHide 的真实写点（EV-TH5 变异靶）。
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'hide test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const internals = ctx.compaction as ArgpEngine as unknown as YieldInternals
  const s = await makeHideSession('th13')
  buildStandard(s)
  internals.stateOf(s).hidePending = true
  internals.consumeThinkingHide(s)
  const marker = (sessionEvents(s) as unknown as Array<{ type: string; ignorable?: boolean }>)
    .find(e => e.type === THINKING_HIDE_EVENT)
  assert.ok(marker, '产线消费点 marker 未落账')
  assert.equal(marker.ignorable, true, '产线写点必须走 appendPluginRecord——回拨裸 append 即 issue #5 毒事件回归')
})
