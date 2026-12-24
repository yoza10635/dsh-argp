/**
 * image-prune 设计稿 v5 §2-C2／§8.8 双 map 拆线行为锁（2026-12-24 开工 c2 批）。
 *
 * 旗标是进程级 boot 期静态事实（factor/image-prune-arm.ts）——本文件独立进程顺序
 * 执行 ⇒ N 系列「行关态」是本进程头的确定态，`armImagePrune()` 装臂在其后，O 系列
 * 全部行开态（slim-arrived-row.test.ts 三态分翼同谱）。
 *
 * 锁面（编号对设计稿）：
 *  - N1 行关态恒等别名：observe 两面图=同一引用（字节红线的结构锁）；
 *  - N2 行关态=日志驱动旧行为复现（spike/33 三拍逐拍入锁）：无图可剪 / 含图 null /
 *    图剪 replace 后仍 null（宿主 pruner 切片克隆 root∉shadowed，无条件构视图会让
 *    混合引擎余面今日漂移——此锁证伪该捷径）；对照臂同时钉纯折根并集的形④
 *    （普组剪 shadowed 恒含根 ⇒ 新旧判据逐形一致）；
 *  - O3 行开面视图形状：克隆进视图拿面事实（resultText=桩文/hasAttachment=false/
 *    sizeChars=面长度），标签键恒日志面（tool/turn/callId/preview/hasImage 继承），
 *    浅拷贝不污染根（RTags 共享引用纪律）；非克隆节点值=根条目同一引用（零漂移）；
 *  - O4 旗翻（C2 本体：附件硬保从面取证）+ ③′ 终态五断言（设计 §8.8）：plan 非空 ∧
 *    克隆与根离面 ∧ 检查点替换 ∧ tag 键集不变（attachment:image 仍可查）∧ 真重载
 *    （宿主 strict 加载链 + 冷重放 entryOf(root) 非空、标签路命中、preview=日志面锁①）；
 *  - O5 slim 混合夹具（锁③：slim-emit 发射形 prune+原位 replace 克隆=占位符克隆，
 *    root∈shadowed ⇒ 锁②不入视图；根照常入账=旧判据恒等）；
 *  - O6 形②（纯图剪无 prune 事件 ⇒ 不入账本；克隆在候选面=图剪后进组剪的前提）；
 *  - O7 行组件形制与数据锁（name/apply/无 inject + exports 子路径 + locale 双卡），
 *    并钉灰度期发布形：bundle patch **不含**本行（缺省先关）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog as formatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { assertReleasedV4Relationships, assertV4RowAdmission } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { mkSession } from './helpers/mk-session.ts'
import { FACTOR_COMPACTED_MARKER } from '../src/constants.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { FactorEngine } from '../src/factor/engine.ts'
import { armImagePrune, isImagePruneArmed } from '../src/factor/image-prune-arm.ts'
import { eventText, rawEventText, sessionEvents } from '../src/log-access.ts'
import * as rowMod from '../src/image-prune-row.ts'

const IMG_PAYLOAD = 'IMG R payload '.repeat(600) // 8400 字符，spike/33 同料
const STUB = 'IMG R payload [image pruned by dsh-argp, view it again with read_image("C:/x/01c8.png") rather than rerun the tool call]'

async function boot(): Promise<{ engine: ArgpEngine; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'c2 lock' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50 } as never)
  const engine = ctx.compaction as ArgpEngine
  return { engine, factor: engine.factor }
}

/**
 * spike/33 夹具的 V4 生命周期全量形（宿主 assertV4LifecycleRelationships 门槛：
 * turn/start→user→step/start→assistant→tool/call→tool/result→step/end→turn/end，
 * 焦点轮 turn 2 保持开放=压缩时机同构）：turn1 大 R（可含 image 块）+ turn2 焦点轮。
 */
async function buildSession(id: string, withImage: boolean): Promise<{
  session: Session; rSeq: number; uSeq: number; aSeq: number; focusSeq: number
}> {
  const session = await mkSession(id)
  // 折叠序（Relationships）：turn/start 与 step/start 非面事件先开轮步，system/message
  // 才能既满足 requireStep 又占「受保护首面头」（surface 空时 append ⇒ protectedHead）。
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 } as never)
  // V4 形制 system/message（assertV4SystemMessageFields：turn/step 皆 positive +
  // message{role:'system', source{kind}, content[]}）。
  session.append('system/message', {
    turn: 1, step: 1,
    message: {
      id: 'am_sys', role: 'system',
      source: { kind: 'system-prompt' }, // assertV4MessageSources：每枚持久消息都要 producer-owned kind
      content: [{ type: 'text', text: 'persona' }],
    },
  } as never, { surfaceOp: 'append' })
  const uSeq = session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text: '任务 '.repeat(300) }], source: { kind: 'user' } }), turn: 1,
  } as never, { surfaceOp: 'append' }).seq
  const aSeq = session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing read' },
        { type: 'tool-call', id: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/img.ts' }) } as never],
    }),
  } as never, { surfaceOp: 'append' }).seq
  session.append('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/img.ts' }) } as never)
  const rSeq = session.append('tool/result', {
    turn: 1, step: 1,
    message: {
      role: 'tool', toolCallId: 'c1', isError: false,
      content: [{ type: 'text', text: IMG_PAYLOAD }, ...(withImage ? [{ type: 'image' } as never] : [])],
      source: { kind: 'tool', callId: 'c1' }, id: 'm_c1',
    },
  } as never, { surfaceOp: 'append' }).seq
  session.append('step/end', { turn: 1, step: 1 } as never)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  // 焦点轮（turn 2 开放——压缩时机同构：被剪轮已闭）
  session.append('turn/start', { turn: 2 })
  session.append('step/start', { turn: 2, step: 1 } as never)
  session.append('assistant/message', {
    stream: [], turn: 2, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'focus' },
        { type: 'tool-call', id: 'c2', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/focus.ts' }) } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 2, step: 1, callId: 'c2', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/focus.ts' }) } as never)
  const focusSeq = session.append('tool/result', {
    turn: 2, step: 1,
    message: {
      role: 'tool', toolCallId: 'c2', isError: false,
      content: [{ type: 'text', text: 'FOCUS CONTENT' }],
      source: { kind: 'tool', callId: 'c2' }, id: 'm_c2',
    },
  } as never, { surfaceOp: 'append' }).seq
  session.append('step/end', { turn: 2, step: 1 } as never)
  return { session, rSeq, uSeq, aSeq, focusSeq }
}

/**
 * 图剪生产形（C1 裁定）：**非剪枝**原位 replace——无 compaction/prune、无 bracket，
 * 面只留桩文本（图字节在盘上，文字面在场）。克隆 root≠self ∧ root∉shadowed。
 */
function imageReplace(session: Session, rSeq: number): number {
  const ev = session.append('tool/result', {
    turn: 1, step: 1,
    message: {
      role: 'tool', toolCallId: 'c1', isError: false,
      content: [{ type: 'text', text: STUB }],
      source: { kind: 'tool', callId: 'c1' }, id: 'm_c1',
    },
  } as never, { surfaceOp: { op: 'replace', startSeq: rSeq as never, endSeq: rSeq as never }, sourceEventSeqs: [rSeq as never] } as never)
  return ev.seq
}

/** slim-emit :89-121 发射形逐字复刻：start+summary+prune[orig]+原位 replace+end ⇒ 占位符克隆。 */
function slimShapeReplace(session: Session, rSeq: number): number {
  const cid = 'argp-slim-fixture'
  const start = session.append('compaction/start', { compactionId: cid, turn: 2 } as never)
  session.append('compaction/summary', {
    compactionId: cid, turn: 2,
    summary: [{ type: 'text', text: 'fixture summary' }],
    shadowedRange: { start: rSeq, end: rSeq },
    shadowedSeqs: [rSeq],
    shadowedTokenCount: 2100,
    provider: 'argp', model: 'deterministic-guards',
  } as never)
  const prune = session.append('compaction/prune', {
    shadowedRange: { start: rSeq as never, end: rSeq as never },
    shadowedSeqs: [rSeq as never],
    shadowedTokenCount: 2100,
  } as never)
  const ev = session.append('tool/result', {
    turn: 1, step: 1,
    message: {
      role: 'tool', toolCallId: 'c1', isError: false,
      content: [{ type: 'text', text: STUB }],
      source: { kind: 'tool', callId: 'c1' }, id: 'm_c1',
    },
  } as never, {
    surfaceOp: { op: 'replace', startSeq: rSeq as never, endSeq: rSeq as never },
    sourceEventSeqs: [start.seq, prune.seq, rSeq as never],
  } as never)
  session.append('compaction/end', { compactionId: cid, turn: 2 } as never)
  return ev.seq
}

/** factor-v4-reload.test.ts 同款宿主完整加载链（strict + transformed）。 */
function reloadThroughHostLoadChain(session: Session): void {
  const s = session as unknown as { header: Record<string, unknown>; inheritedEventCount: number }
  const headerRow = formatCatalog.encodeCurrentHeader({ ...s.header, delegationDepth: 0 } as never, s.inheritedEventCount)
  const rows = [headerRow, ...session.snapshotEvents().map(e => formatCatalog.encodeCurrentEvent(e as never))]
  const restore = formatCatalog.createRestore(rows[0], { recovery: 'strict', validation: 'transformed' })
  for (let i = 1; i < rows.length; i += 1) {
    assertV4RowAdmission(rows[i], KNOWN_SESSION_EVENT_TYPES)
    restore.decodeRow(rows[i])
  }
  assertReleasedV4Relationships(restore.finish(), KNOWN_SESSION_EVENT_TYPES)
}

const onSurface = (s: Session, seq: number): boolean =>
  (s.surface.nodes as unknown as number[]).includes(seq)
/** 面域计数（snapshotEvents=append-only 全日志，组剪后原件/克隆/checkpoint 并存在
 *  日志里；③ 断言的是**面**形态，必须走 surface.nodes）。 */
const surfaceCountType = (s: Session, type: string): number => {
  const evs = sessionEvents(s) as unknown as Array<{ type: string }>
  return (s.surface.nodes as unknown as number[]).filter(n => evs[n]?.type === type).length
}

// ── N 系列：行关态（本进程头的确定态，装臂之前）──────────────────────────────

test('N1 行关态恒等别名锁：observe 两面图同一引用（字节红线结构位）', async () => {
  assert.equal(isImagePruneArmed(), false, '前置：本进程旗标未装（关态=进程缺省态）')
  const { engine, factor } = await boot()
  const { session } = await buildSession('c2-n1', true)
  engine.bindSession(session)
  const obs = factor.observe(session)
  assert.equal(obs.surfaceTagsBySeq, obs.ledgerTagsBySeq, '行关 ⇒ 视图=根图字面别名（非内容相等，是同一对象）')
})

test('N2 行关态=日志驱动旧行为复现（spike/33 三拍入锁）+ 形④ 普组剪恒等入账', async () => {
  // 拍①（对照）：无图夹具行关可剪——同时钉形④：prune-tx 组剪 shadowed 恒含根，
  // 纯折根并集与旧判据 shadowed.has(seq) 在此形逐字节一致。
  const { engine: e1, factor: f1 } = await boot()
  const { session: sCtrl, rSeq: rCtrl } = await buildSession('c2-n2-ctrl', false)
  e1.bindSession(sCtrl)
  assert.notEqual(f1.compactIfNeeded(sCtrl, 100_000), null, '无图基线必须出剪（夹具可剪，下面 null 归因附件）')
  assert.ok(f1.ledgerForRecall(sCtrl).hasEntry(rCtrl), '形④：普组剪根照常入账（新旧判据恒等）')
  // 拍②：含图硬保在场。
  const { engine: e2, factor: f2 } = await boot()
  const { session: sImg, rSeq } = await buildSession('c2-n2-img', true)
  e2.bindSession(sImg)
  assert.equal(f2.compactIfNeeded(sImg, 100_000), null, '含图 R 硬保在场 ⇒ 不出剪（预期）')
  // 拍③：图剪 replace 后**仍 null**——行关态视图=根图别名，克隆拿不到面事实、
  // 连候选都不进（根已离面）。此锁钉死「无条件构视图」捷径：宿主原生 pruner 的
  // 切片克隆同形（root∉shadowed），照此今日就漂移混合引擎余面。
  imageReplace(sImg, rSeq)
  assert.equal(f2.compactIfNeeded(sImg, 100_000), null, '行关 ⇒ 日志驱动不变：含图根事实仍卡位（字节红线）')
})

// ── 装臂：此后全部行开态（旗标进程级不回退）──────────────────────────────────

test('O2 装臂：armImagePrune 幂等置真', () => {
  armImagePrune()
  armImagePrune()
  assert.equal(isImagePruneArmed(), true)
})

// ── O 系列：行开态 ────────────────────────────────────────────────────────────

test('O3 行开面视图形状锁：克隆拿面事实、标签恒日志面、浅拷贝不污染根', async () => {
  const { engine, factor } = await boot()
  const { session, rSeq, focusSeq } = await buildSession('c2-o3', true)
  engine.bindSession(session)
  const cloneSeq = imageReplace(session, rSeq)
  const obs = factor.observe(session)
  assert.notEqual(obs.surfaceTagsBySeq, obs.ledgerTagsBySeq, '行开 ⇒ 两图分离（不再是别名）')
  const root = obs.ledgerTagsBySeq.get(rSeq)
  const face = obs.surfaceTagsBySeq.get(cloneSeq)
  assert.ok(root !== undefined && face !== undefined, '根在根图（日志真相）、克隆在面图（候选面域）')
  assert.ok(!obs.surfaceTagsBySeq.has(rSeq), '根已离面 ⇒ 面图无根键（视图域=面原子）')
  // 面事实随面：桩文本、无附件、sizeChars=面长度
  assert.equal(face.seq, cloneSeq)
  assert.equal(face.resultText, STUB, 'resultText=面文本（桩）')
  assert.equal(face.hasAttachment, false, 'hasAttachment 从面取证：桩面无图块 ⇒ 旗落')
  assert.equal(face.tags.sizeChars, STUB.length, 'sizeChars=面 resultText 长度')
  // 标签键恒日志面：克隆与根共享标签语义（剪图不改召回地址）
  assert.equal(face.tool, root.tool)
  assert.equal(face.turn, root.turn)
  assert.equal(face.callId, root.callId)
  assert.equal(face.preview, root.preview, 'preview 恒日志面（标签键=召回地址纪律）')
  assert.equal(face.tags.hasImage, true, 'hasImage 标签随根继承（attachment:image 地址不变）')
  // 浅拷贝纪律：face.tags 是新对象，根 RTags 零污染
  assert.notEqual(face.tags, root.tags, 'tags=浅拷贝（共享引用原地改=污染账本，五轮 P0-②）')
  assert.equal(root.tags.sizeChars, IMG_PAYLOAD.length, '根 tags.sizeChars 未被面值污染')
  // 非克隆节点=根条目同一引用（无克隆面上零漂移）
  const focus = obs.ledgerTagsBySeq.get(focusSeq)
  assert.ok(focus !== undefined && obs.surfaceTagsBySeq.get(focusSeq) === focus, '无克隆节点值=根条目同一引用')
})

test('O4 旗翻（C2 本体）+ ③′ 终态五断言（真重载 + 锁① 发射侧承重位）', async () => {
  const { engine, factor } = await boot()
  const { session, rSeq, uSeq, aSeq, focusSeq } = await buildSession('c2-o4', true)
  engine.bindSession(session)
  const cloneSeq = imageReplace(session, rSeq)
  // ① plan 非空：附件硬保改从面取证 ⇒ 桩面组剪接管（spike/33 对照臂同料可剪）。
  const res = factor.compactIfNeeded(session, 100_000)
  assert.notEqual(res, null, '行开 ⇒ 旗翻：图剪克隆文字面随组剪离场（C2 成立面）')
  // ② 克隆与根离面 + 判别位：shadowed 含克隆而不含根——旧判据 shadowed.has(根)
  //    在此形必漏账，纯折根并集补上（形③=新形本体）。
  const shadowed = factor.shadowedSeqs(session)
  assert.ok(shadowed.has(cloneSeq) && !shadowed.has(rSeq), 'shadowed=克隆不=根：形③判别位')
  assert.ok(!onSurface(session, cloneSeq) && !onSurface(session, rSeq), '克隆与根都离面')
  // ③ 检查点替换：组剪生产形=保 user 工作台、剪 A+R（shadowed=[a, clone]）、面插
  //    checkpoint user（FACTOR_COMPACTED_MARKER）；焦点轮 R 留守。
  assert.ok(onSurface(session, uSeq) && !onSurface(session, aSeq), '原 user 保留（工作台），assistant 离面')
  const faceUsers = (session.surface.nodes as unknown as number[])
    .map(n => eventText(session, n as never) ?? '')
    .filter(t => t.includes(FACTOR_COMPACTED_MARKER))
  assert.equal(faceUsers.length, 1, '面上恰一枚 checkpoint（检查点替换在场）')
  assert.equal(surfaceCountType(session, 'tool/result'), 1, 'turn1 组离场后面上只剩焦点轮 R')
  assert.ok(onSurface(session, focusSeq), '焦点轮 R 未受波及')
  // ④ tag 键集不变：attachment:image 经根日志面入账仍可查（剪图/组剪不改地址）。
  const ledger = factor.ledgerForRecall(session)
  assert.ok(ledger.hasEntry(rSeq), '根入账（折根并集形③）')
  assert.ok(ledger.vocabularyRows('attachment', 20).rows.some(r => r.key === 'attachment:image'),
    'attachment:image 键在场（锁①：入账值=根日志面 tags）')
  const q = ledger.queryPruned({ labels: ['attachment:image'], limit: 5 })
  assert.ok(q.rows.some(r => r.rootSeq === rSeq), 'attachment:image 标签路命中根')
  // ④′ 锁① 发射侧承重位：入账 preview=日志面原文头，不是桩文本。
  const entry = q.rows.find(r => r.rootSeq === rSeq)
  assert.ok(entry !== undefined && !JSON.stringify(entry).includes('image pruned'),
    '入账面=日志真相（preview 不得带桩措辞——桩只在面上）')
  // ⑤a 真重载：我们发射的日志过宿主 strict 完整加载链（append-only 原件不动）。
  reloadThroughHostLoadChain(session)
  const raw = rawEventText(session, rSeq)
  assert.ok(raw !== null && raw.text === IMG_PAYLOAD, '日志原件逐字仍可取回（召回正文源）')
  // ⑤b 真重载重建路：第二引擎冷重放（resume 同构）⇒ entryOf(根) 非空、标签路命中。
  const { engine: e2, factor: f2 } = await boot()
  e2.bindSession(session)
  f2.observe(session)
  const l2 = f2.ledgerForRecall(session)
  assert.ok(l2.entryOf(rSeq) !== null, '冷重放 entryOf(根) 非空（与在线同路，ZT6）')
  assert.ok(l2.queryPruned({ labels: ['attachment:image'], limit: 5 }).rows.some(r => r.rootSeq === rSeq),
    '冷重放标签路命中（键集一致）')
})

test('O5 slim 混合夹具锁③（占位符克隆不入候选面域，锁②；根入账=旧判据恒等）', async () => {
  const { engine, factor } = await boot()
  const { session, rSeq } = await buildSession('c2-o5', true)
  engine.bindSession(session)
  const cloneSeq = slimShapeReplace(session, rSeq)
  const obs = factor.observe(session)
  assert.ok(!obs.surfaceTagsBySeq.has(cloneSeq), '占位符克隆（root∈shadowed）不入视图——锁②：视图不复活 shadowed 原子')
  assert.ok(!obs.surfaceTagsBySeq.has(rSeq), '根被 shadowed 不入视图')
  const shadowed = factor.shadowedSeqs(session)
  assert.ok(shadowed.has(rSeq), 'slim 形 shadowed 恒含根（旧判据同集）')
  assert.ok(factor.ledgerForRecall(session).hasEntry(rSeq), '根照常入账（形①恒等，slim 双栖面零扰动）')
})

test('O6 形② 纯图剪不入账本（图剪自身非释放），但克隆在候选面（进组剪前提）', async () => {
  const { engine, factor } = await boot()
  const { session, rSeq } = await buildSession('c2-o6', true)
  engine.bindSession(session)
  const cloneSeq = imageReplace(session, rSeq)
  const obs = factor.observe(session)
  assert.ok(obs.surfaceTagsBySeq.has(cloneSeq), '行开：纯图剪克隆在候选面')
  assert.ok(!factor.ledgerForRecall(session).hasEntry(rSeq),
    '无 prune 事件 ⇒ 不入被剪账本（图剪=文本替换非释放；释放由后续组剪记账）')
})

test('O7 行组件形制与数据锁：name/apply/无 inject + exports 子路径 + 灰度期 bundle 不含本行', () => {
  assert.equal(rowMod.name, 'argp-image-prune', '组件名=行 id')
  assert.equal(typeof rowMod.apply, 'function')
  assert.equal((rowMod as unknown as { inject?: unknown }).inject, undefined, '行零依赖：缝=叶子旗标不走 DI')
  rowMod.apply({ logger: () => ({ info: () => {} }) } as unknown as Context)
  rowMod.apply({} as unknown as Context) // 无 logger 面也不得抛
  assert.equal(isImagePruneArmed(), true, 'apply ⇒ 旗标在位（幂等不回退）')
  const exportsMap = (JSON.parse(readFileSync('package.json', 'utf8')) as { exports: Record<string, string> }).exports
  assert.equal(exportsMap['./image-prune'], './lib/image-prune-row.js', '子路径导出指向 lib 形制')
  assert.equal(exportsMap['./image-prune/locale/en.json'], './locale/image-prune/en.json', '行 locale en 资源导出在位')
  assert.equal(exportsMap['./image-prune/locale/zh.json'], './locale/image-prune/zh.json', '行 locale zh 资源导出在位')
  for (const lang of ['en', 'zh']) {
    const meta = (JSON.parse(readFileSync(`locale/image-prune/${lang}.json`, 'utf8')) as { meta?: Record<string, string> }).meta
    assert.ok(meta !== undefined && (meta.title ?? '').trim() !== '' && (meta.description ?? '').includes('read_image'),
      lang + ' 行文案=title+description（含 read_image 找回通道）')
  }
  const patch = readFileSync('cordis.patch.yml', 'utf8')
  assert.ok(!patch.includes('argp-image-prune'),
    '灰度期发布形：bundle patch 不含本行（缺省先关；启用=path profile 层 insert，翻批收口时随批入 bundle）')
})
