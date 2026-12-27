/**
 * FAC-50 落地剪行开关三态锁（2026-12-23）：行未挂载=方案B（落地剪整体空转）/
 * 行挂载=方案C（一视同仁统一宿主形）/ env off=对照臂（行臂在位也全关）。
 *
 * 旗标是进程级 boot 期静态事实（factor/slim-arrived-arm.ts）——本文件独立进程
 * 顺序执行 ⇒ T1「未挂载」是本进程头的确定态，T2 apply() 装臂在其后。行组件形制
 * （name/apply/无 inject）与 patch/exports 数据锁、ARRIVED_GEOMETRY 数值锁同文件。
 * factor-slim.test.ts（另一进程）全程装臂跑 C 态面，两文件互为三态的两翼。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { mkSession } from './helpers/mk-session.ts'
import type { Session } from '@deepseek-ai/dsh-session'
import { ArgpEngine } from '../src/argp-engine.ts'
import { FactorEngine } from '../src/factor/engine.ts'
import { isSlimArrivedArmed } from '../src/factor/slim-arrived-arm.ts'
import { ARRIVED_GEOMETRY, SLIM_MARKER_LINE, slimResultText } from '../src/factor/in-place-slim.ts'
import * as rowMod from '../src/slim-arrived-row.ts'

const BIG = 'ROWHEAD 1\n' + 'r'.repeat(9000) + '\nROWTAIL last' // 9026 > 8192

async function makeEngine(): Promise<{ engine: ArgpEngine; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'row test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  return { engine, factor: engine.factor }
}

function closedTurn(session: Session, turn: number, callId: string, tool: string, args: string, text: string): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '开工' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 } as never)
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing ' + tool }, { type: 'tool-call', id: callId, name: tool, arguments: args } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step: 1, callId, name: tool, arguments: args } as never)
  session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'tool', toolCallId: callId, isError: false,
      content: [{ type: 'text', text }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 } as never)
  session.append('turn/end', { turn, reason: { kind: 'completed' } } as never)
}

function openStep(session: Session, turn: number, step: number, callId: string, tool: string, args: string, text: string): void {
  session.append('step/start', { turn, step } as never)
  session.append('assistant/message', {
    stream: [], turn, step,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing ' + tool }, { type: 'tool-call', id: callId, name: tool, arguments: args } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step, callId, name: tool, arguments: args } as never)
  session.append('tool/result', {
    turn, step,
    message: {
      role: 'tool', toolCallId: callId, isError: false,
      content: [{ type: 'text', text }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
  session.append('step/end', { turn, step } as never)
}

function replaceCount(session: Session): number {
  return (session.snapshotEvents() as unknown as Array<{ type: string; surfaceOp?: unknown }>)
    .filter(e => e.type === 'tool/result' && e.surfaceOp !== undefined && e.surfaceOp !== 'append').length
}
function allText(session: Session): string {
  return (session.snapshotEvents() as unknown as Array<{ data?: { message?: { content?: Array<{ type?: string; text?: string }> } } }>)
    .map(e => (e.data?.message?.content ?? []).filter(b => b?.type === 'text').map(b => b.text ?? '').join('\n'))
    .join('\n')
}

/** 标准流（SA1 同款）：turn1 闭轮大 read（历史）→ 开 turn/start(2) → 开轮内基线
 *  游标定标（游标定标只发生在开轮内——闭轮调用走轮间隙拒发臂、不定标）→ 新落大
 *  read → 第二发判定。 */
async function probeFlow(engine: ArgpEngine, factor: FactorEngine, id: string): Promise<Session> {
  const session = await mkSession(id)
  engine.bindSession(session)
  closedTurn(session, 1, 'c1', 'read', '{"file_path":"C:/Proj/a.ts"}', BIG)
  session.append('turn/start', { turn: 2 })
  factor.slimArrivals(session) // 开轮内基线游标（冷启动定标即返，历史不追改）
  openStep(session, 2, 1, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', BIG)
  factor.slimArrivals(session)
  return session
}

test('T1 行未挂载=方案B：落地剪整体空转（read 大 R 在场、零 replace、零标记线）', async () => {
  assert.equal(isSlimArrivedArmed(), false, '前置：本进程旗标未装（B 态=进程缺省态）')
  const { engine, factor } = await makeEngine()
  const session = await probeFlow(engine, factor, 'row-b1')
  assert.equal(replaceCount(session), 0, '行未挂载 ⇒ arrived 通道空转（瘦身只剩 compact 侧）')
  const text = allText(session)
  assert.ok(text.includes('r'.repeat(9000)), '新落大 read 原文在场')
  assert.ok(!text.includes(SLIM_MARKER_LINE), '无任何 argp 桩面')
})

test('T2 几何数值锁：ARRIVED_GEOMETRY=8192/4096/1024 单判据；同文两分支异形（族形仍按五形+收益闸）', () => {
  assert.deepEqual(ARRIVED_GEOMETRY, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
  const mid = 'A'.repeat(8100) + 'M'.repeat(1000) + 'Z'.repeat(1500) // 10600（尾 Z 带 > 尾窗 1024）
  const geoStub = slimResultText('read', 'A'.repeat(8100), ARRIVED_GEOMETRY)
  assert.equal(geoStub, null, '8100 ≤ 阈值 ⇒ 统一形判 null（宿主级触发线）')
  assert.ok(slimResultText('read', mid) !== null, '同一族的族形分支照旧可达（wall/组剪几何零扰动）')
  const stub = slimResultText('read', mid, ARRIVED_GEOMETRY)
  assert.ok(stub !== null && stub.startsWith('A'.repeat(4096)) && !stub.startsWith('A'.repeat(4097)),
    '统一形头窗=4096 深')
  assert.ok(stub.endsWith('Z'.repeat(1024)) && !stub.endsWith('Z'.repeat(1025)), '统一形尾窗=1024 深')
  assert.ok(stub.includes(SLIM_MARKER_LINE + '〔省略') && stub.includes('字〕'), '省略字数记账在标记线')
})

test('T3 行组件形制与数据锁：name/apply/无 inject + patch insert 行 + exports 子路径（FAC-50 装配面回归锁）', () => {
  assert.equal(rowMod.name, 'argp-slim-arrived', '组件名=行 id（loader diagnostics 与 composition 树同名）')
  assert.equal(typeof rowMod.apply, 'function')
  assert.equal((rowMod as unknown as { inject?: unknown }).inject, undefined, '行零依赖：缝=叶子旗标不走 DI（不赌引擎 cordis 命名）')
  const patch = readFileSync('cordis.patch.yml', 'utf8')
  assert.ok(patch.includes('- id: argp-slim-arrived') && patch.includes('name: dsh-argp/slim-arrived'),
    'bundle patch insert 段带行（出厂缺省=挂载=C 态）')
  const exportsMap = (JSON.parse(readFileSync('package.json', 'utf8')) as { exports: Record<string, string> }).exports
  assert.equal(exportsMap['./slim-arrived'], './lib/slim-arrived-row.js', '子路径导出指向 lib 形制')
  // 子组件卡文案走主机 readPluginMeta：行名 dsh-argp/slim-arrived ⇒ 解析
  // `dsh-argp/slim-arrived/locale/<lang>.json` 导出资源（app-boot package-meta.ts 惯例）——
  // 导出缺位时卡描述回落行 id（桌面实勘 2026-12-23），故资源导出+文案双钉。
  assert.equal(exportsMap['./slim-arrived/locale/en.json'], './locale/slim-arrived/en.json', '行 locale en 资源导出在位')
  assert.equal(exportsMap['./slim-arrived/locale/zh.json'], './locale/slim-arrived/zh.json', '行 locale zh 资源导出在位')
  for (const lang of ['en', 'zh']) {
    const meta = (JSON.parse(readFileSync(`locale/slim-arrived/${lang}.json`, 'utf8')) as { meta?: Record<string, string> }).meta
    assert.ok(meta !== undefined && (meta.title ?? '').trim() !== '' && (meta.description ?? '').includes('8192'),
      lang + ' 行文案=title+description（含 8192 触发线账）')
  }
})

test('T4 行挂载=方案C：read 一视同仁落地照剪 + 归因桩（dsh-argp + 两条公开找回通道）', async () => {
  const logLines: string[] = []
  rowMod.apply({ logger: () => ({ info: (m: string) => logLines.push(m) }) } as unknown as Context)
  assert.equal(isSlimArrivedArmed(), true, 'apply ⇒ 旗标装上（幂等，重复 apply 不回退）')
  rowMod.apply({} as unknown as Context) // 无 logger 面也不得抛
  const { engine, factor } = await makeEngine()
  const session = await probeFlow(engine, factor, 'row-c1')
  assert.equal(replaceCount(session), 1, 'C 态：新落 read 落地即桩（工作集豁免已随姿势退役）')
  const text = allText(session)
  assert.ok(text.includes(SLIM_MARKER_LINE) && text.includes('ROWHEAD') && text.includes('ROWTAIL'), '桩形=头尾留真')
  assert.ok(text.includes('dsh-argp') && text.includes('recall_history') && text.includes('search_history'),
    '归因桩三要素在场（#11 回归锁）')
  assert.ok(text.includes('rather than rerun'), '祈使找回指令在场（2026-12-24 探针：祈使式找回≈陈述式 2 倍）')
  assert.ok(text.includes('the full original'), '可得性语在场（2026-12-26 探针：完整原文仍在，下一拍找回 57%→77%）')
  assert.ok(!text.includes('[... tool result middle pruned ...]'), '宿主同款样式谱系禁回潮')
  assert.ok(logLines.length >= 0, '日志面仅作观测不作依赖')
})

test('T5 env off 总闸压过行臂（对照臂基座）：旗标在位也整体零动作', async () => {
  assert.equal(isSlimArrivedArmed(), true, '前置：T4 已装臂（旗标进程级不回退）')
  const prev = process.env['ARGP_FACTOR_SLIM']
  process.env['ARGP_FACTOR_SLIM'] = 'off'
  try {
    const { engine, factor } = await makeEngine()
    const session = await probeFlow(engine, factor, 'row-off1')
    assert.equal(replaceCount(session), 0, 'env off=总闸（层级 env>行>缺省；wall/组剪同闸随灭）')
    assert.ok(!allText(session).includes(SLIM_MARKER_LINE))
  } finally {
    if (prev === undefined) delete process.env['ARGP_FACTOR_SLIM']
    else process.env['ARGP_FACTOR_SLIM'] = prev
  }
})
