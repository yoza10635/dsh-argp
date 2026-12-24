/**
 * image-prune 设计稿 v5 §11.3/§11.4 找回面行为锁（2026-12-24 开工 c3 批）。
 *
 * 旗标进程级 boot 期静态（factor/image-prune-arm.ts）——本文件独立进程顺序执行
 * ⇒ P 单元锁与 N 系列（行关态）在装臂前跑完，O 系列全部行开态（c2 文件同谱）。
 * 取文单点闭包的 labelArm 在 register（boot）时快照 ⇒ 每次 boot 前的旗标态决定
 * 该引擎行态，跨测试互不污染。
 *
 * 锁面：
 *  - P1-P2 投影 helper 组（收集遍历/清洗/WxH）；
 *  - P3 投影行两形（路径行转正斜杠/无路径兜底/resolver 异常吞）；
 *  - P4 withImageProjection 无图逐字恒等 + 嵌套多枚序；
 *  - P5 C 分词两步（整词短路/token 值段/facet 名不暴露）；
 *  - N1 行关 B/C 双静默（标签语料不在场 ⇒ 零命中无指路，字节红线）；
 *  - N2 行关 recall 逐字节恒等；
 *  - O1 行开 B 翻转同夹具对照（标签行命中 ⇒ 档②行出现）；
 *  - O2 recall 投影回喂（item/outline/full 三处同源长度账 + 非图原子恒等）；
 *  - O3 分档排序（档①在前、档②定形预览=标签行、hit= 句柄可达原文+投影）；
 *  - O4 C 臂两步指路（token 'image' 兜底 attachment:image）+ labels= 在场静默；
 *  - O5 档②内按标签 TF 降序（image×2 排 image×1 前）。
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
import { rawEventText } from '../src/log-access.ts'
import { execTool, toolText } from './tool-execute-shape.ts'
import {
  collectImageBlocks, formatImageDims, imageProjectionLine, matchLabelTokens,
  sanitizeImageName, tokenizeLabelProbe, withImageProjection,
} from '../src/factor/image-projection.ts'

// ── P 系列：投影 helper 组单元锁（无引擎，纯函数）─────────────────────────────

test('P1 collectImageBlocks：三层遍历（data.content / message.content / tool-result 嵌套）+ 遍历序', () => {
  const data = {
    content: [{ type: 'image', attachment: { attachmentId: 'sha256:t0' } }],
    message: {
      role: 'tool',
      content: [
        { type: 'text', text: 'x' },
        { type: 'image', attachment: { attachmentId: 'sha256:t1' } },
        { type: 'tool-result', content: [
          { type: 'text', text: 'inner' },
          { type: 'image', attachment: { attachmentId: 'sha256:t2' } },
        ] },
      ],
    },
  }
  const blocks = collectImageBlocks(data)
  assert.deepEqual(blocks.map(b => (b.attachment as { attachmentId: string }).attachmentId),
    ['sha256:t0', 'sha256:t1', 'sha256:t2'], '收集序=遍历序（data.content 先、嵌套 tool-result 后收）')
  assert.deepEqual(collectImageBlocks({ message: { content: [{ type: 'text', text: 'no img' }] } }), [])
  assert.deepEqual(collectImageBlocks(undefined), [])
})

test('P2 name 清洗与 WxH：剥引号/反斜杠/控制符、压空格、截 40；假维度不产', () => {
  assert.equal(sanitizeImageName('shot "today"\n\tv2.png'), 'shot today v2.png')
  assert.equal(sanitizeImageName('a\\"b\\\\c'), 'abc')
  assert.equal(sanitizeImageName('   '), null)
  assert.equal(sanitizeImageName(42 as never), null)
  assert.equal(sanitizeImageName('x'.repeat(60))?.length, 40, '截断 40（共享 helper 组常数）')
  assert.equal(formatImageDims({ width: 800, height: 600 }), '800x600')
  assert.equal(formatImageDims({ width: 800 }), null)
  assert.equal(formatImageDims({ width: 0, height: 600 }), null)
  assert.equal(formatImageDims({ width: Number.NaN, height: 600 }), null)
})

test('P3 投影行两形：路径行（反斜杠转正斜杠）/无路径兜底；resolver 异常与 name 兜底链', () => {
  const block = { type: 'image', attachment: { attachmentId: 'sha256:abcdef0123456789', name: 'shot.png', width: 1024, height: 640, mediaType: 'image/png' } }
  const withPath = imageProjectionLine(block, () => 'C:\\Users\\x\\.dsh\\attachments\\v1\\objects\\ab\\cdef')
  assert.equal(withPath,
    '[image "shot.png" 1024x640, image/png — read_image(file_path="C:/Users/x/.dsh/attachments/v1/objects/ab/cdef")]')
  assert.equal(imageProjectionLine(block, () => undefined),
    '[image "shot.png" 1024x640, image/png — no read-only path is available for this item]')
  assert.equal(imageProjectionLine(block, () => { throw new Error('host exploded') }),
    '[image "shot.png" 1024x640, image/png — no read-only path is available for this item]',
    'resolver 炸=兜底形（召回展示面不因单枚坏引用炸行）')
  // name 缺席 → attachmentId 清洗兜底 → 'image' 末位兜底；维度/mediaType 缺席段省略
  assert.ok(imageProjectionLine({ type: 'image', attachment: { attachmentId: 'sha256:ff00' } }, () => undefined)
    .includes('"sha256:ff00" — no read-only path'), 'attachmentId 兜底名 + 段省略')
  assert.ok(imageProjectionLine({ type: 'image' }, () => undefined).includes('"image" —'), '无 attachment 末位兜底')
})

test('P4 withImageProjection：无图逐字恒等（恒等内容且恒等引用面）；有图原文后逐枚附行', () => {
  const noImg = { message: { content: [{ type: 'text', text: 'plain' }] } }
  assert.equal(withImageProjection('plain', noImg, () => undefined), 'plain')
  const two = { message: { content: [
    { type: 'text', text: 'HEAD' },
    { type: 'image', attachment: { attachmentId: 'sha256:a1', name: 'one.png', width: 2, height: 3, mediaType: 'image/png' } },
    { type: 'tool-result', content: [{ type: 'image', attachment: { attachmentId: 'sha256:a2', name: 'two.png' } }] },
  ] } }
  const out = withImageProjection('HEAD', two, r => r.name === 'one.png' ? 'D:/x/one.png' : undefined)
  const lines = out.split('\n')
  assert.equal(lines[0], 'HEAD', '原文逐字在前')
  assert.equal(lines.length, 3)
  assert.ok(lines[1] === '[image "one.png" 2x3, image/png — read_image(file_path="D:/x/one.png")]', lines[1])
  assert.ok(lines[2]?.includes('"two.png" — no read-only path'), lines[2])
  // 空原文 ⇒ 投影行不带头部换行（纯图事件不产前导空行）
  assert.ok(withImageProjection('', two, () => undefined).startsWith('[image '), 'text="" 形')
})

test('P5 C 分词两步：整词全等短路；token 匹配值段；facet 名不暴露；路径 token 保全', () => {
  const keys = ['attachment:image', 'document:c:/proj/img.ts', 'tool:read', 'command:npm install']
  assert.deepEqual(matchLabelTokens(keys, 'attachment:image'), ['attachment:image'], '①整词=全键全等短路')
  assert.deepEqual(matchLabelTokens(keys, 'picture image'), ['attachment:image'], '②token=image 命中值段')
  assert.deepEqual(matchLabelTokens(keys, 'IMAGE'), ['attachment:image'], '整词大小写归一')
  assert.deepEqual(matchLabelTokens(keys, 'attachment'), [], 'facet 名不暴露（token=attachment 不碰 attachment:image）')
  assert.deepEqual(matchLabelTokens(keys, 'c:/proj/img.ts'), ['document:c:/proj/img.ts'], '路径整值段全等（/:. 不切碎，②步值段匹配的立足前提）')
  assert.deepEqual(matchLabelTokens(keys, 'img.ts'), [], '②步=整值段非尾段（basename 不算命中，写死无 fuzzy）')
  assert.deepEqual(matchLabelTokens(keys, 'a x'), [], '长度<2 token 丢弃')
  assert.deepEqual(matchLabelTokens(keys, 'nothing here'), [])
  const tk = tokenizeLabelProbe('Foo, bar (baz)! a img.ts')
  assert.deepEqual(tk, ['foo', 'bar', 'baz', 'img.ts'], '标点切分+小写+<2 丢弃，路径段保全')
})

// ── 引擎夹具（V4 生命周期全量形，c2 buildSession 同谱多闭轮）───────────────────

const IMG_STUB = 'IMG R payload [image pruned by dsh-argp, view it again with read_image rather than rerun the tool call]'
interface GroupSpec { turn: number; callId: string; file: string; text: string; image?: boolean }

function payload(seed: string): string { return seed + ' PAYLOAD '.repeat(40) }

async function buildSess(id: string, closed: GroupSpec[], focus: GroupSpec): Promise<{
  session: Session; byCall: Map<string, number>; focusSeq: number
}> {
  const session = await mkSession(id)
  const byCall = new Map<string, number>()
  let headDone = false
  const group = (g: GroupSpec, open: boolean): void => {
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
        content: [{ type: 'text', text: 'doing read' },
          { type: 'tool-call', id: g.callId, name: 'read', arguments: JSON.stringify({ file_path: g.file }) } as never],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn: g.turn, step: 1, callId: g.callId, name: 'read', arguments: JSON.stringify({ file_path: g.file }) } as never)
    const rSeq = session.append('tool/result', {
      turn: g.turn, step: 1,
      message: {
        role: 'tool', toolCallId: g.callId, isError: false,
        content: [{ type: 'text', text: g.text }, ...(g.image === true
          ? [{ type: 'image', attachment: { attachmentId: 'sha256:0a1b2c3d4e5f6789', name: 'screenshot "today".png', width: 1024, height: 640, mediaType: 'image/png' } } as never]
          : [])],
        source: { kind: 'tool', callId: g.callId }, id: 'm_' + g.callId,
      },
    } as never, { surfaceOp: 'append' }).seq
    byCall.set(g.callId, rSeq)
    session.append('step/end', { turn: g.turn, step: 1 } as never)
    if (!open) session.append('turn/end', { turn: g.turn, reason: { kind: 'completed' } } as never)
  }
  for (const g of closed) group(g, false)
  group(focus, true)
  return { session, byCall, focusSeq: byCall.get(focus.callId) as number }
}

/** c2 图剪生产形逐字复刻：非剪枝原位 replace（释放由后续组剪记账）。
 *  宿主 assertToolResultRewrite：replace 只许改 content ⇒ toolCallId/id/source 沿用原组。 */
function imageReplace(session: Session, rSeq: number, turn: number, callId: string): number {
  const ev = session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'tool', toolCallId: callId, isError: false,
      content: [{ type: 'text', text: IMG_STUB }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  } as never, { surfaceOp: { op: 'replace', startSeq: rSeq as never, endSeq: rSeq as never }, sourceEventSeqs: [rSeq as never] } as never)
  return ev.seq
}

async function boot(): Promise<{ engine: ArgpEngine; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'c3 lock' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50 } as never)
  const engine = ctx.compaction as ArgpEngine
  return { engine, factor: engine.factor }
}

function compactUntil(factor: FactorEngine, session: Session, roots: number[]): void {
  for (let i = 0; i < 3; i += 1) {
    const led = factor.ledgerForRecall(session)
    if (roots.every(r => led.hasEntry(r))) return
    factor.compactIfNeeded(session, 100_000)
  }
  const led = factor.ledgerForRecall(session)
  assert.ok(roots.every(r => led.hasEntry(r)), '夹具：全部目标根须入账（' + roots.join(',') + '）')
}

// ── N 系列：行关态（装臂前，进程缺省态）──────────────────────────────────────

test('N1 行关 B/C 双静默：标签行不入匹配语料 ⇒ needle=标签前缀零命中、无指路 footer', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-n1',
    [{ turn: 1, callId: 'p1', file: 'C:/Proj/plain.txt', text: payload('PLAIN') }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  compactUntil(factor, session, [byCall.get('p1') as number])
  const out = await ctxToolText(engine, session, 'search_history', { keyword: 'document:c:/proj' })
  // 行关 ⇒ 标签行不在语料：'document:c:/proj' 在原文（PLAIN PAYLOAD）与散文中都不存在
  assert.ok(out.includes('no matches'), out.slice(0, 200))
  assert.ok(!out.includes('matches pruned-ledger label'), 'C 臂行关不进（零命中无指路）')
  assert.ok(!out.includes('hit:"document:'), 'B 臂行关无档②行')
})

test('N2 行关 recall 逐字节恒等：item 全文=rawEventText 原文（无投影痕迹）', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-n2',
    [{ turn: 1, callId: 'p1', file: 'C:/Proj/plain.txt', text: payload('PLAIN') }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  const root = byCall.get('p1') as number
  compactUntil(factor, session, [root])
  const out = await ctxToolText(engine, session, 'recall_history', { item: root })
  const raw = rawEventText(session, root as never)?.text ?? ''
  assert.ok(raw !== '' && out.includes(raw), '行关 ⇒ item 全文含逐字原文')
  assert.ok(!out.includes('[image'), '无投影行')
})

// ── 工具执行桥（execTool 需 ctx；ArgpEngine 的 ctx 成员经 unknown 面取）────────
async function ctxToolText(engine: ArgpEngine, session: Session, name: string, args: Record<string, unknown>): Promise<string> {
  const ctx = (engine as unknown as { ctx: Context }).ctx
  return toolText(await execTool(ctx, { name, callId: 'q_' + name + '_' + Math.random().toString(36).slice(2), agentSession: session, args } as never))
}

// ── 装臂 ──────────────────────────────────────────────────────────────────────
test('O0 装臂：此后本进程全部行开态', () => {
  armImagePrune()
})

// ── O 系列：行开态 ────────────────────────────────────────────────────────────

test('O1 行开 B 翻转（N1 同料对照）：needle=标签前缀 ⇒ 档②行出现、定形预览、无 C', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-o1',
    [{ turn: 1, callId: 'p1', file: 'C:/Proj/plain.txt', text: payload('PLAIN') }],
    { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  compactUntil(factor, session, [byCall.get('p1') as number])
  const out = await ctxToolText(engine, session, 'search_history', { keyword: 'document:c:/proj' })
  assert.ok(out.includes('tool×1 + prose×0'), out.slice(0, 200))
  const m = out.match(/- hit=\d+ · R·read ok[^\n]*· ×1 · labels=([^ ]+) · hit:"([^"]+)"/)
  assert.ok(m !== null, '档②行：×N=标签命中数 + 预览=标签行定形\n' + out)
  assert.equal(m?.[2], m?.[1], '档②预览=该行标签列本身（固定形不走取窗）')
  assert.ok(out.includes('document:c:/proj/plain.txt'), '标签行内容在场')
  assert.ok(!out.includes('matches pruned-ledger label'), '有行 ⇒ C 兜底不出')
})

test('O2 recall 投影回喂三处同源：item 正文带兜底投影行、outline 长度=full 长度、非图原子逐字恒等', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-o2', [
    { turn: 1, callId: 'i1', file: 'C:/Proj/screenshot.png', text: payload('IMG A1'), image: true },
    { turn: 2, callId: 't2', file: 'C:/Proj/notes.md', text: payload('NOTES') + ' this image shows pixel rows', image: false },
  ], { turn: 3, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  const imgRoot = byCall.get('i1') as number
  const txtRoot = byCall.get('t2') as number
  imageReplace(session, imgRoot, 1, 'i1')
  compactUntil(factor, session, [imgRoot, txtRoot])
  const itemOut = await ctxToolText(engine, session, 'recall_history', { item: imgRoot })
  const rawImg = rawEventText(session, imgRoot as never)?.text ?? ''
  assert.ok(itemOut.includes(rawImg), '原文逐字在场')
  assert.ok(itemOut.includes('[image "screenshot today.png" 1024x640, image/png — no read-only path is available for this item]'),
    '兜底投影行在场（测试宿主无 attachments 服务=诚实无路径形；name 已清洗引号）\n' + itemOut.slice(0, 400))
  const fullOut = await ctxToolText(engine, session, 'recall_history', { labels: ['attachment:image'] })
  assert.ok(fullOut.includes('[image "screenshot today.png"'), 'full 装配路径同投影（:301 位）')
  const outlineOut = await ctxToolText(engine, session, 'recall_history', { labels: ['attachment:image'], view: 'outline' })
  const outlineLen = Number((outlineOut.match(/item=\d+ · turn=\d+ · read ok · (\d+) chars/) as RegExpMatchArray)[1])
  const fullLen = Number((itemOut.match(/\((\d+) chars total/) as RegExpMatchArray)[1])
  assert.ok(outlineLen === fullLen && fullLen > rawImg.length,
    'outline 长度账=投影后长度（六处收口：一臂投影一臂不投=长度与内容撕裂）')
  const txtOut = await ctxToolText(engine, session, 'recall_history', { item: txtRoot })
  assert.ok(!txtOut.includes('[image'), '非图原子行开仍逐字恒等（无图恒等由构造）')
})

test('O3 分档排序：原文命中档①在前、仅标签命中档②垫尾；档② hit= 句柄可达原文+投影', async () => {
  // 判别词='morning-scan'：a1=纯文本原子原文含词（档①），b1=图原子仅 document: 标签
  // 含词（原文与投影行都不含——投影行只带 attachment name 不带文件路径 ⇒ 档②）。
  // （'image' 本身不可作判别词：投影行含字面 '[image'，图原子行开必走原文域命中。）
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-o3', [
    { turn: 1, callId: 'a1', file: 'C:/Proj/notes.md', text: payload('NOTES') + ' morning-scan report', image: false },
    { turn: 2, callId: 'b1', file: 'C:/Proj/morning-scan.png', text: payload('IMG B1'), image: true },
  ], { turn: 3, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  const txtRoot = byCall.get('a1') as number
  const imgRoot = byCall.get('b1') as number
  imageReplace(session, imgRoot, 2, 'b1')
  compactUntil(factor, session, [imgRoot, txtRoot])
  const out = await ctxToolText(engine, session, 'search_history', { keyword: 'morning-scan' })
  const seqs = [...out.matchAll(/hit=(\d+)/g)].map(m => Number(m[1]))
  assert.ok(seqs.includes(txtRoot) && seqs.includes(imgRoot), out.slice(0, 400))
  assert.ok(seqs.indexOf(txtRoot) < seqs.indexOf(imgRoot),
    '档①（a1 原文含词）先于档②（b1 仅 document:c:/proj/morning-scan.png 标签命中）——原文匹配最高优先的用户裁定')
  const imgLine = out.split('\n').find(l => l.includes('hit=' + imgRoot)) ?? ''
  assert.ok(imgLine.includes('· ×1 ·'), '档②×N=标签 TF（1）\n' + imgLine)
  assert.ok(/· hit:"[^"]*morning-scan\.png[^"]*"$/.test(imgLine.trim()), '档②预览定形=标签行且锚在行尾\n' + imgLine)
  assert.ok(!out.includes('matches pruned-ledger label'), '有行 ⇒ C 不出')
  // hit= 第二跳走同一取文单点：全文含投影兜底行
  const hop = await ctxToolText(engine, session, 'search_history', { hit: imgRoot })
  assert.ok(hop.includes('[image "screenshot today.png"'), 'hit= 第二跳=同体投影文（offset 不漂移）')
})

test('O4 C 臂两步指路：token=image 兜底命中 attachment:image；labels= 在场静默', async () => {
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-o4', [
    { turn: 1, callId: 'i1', file: 'C:/Proj/screenshot.png', text: payload('IMG A1'), image: true },
  ], { turn: 2, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  const imgRoot = byCall.get('i1') as number
  imageReplace(session, imgRoot, 1, 'i1')
  compactUntil(factor, session, [imgRoot])
  // 'picture image'：整词非任何键全等；B 域=标签行子串不含该词组 ⇒ 零命中；
  // C 两步=token 'image' 与 attachment:image 值段全等 ⇒ 指路。
  const out = await ctxToolText(engine, session, 'search_history', { keyword: 'picture image' })
  assert.ok(out.includes('no matches'), out.slice(0, 200))
  assert.ok(out.includes('keyword matches pruned-ledger label(s): attachment:image'), out)
  assert.ok(out.includes('re-query with labels=["attachment:image"]'), '指路给出可执行键形')
  const withLabels = await ctxToolText(engine, session, 'search_history', { keyword: 'picture image', labels: ['attachment:image'] })
  assert.ok(!withLabels.includes('matches pruned-ledger label'), '显式 labels= 时 C 静默（模型已握标签）')
})

test('O5 档②内排序：标签 TF 降序（标签两处命中的排一处前）', async () => {
  // 判别词='zeta'：两图原子原文/投影行均不含（档②）；c2（后入，seq 大）的 document:
  // 值段含两处 zeta（…/zeta/zeta-log.png），c1（seq 小）一处 ⇒ TF 降序必让后入者插前，
  // 与 seq asc 平序可判别。
  const { engine, factor } = await boot()
  const { session, byCall } = await buildSess('c3-o5', [
    { turn: 1, callId: 'c1', file: 'C:/Proj/zeta-log.png', text: payload('IMG C1'), image: true },
    { turn: 2, callId: 'c2', file: 'C:/Proj/zeta/zeta-log.png', text: payload('IMG C2'), image: true },
  ], { turn: 3, callId: 'f1', file: 'C:/Proj/focus.ts', text: 'FOCUS CONTENT' })
  engine.bindSession(session)
  const r1 = byCall.get('c1') as number
  const r2 = byCall.get('c2') as number
  imageReplace(session, r1, 1, 'c1')
  imageReplace(session, r2, 2, 'c2')
  compactUntil(factor, session, [r1, r2])
  const out = await ctxToolText(engine, session, 'search_history', { keyword: 'zeta' })
  const seqs = [...out.matchAll(/hit=(\d+)/g)].map(m => Number(m[1]))
  assert.ok(seqs.includes(r1) && seqs.includes(r2), out.slice(0, 400))
  assert.ok(seqs.indexOf(r2) < seqs.indexOf(r1),
    'c2 标签 TF=2（document:c:/proj/zeta/zeta-log.png 两处）排 TF=1 的前——档②键组=标签 TF desc → seq asc（非裸 seq 序）')
  const l1 = out.split('\n').find(l => l.includes('hit=' + r1)) ?? ''
  const l2 = out.split('\n').find(l => l.includes('hit=' + r2)) ?? ''
  assert.ok(l2.includes('· ×2 ·') && l1.includes('· ×1 ·'), '×N=标签命中数如实\n' + l2 + '\n' + l1)
})
