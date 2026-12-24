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
import { FactorEngine } from '../src/factor/engine.ts'
import { armImagePrune } from '../src/factor/image-prune-arm.ts'
import { sessionEvents } from '../src/log-access.ts'
import { IMAGE_STUB_MAX_CHARS, buildImageStub } from '../src/factor/image-projection.ts'
import { estimateImageVisualTokens } from '../src/factor/image-prune.ts'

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
