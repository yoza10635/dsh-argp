/**
 * image-prune 设计稿 v5 §3/§4 图剪本体行为锁（2026-12-24 开工 c4a 批）。
 *
 * 旗标进程级 boot 期静态（factor/image-prune-arm.ts）——本文件独立进程顺序执行
 * ⇒ S 系列单元锁与 N 系列（行关态）在装臂前跑完，G/O 系列全部行开态（c2/c3 同谱）。
 * 图剪步臂闸在 image-prune.ts 步内，engine.imagePruneStep 薄方法直调 = 裁判锁
 * 直调位（组剪解耦，测保留闸①②③④与桩形）。
 *
 * 锁面：
 *  - S1/S2 buildImageStub 桩形红线（整行 ≤320/固定段 ≤140/无路径兜底/长路径退兜底）
 *    + 视觉 token 估（瓦片式/平估缺省）；
 *  - N1 行关图剪步空转（零事件、面字节零扰动，缺省红线）；
 *  - G1 核心剪姿：无路径兜底桩逐字 + 原位 replace 身份保持（callId/id/source）+
 *    面节点换代 + 锚点全量重估；
 *  - G2 闸①现场轮：open 轮与焦点轮（latestTurn）在保，最旧闭轮进剪；
 *  - G3 闸③限额+最旧先剪：预算装下前二枚、第三枚装不下即停（不跳拣）；
 *  - G4 闸②找回族：read_image 闭轮结果带图不剪（isRecallViewTool 无条件豁免）；
 *  - G5 闸④file 恒不剪：image+file 混原子只换 image 块，file 块逐字在场；
 *  - G6 幂等：二次图剪步零发射（桩形无 image 块由构造成立）；
 *  - O1 compactIfNeeded e2e：图剪先于组剪入事务（decide 见桩后面）、日志含桩克隆。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { FactorEngine, IMAGE_GUIDE_SENTENCE, arrivedGuideText, withImageGuide } from '../src/factor/engine.ts'
import { armImagePrune } from '../src/factor/image-prune-arm.ts'
import { sessionEvents } from '../src/log-access.ts'
import { IMAGE_STUB_MAX_CHARS, buildImageStub } from '../src/factor/image-projection.ts'
import { estimateImageVisualTokens } from '../src/factor/image-prune.ts'
import { D1_STUB_RULE, D1_STUB_LINE_PREFIX, ProseCondenser, d1StubsPreserved } from '../src/factor/prose-condenser.ts'
import { classifyUaAtom } from '../src/factor/ua-input.ts'
import type { Atom } from '../src/argp-types.ts'

// ── S 系列：桩形单元锁（无引擎，纯函数）──────────────────────────────────────

const BLOCK = { type: 'image', attachment: { attachmentId: 'sha256:abcdef', name: 'shot.png', width: 1024, height: 640, mediaType: 'image/png' } }

test('S1 buildImageStub 形制红线：路径行逐字/无路径兜底/长路径退兜底（绝不截路径）/段省略', () => {
  const withPath = buildImageStub(BLOCK, () => 'C:\\Users\\x\\.dsh\\attachments\\v1\\objects\\ab\\cdef')
  assert.equal(withPath,
    '[image pruned by dsh-argp, view it again with read_image(file_path="C:/Users/x/.dsh/attachments/v1/objects/ab/cdef") rather than rerun the tool call, "shot.png" (1024x640)]')
  assert.equal(buildImageStub(BLOCK, () => undefined),
    '[image pruned by dsh-argp, no read-only path is available for it — do not rerun the tool call, "shot.png" (1024x640)]')
  assert.equal(buildImageStub(BLOCK, () => { throw new Error('host exploded') }).includes('no read-only path'), true,
    'resolver 炸=兜底形')
  const long = buildImageStub(BLOCK, () => 'D:/' + 'x'.repeat(400) + '/shot.png')
  assert.ok(long.includes('no read-only path'), '超 320 整行预算 ⇒ 退无路径兜底（截半截路径=编造可得性）')
  assert.ok(long.length <= IMAGE_STUB_MAX_CHARS)
  const fixed = '[image pruned by dsh-argp, view it again with read_image(file_path="") rather than rerun the tool call, "" ()]'.length
  assert.ok(fixed <= 140, '固定文案段（除路径/name/WxH）≤140：' + fixed)
  assert.equal(buildImageStub({ type: 'image', attachment: { attachmentId: 'sha256:ff' } }, () => undefined)
    .includes('"sha256:ff"]'), true, 'name 兜底链 + 维度段省略 + 无 () 空段')
  assert.ok(buildImageStub({ type: 'image' }, () => 'E:/a.png').includes('"a.png"'.replace('"a.png"', '"image"')),
    '无 attachment 末位兜底名')
  assert.ok(buildImageStub({ type: 'image', attachment: { name: 'x'.repeat(60) } }, () => undefined)
    .includes('"' + 'x'.repeat(40) + '"'), 'name 截 40（共享 helper 组）')
})

test('S2 视觉 token 估：瓦片面积式 max(85, ceil(w·h/750))，假维度/缺席 ⇒ 平估 1000', () => {
  assert.equal(estimateImageVisualTokens({ width: 1024, height: 640 }), 874)
  assert.equal(estimateImageVisualTokens({ width: 10, height: 10 }), 85, '下限 85（单瓦片）')
  assert.equal(estimateImageVisualTokens({}), 1000)
  assert.equal(estimateImageVisualTokens({ width: -5, height: 640 }), 1000)
})

// ── 引擎夹具（V4 生命周期全量形，c3 buildSess 同谱多闭轮+图/文件/file 块形）─────

interface GroupSpec {
  turn: number; callId: string; file: string; text: string
  tool?: string
  image?: boolean
  fileBlock?: boolean
}

function payload(seed: string): string { return seed + ' PAYLOAD '.repeat(40) }

async function buildSess(id: string, closed: GroupSpec[], focus: GroupSpec): Promise<{
  session: Session; byCall: Map<string, number>
}> {
  const session = await mkSession(id)
  const byCall = new Map<string, number>()
  let headDone = false
  const group = (g: GroupSpec, open: boolean): void => {
    const tool = g.tool ?? 'read'
    session.append('turn/start', { turn: g.turn })
    session.append('step/start', { turn: g.turn, step: 1 } as never)
    if (!headDone) {
      headDone = true
      session.append('system/message', {
        turn: g.turn, step: 1,
        message: { id: 'am_sys', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'persona' }] },
      } as never, { surfaceOp: 'append' })
      session.append('user/message', {
        ...createUserMessage({ content: [{ type: 'text', text: '任务 '.repeat(200) }], source: { kind: 'user' } }), turn: g.turn,
      } as never, { surfaceOp: 'append' })
    }
    session.append('assistant/message', {
      stream: [], turn: g.turn, step: 1,
      message: createAssistantMessage({
        source: { provider: 'test', model: 'test' },
        content: [{ type: 'text', text: 'doing ' + tool },
          { type: 'tool-call', id: g.callId, name: tool, arguments: JSON.stringify({ file_path: g.file }) } as never],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn: g.turn, step: 1, callId: g.callId, name: tool, arguments: JSON.stringify({ file_path: g.file }) } as never)
    const rSeq = session.append('tool/result', {
      turn: g.turn, step: 1,
      message: {
        role: 'tool', toolCallId: g.callId, isError: false,
        content: [
          { type: 'text', text: g.text },
          ...(g.image === true
            ? [{ type: 'image', attachment: { attachmentId: 'sha256:0a1b2c3d4e5f6789', name: 'screenshot "today".png', width: 1024, height: 640, mediaType: 'image/png' } } as never]
            : []),
          ...(g.fileBlock === true
            ? [{ type: 'file', attachment: { attachmentId: 'sha256:file0001', name: 'report.pdf', mediaType: 'application/pdf' } } as never]
            : []),
        ],
        source: { kind: 'tool', callId: g.callId }, id: 'm_' + g.callId,
      },
    } as never, { surfaceOp: 'append' }).seq
    byCall.set(g.callId, rSeq)
    session.append('step/end', { turn: g.turn, step: 1 } as never)
    if (!open) session.append('turn/end', { turn: g.turn, reason: { kind: 'completed' } } as never)
  }
  for (const g of closed) group(g, false)
  group(focus, true)
  return { session, byCall }
}

async function boot(): Promise<{ engine: ArgpEngine; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'c4 lock' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50 } as never)
  const engine = ctx.compaction as ArgpEngine
  return { engine, factor: engine.factor }
}

/** 图剪步直调（薄方法=裁判锁直调位；窗 8000 ⇒ 闸③预算 2000 tokens）。 */
function pruneStep(factor: FactorEngine, session: Session, windowTokens = 8000): void {
  factor.imagePruneStep(session, windowTokens)
}

const STUB_NO_PATH = '[image pruned by dsh-argp, no read-only path is available for it — do not rerun the tool call, "screenshot today.png" (1024x640)]'

/** 日志内该 callId 的当前面 tool/result 节点（面扫描，clone 换代后=克隆 seq）。 */
function faceResult(session: Session, callId: string): { seq: number; data: Record<string, unknown> } | null {
  const surface = new Set([...session.surface.nodes] as unknown as number[])
  const events = sessionEvents(session) as unknown as readonly unknown[]
  let found: { seq: number; data: Record<string, unknown> } | null = null
  for (let s = 0; s < events.length; s += 1) {
    const ev = events[s] as { type?: string; data?: Record<string, unknown> } | undefined
    if (ev?.type !== 'tool/result' || !surface.has(s)) continue
    const msg = ev.data?.['message'] as { toolCallId?: string } | undefined
    if (msg?.toolCallId === callId) found = { seq: s, data: ev.data as Record<string, unknown> }
  }
  return found
}

/** 面节点的 message 形（content/toolCallId/id/source）。 */
function msgOf(face: { data: Record<string, unknown> }): {
  content: Array<Record<string, unknown>>; toolCallId: string; id?: string; source?: { kind: string; callId: string }
} {
  return face.data['message'] as never
}

// ── N 系列：行关态（装臂前，进程缺省态）──────────────────────────────────────

test('N1 行关图剪步空转：零事件零扰动（含 open 轮/焦点轮在保的字节红线由构造）', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-n1',
    [{ turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('OLD'), image: true }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  const seqBefore = session.seq
  pruneStep(factor, session)
  assert.equal(session.seq, seqBefore, '行关 ⇒ 零发射（臂闸在步内）')
  const dump = JSON.stringify(sessionEvents(session))
  assert.ok(!dump.includes('[image pruned by dsh-argp'), '行关日志零桩痕')
})

test('N2 行关 D1 探针门控：含图 U 仍 barrier ⇒ 首 run 破段、仅散点不浓缩零调用', async () => {
  const { ctx, internals } = await bootD()
  const session = await mkProseSess('c4-n2')
  ;(internals as { bindSession(s: Session): void }).bindSession(session)
  appendUserImg(session, '先看这张截图：' + '散'.repeat(100), 1)
  appendGroupD(session, 1, 'c1', 'bash', '{"command":"ls"}', 'R1-' + 'out'.repeat(60))
  appendUserD(session, '焦点轮：' + '焦'.repeat(100), 2)
  appendGroupD(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/z.ts"}', '焦点活体')
  let calls = 0
  const prose = new ProseCondenser(ctx, internals as never, {
    focalTurns: 1,
    complete: async () => { calls += 1; return '不该被调用的摘要' },
  })
  const result = await prose.condense(session, { provider: 't', model: 'm' }, 100)
  assert.equal(result, null, '行关 ⇒ 图 U=barrier 破段 ⇒ 无整轮段不动作')
  assert.equal(calls, 0, '行关零 LLM 调用（探针两字段缺席，字节红线由构造）')
})

test('N3 行关指南恒等：withImageGuide 恒等、arrived 指南零追加（挂载句行闸由构造）', () => {
  const probe = 'Narrative prose. Rules: never reconstruct.'
  assert.equal(withImageGuide(probe), probe, '行关 ⇒ 纯函数恒等')
  const bare = arrivedGuideText('')
  assert.ok(!bare.includes('Images pruned by dsh-argp'), '行关不出图剪指南句')
  assert.ok(bare.includes('the live vocabulary (list_labels)'), 'arrived 底座改写点现行')
})

test('O0 装臂：此后本进程全部行开态（c3 O0 同谱——节点 test 串行调度保证 N 系先跑完）', () => {
  armImagePrune()
})

test('G1 核心剪姿：兜底桩逐字 + 原位 replace 身份保持 + 面换代 + 锚点重估', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c4-g1',
    [{ turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('OLD'), image: true }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  const rSeq = byCall.get('r1') as number
  const seqBefore = session.seq
  pruneStep(factor, session)
  assert.ok(session.seq > seqBefore, '恰发射替换事件')
  const face = faceResult(session, 'r1')
  assert.ok(face !== null, '面节点存在')
  assert.notEqual(face!.seq, rSeq, '面节点=replace 克隆（本体离场）')
  const content = msgOf(face!).content
  assert.equal(content.length, 2, '原文 text 块在场 + image → 桩 text 块（块位保留）')
  assert.equal(content[0]?.text, payload('OLD'), '原文逐字')
  assert.equal(content[1]?.type, 'text')
  assert.equal(content[1]?.text, STUB_NO_PATH, '无路径兜底桩逐字（testkit 无 attachments 服务）')
  assert.equal(msgOf(face!).toolCallId, 'r1', 'callId 逐字（assertToolResultRewrite）')
  assert.equal(msgOf(face!).id, 'm_r1', '消息 id 逐字')
  assert.deepEqual(msgOf(face!).source, { kind: 'tool', callId: 'r1' }, 'source 逐字')
  const rt = engine.stateOf(session)
  assert.equal(rt.lastRealAnchorSeq, session.seq, '锚点=桩后日志尾（全量重估，slim-emit 同构）')
})

test('G2 闸①现场轮：open 轮在保（focalTurns=1 时焦点线=latestTurn=open 轮，双支同覆），旧闭轮进剪', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-g2',
    [
      { turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('T1'), image: true },
      { turn: 2, callId: 'r2', file: 'C:/Proj/b.png', text: payload('T2'), image: true },
    ],
    { turn: 3, callId: 'f1', file: 'C:/Proj/c.png', text: 'FOCUS', image: true })
  pruneStep(factor, session)
  // protectFromTurn = latestTurn(3) − 1 + 1 = 3 ⇒ turn1/turn2 皆可剪（焦点轮=open 轮本身）。
  assert.ok(JSON.stringify(msgOf(faceResult(session, 'r1')!).content).includes('pruned by dsh-argp'), 'turn1 旧闭轮剪')
  assert.ok(JSON.stringify(msgOf(faceResult(session, 'r2')!).content).includes('pruned by dsh-argp'), 'turn2 非焦点闭轮亦剪')
  assert.ok(!JSON.stringify(msgOf(faceResult(session, 'f1')!).content).includes('pruned by dsh-argp'),
    'turn3=open∧焦点轮在保（≥openTurn 与 ≥protectFromTurn 双支同覆）')
})

test('G3 闸③限额+最旧先剪：预算 2000 装下前二枚（874−桩估），第三枚装不下即停', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-g3',
    [
      { turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('T1'), image: true },
      { turn: 2, callId: 'r2', file: 'C:/Proj/b.png', text: payload('T2'), image: true },
      { turn: 3, callId: 'r3', file: 'C:/Proj/c.png', text: payload('T3'), image: true },
    ],
    { turn: 4, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  // 预算=8000×0.25=2000；每枚净估 874−ceil(119/3.5)=840 → 二枚 1680，第三枚 840>320 停。
  pruneStep(factor, session)
  assert.ok(JSON.stringify(faceResult(session, 'r1')!.data).includes('pruned by dsh-argp'), '最旧先剪 ①')
  assert.ok(JSON.stringify(faceResult(session, 'r2')!.data).includes('pruned by dsh-argp'), '最旧先剪 ②')
  assert.ok(!JSON.stringify(faceResult(session, 'r3')!.data).includes('pruned by dsh-argp'), '装不下即停（不跳拣，序完整）')
})

test('G4 闸②找回族：read_image 闭轮结果带图不剪（isRecallViewTool 无条件豁免）', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-g4',
    [
      { turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: 'viewed', image: true, tool: 'read_image' },
      { turn: 2, callId: 'r2', file: 'C:/Proj/b.png', text: payload('OLD'), image: true },
    ],
    { turn: 3, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  pruneStep(factor, session)
  assert.ok(!JSON.stringify(faceResult(session, 'r1')!.data).includes('pruned by dsh-argp'),
    'read_image 结果=找回证据在场，闭轮亦不剪（剪之=找回面自噬）')
  assert.ok(JSON.stringify(faceResult(session, 'r2')!.data).includes('pruned by dsh-argp'), '普通工具同位进剪（对照组）')
})

test('G5 闸④file 恒不剪：image+file 混原子只换 image 块，file 块逐字在场', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-g5',
    [{ turn: 1, callId: 'r1', file: 'C:/Proj/a.pdf', text: payload('OLD'), image: true, fileBlock: true }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  pruneStep(factor, session)
  const content = msgOf(faceResult(session, 'r1')!).content
  assert.equal(content.length, 3, 'text 原文 + 桩 text + file 块原样')
  assert.equal(content[0]?.type, 'text')
  assert.equal(content[1]?.text, STUB_NO_PATH)
  assert.deepEqual(content[2], { type: 'file', attachment: { attachmentId: 'sha256:file0001', name: 'report.pdf', mediaType: 'application/pdf' } },
    'file 块逐字节在场（attachment:file 预留位域不碰）')
})

test('G6 幂等：二次图剪步零发射（桩形无 image 块由构造成立）', async () => {
  const { factor } = await boot()
  const { session } = await buildSess('c4-g6',
    [{ turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('OLD'), image: true }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  pruneStep(factor, session)
  const seqMid = session.seq
  pruneStep(factor, session)
  assert.equal(session.seq, seqMid, '同面二次调用零事件')
})

// ── O 系列：事务内接线 e2e ───────────────────────────────────────────────────

test('O1 compactIfNeeded 事务内图剪先于组剪：decide 见桩后面，日志含桩克隆', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c4-o1',
    [{ turn: 1, callId: 'r1', file: 'C:/Proj/a.png', text: payload('OLD'), image: true }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  factor.compactIfNeeded(session, 4000, { windowEffTokens: 8000 })
  const dump = JSON.stringify(sessionEvents(session))
  assert.ok(dump.includes('pruned by dsh-argp'), '图剪步入压缩事务（compactIfNeeded 内 decide 前）')
  // 桩后 R 已无附件旗 ⇒ 组剪同调用可见（C2 旗翻）：r1 或留桩在面、或随组剪入账，二者皆合法，
  // 唯「带图活体仍在面」非法。
  const face = faceResult(session, 'r1')
  if (face !== null) {
    assert.ok(!JSON.stringify(face.data).includes('"image"'), '面形无 image 块（活体图不随事务存活于面）')
  }
  assert.ok(byCall.size === 2)
})

// ── D 系列：D1 摘要侧（设计稿 v5 §5，c4b 批；prose-condenser 直构+complete 注入）──

const IMG_U_STUB = '[image pruned by dsh-argp, no read-only path is available for it — do not rerun the tool call, "scan.png" (800x600)]'

async function bootD(): Promise<{ ctx: Context; internals: unknown }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'c4 D lock' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0 } as never)
  return { ctx, internals: ctx.compaction }
}

async function mkProseSess(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'prose persona' } as never, { surfaceOp: 'append' })
  return session
}

function appendUserD(session: Session, text: string, turn: number): void {
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), turn,
  } as never, { surfaceOp: 'append' })
}

function appendUserImg(session: Session, text: string, turn: number): void {
  session.append('user/message', {
    ...createUserMessage({
      content: [
        { type: 'text', text },
        { type: 'image', attachment: { attachmentId: 'sha256:u1f1', name: 'scan.png', width: 800, height: 600, mediaType: 'image/png' } } as never,
      ],
      source: { kind: 'user' },
    }), turn,
  } as never, { surfaceOp: 'append' })
}

function appendGroupD(session: Session, turn: number, callId: string, tool: string, args: string, resultText: string): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing ' + tool + ' ' + callId }, { type: 'tool-call', id: callId, name: tool, arguments: args } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, callId, name: tool, arguments: args } as never)
  session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: resultText }], isError: false }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
}

function surfaceTexts(session: Session): string[] {
  const events = sessionEvents(session) as unknown as Array<{ data?: Record<string, unknown> }>
  return [...session.surface.nodes as readonly number[]].map(seq => {
    const data = events[seq]?.data ?? {}
    const raw = Array.isArray(data['content'])
      ? data['content']
      : Array.isArray((data['message'] as { content?: unknown[] } | undefined)?.content)
        ? (data['message'] as { content: unknown[] }).content
        : []
    return (raw as Array<{ type?: string; text?: string }>).map(b => typeof b.text === 'string' ? b.text : '').join('')
  })
}

function atomD(seq: number, turn: number, type: Atom['type'], text: string, toolCallIds: string[] = []): Atom {
  return { id: seq, seq, type, turn, text, toolCallIds }
}

test('G7 挂载态指南句：插在 Rules 约束块前、四层找回锚+纯文本出路逐枚在场、无 Rules 退直贴', () => {
  const out = withImageGuide('Narrative prose. Rules: never reconstruct.')
  assert.ok(out.includes(IMAGE_GUIDE_SENTENCE), '句体=导出单点逐字')
  assert.ok(out.indexOf(' Images pruned by dsh-argp') < out.indexOf(' Rules:'), '说明句不后挂稀释——插在约束块前')
  assert.equal(out.match(/ Rules:/g)?.length, 1, "' Rules:' 锚不重复")
  assert.ok(out.startsWith('Narrative prose.'), '叙述段本体不动')
  for (const anchor of [
    'read_image(file_path=...)', 'attachment:image', 'list_labels / recall_history',
    'search_history', 'pruning never deletes the file',
    'Without image modality', 'never rerun the producing call', 'never describe image content you have not seen',
  ]) assert.ok(out.includes(anchor), `四层找回/纯文本出路锚：${anchor}`)
  assert.equal(withImageGuide('plain tail'), 'plain tail' + IMAGE_GUIDE_SENTENCE, '无 Rules 引导退直贴尾部')
})

test('G8 arrived 指南与图剪句共存：空快照双句序=图剪先时机句后同先于 Rules；快照路不双贴', () => {
  const bare = arrivedGuideText('')
  assert.ok(bare.includes(IMAGE_GUIDE_SENTENCE), '空快照兜底也嵌图剪句')
  assert.ok(bare.includes('the live vocabulary (list_labels)'), '底座改写点不被图剪句劫持')
  const iImg = bare.indexOf(' Images pruned by dsh-argp')
  const iTail = bare.indexOf(' Large tool results may be pruned')
  const iRules = bare.indexOf(' Rules:')
  assert.ok(iImg >= 0 && iTail > iImg && iRules > iTail, '两说明句先于 Rules：图剪句在前、落地时机句在后')
  const snapshot = withImageGuide('Preamble. Rules: constraint block.\nVOCAB-ROWS')
  const withDir = arrivedGuideText(snapshot)
  assert.equal(withDir.match(/Images pruned by dsh-argp/g)?.length, 1, '非空快照（构造点已嵌）直通不双贴')
})

test('D1 classifyUaAtom 拆族分叉：U+图有文=textA；纯图无文=excluded；含 file/A/R 带图=barrier；form 闸优先', () => {
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', '看这张图'), { attachment: true, image: true }), 'textA')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', ''), { attachment: true, image: true }), 'excluded', '纯图无文常驻不摘')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', '  '), { attachment: true, image: true }), 'excluded', '空白文同纯图')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', '图+件'), { attachment: true, image: true, file: true }), 'barrier', '含 file 的 U 不桩化')
  assert.equal(classifyUaAtom(atomD(1, 1, 'A', 'final', []), { attachment: true, image: true }), 'barrier', 'A 侧带图维持 barrier（图会被摘要真吞，d1ImageU 显式限 U）')
  assert.equal(classifyUaAtom(atomD(1, 1, 'R', 'out', ['c1']), { attachment: true, image: true }), 'barrier', 'R 侧图归图剪通道管')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', 'relay 图'), { attachment: true, image: true, form: 'relay' }), 'excluded', 'form 二次浓缩禁令优先于 D1')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', '件'), { attachment: true, file: true }), 'barrier', 'file-only 现行')
  assert.equal(classifyUaAtom(atomD(1, 1, 'U', '无件'), { attachment: false }), 'textA', '无附件现行恒等')
})

test('D2 d1StubsPreserved 完整行多重集：同文多枚按计数；缺失即假', () => {
  const a = IMG_U_STUB
  const b = '[image pruned by dsh-argp, view it again with read_image(file_path="E:/x/b.png") rather than rerun the tool call, "b.png" (2x2)]'
  assert.equal(d1StubsPreserved('前 ' + a + ' 中 ' + b + ' 尾', [a, b]), true)
  assert.equal(d1StubsPreserved(a + '\n' + a, [a, a]), true, '同文两枚=两次出现')
  assert.equal(d1StubsPreserved(a, [a, a]), false, '只出现一次不满足计数两')
  assert.equal(d1StubsPreserved(b, [a]), false)
  assert.equal(d1StubsPreserved('什么桩行都没有', [a]), false)
  assert.equal(d1StubsPreserved('', []), true, '空多重集=闸恒开（行关/无图路径）')
})

test('D3 行开浓缩：U 原文+桩行入输入、指令点名桩行、产物含桩行 ⇒ 浓缩节点带桩落面', async () => {
  const { ctx, internals } = await bootD()
  const session = await mkProseSess('c4-d3')
  ;(internals as { bindSession(s: Session): void }).bindSession(session)
  appendUserImg(session, '先看这张截图：' + '散'.repeat(100), 1)
  appendGroupD(session, 1, 'c1', 'bash', '{"command":"ls"}', 'R1-' + 'out'.repeat(60))
  appendUserD(session, '焦点轮：' + '焦'.repeat(100), 2)
  appendGroupD(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/z.ts"}', '焦点活体')
  let captured = ''
  const prose = new ProseCondenser(ctx, internals as never, {
    focalTurns: 1,
    complete: async (_spec, prompt) => { captured = prompt; return '浓缩正文。\n' + IMG_U_STUB },
  })
  const result = await prose.condense(session, { provider: 't', model: 'm' }, 100)
  assert.ok(result !== null, '含图 U 拆 barrier 后整轮段成立可浓缩')
  assert.ok(captured.includes(IMG_U_STUB), '摘要输入原文后逐枚附路径桩行（回放侧）')
  assert.ok(captured.includes('load-bearing identity records'), '指令点名句在场（辅助位）')
  const cpText = surfaceTexts(session).find(t => t.startsWith('[散文压缩]'))
  assert.ok(cpText !== undefined && cpText.includes(IMG_U_STUB), '浓缩产物=身份保留（桩行进 checkpoint）')
})

test('D3b host 形态：span 内 user image 块 → 桩 text 块原位替换，日志原件 image 块不动', async () => {
  const { ctx, internals } = await bootD()
  const session = await mkProseSess('c4-d3b')
  ;(internals as { bindSession(s: Session): void }).bindSession(session)
  appendUserImg(session, '看图：' + '散'.repeat(100), 1)
  appendGroupD(session, 1, 'c1', 'bash', '{"command":"ls"}', 'R1-' + 'out'.repeat(60))
  appendUserD(session, '焦点轮：' + '焦'.repeat(100), 2)
  appendGroupD(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/z.ts"}', '焦点活体')
  let captured = ''
  const prose = new ProseCondenser(ctx, internals as never, {
    focalTurns: 1,
    complete: async (_spec, prompt) => { captured = prompt; return '浓缩。\n' + IMG_U_STUB },
  })
  const result = await prose.condense(session, { provider: 't', model: 'm' }, 100, undefined, 0, { form: 'host' })
  assert.ok(result !== null)
  assert.ok(captured.includes(IMG_U_STUB), 'ctx 形态输入含桩 text 块（image 块替位）')
  assert.ok(captured.includes('load-bearing identity records'))
  assert.ok(!captured.includes('"attachmentId"'), '输入面无原始 image 块残留')
})

test('D4 后闸重试与终态放弃：产物丢桩行 ⇒ 重试恰 1 次仍缺 ⇒ 保留原文零发射', async () => {
  const { ctx, internals } = await bootD()
  const session = await mkProseSess('c4-d4')
  ;(internals as { bindSession(s: Session): void }).bindSession(session)
  appendUserImg(session, '看图：' + '散'.repeat(100), 1)
  appendGroupD(session, 1, 'c1', 'bash', '{"command":"ls"}', 'R1-' + 'out'.repeat(60))
  appendUserD(session, '焦点轮：' + '焦'.repeat(100), 2)
  appendGroupD(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/z.ts"}', '焦点活体')
  const nodesBefore = (session.surface.nodes as readonly number[]).length
  let calls = 0
  const prose = new ProseCondenser(ctx, internals as never, {
    focalTurns: 1,
    complete: async () => { calls += 1; return '吞掉了桩行的摘要正文（永远吞）' },
  })
  const result = await prose.condense(session, { provider: 't', model: 'm' }, 100)
  assert.equal(result, null, '终态=放弃本段浓缩保留原文')
  assert.equal(calls, 2, '写死上限：首调+重试 1 次')
  assert.equal((session.surface.nodes as readonly number[]).length, nodesBefore, '零发射零扰动')
})

test('D5 行开无图会话：指令面零追加、桩行零出现（非图路径逐字现行）', async () => {
  const { ctx, internals } = await bootD()
  const session = await mkProseSess('c4-d5')
  ;(internals as { bindSession(s: Session): void }).bindSession(session)
  appendUserD(session, '纯文任务：' + '散'.repeat(100), 1)
  appendGroupD(session, 1, 'c1', 'bash', '{"command":"ls"}', 'R1-' + 'out'.repeat(60))
  appendUserD(session, '焦点轮：' + '焦'.repeat(100), 2)
  appendGroupD(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/z.ts"}', '焦点活体')
  let captured = ''
  const prose = new ProseCondenser(ctx, internals as never, {
    focalTurns: 1,
    complete: async (_spec, prompt) => { captured = prompt; return '纯文浓缩正文。' },
  })
  const result = await prose.condense(session, { provider: 't', model: 'm' }, 100)
  assert.ok(result !== null)
  assert.ok(!captured.includes(D1_STUB_LINE_PREFIX), '无桩行')
  assert.ok(!captured.includes(D1_STUB_RULE), '指令面无点名句（行开但无图 ⇒ 零追加）')
})
