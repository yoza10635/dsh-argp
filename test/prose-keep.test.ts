/**
 * prose-keep 回归锁（2026-12-07 用户裁定，「组检查点携散文」路线）：
 *   PK-U1..U3 appendProseKeep 纯函数：资格线 149/150 边界与 undefined、逐字尾行
 *      （base 在前——前缀判据面护住）、超 QUOTE_MAX 截断省略号；
 *   PK-I1 引擎级：qualifying 旧组检查点携散文（逐字形状锁 + marker 前缀不破）、
 *      亚阈值旧组检查点逐字节仍为纯标记、R/args 照常离场；
 *   PK-A1 atomize：A 原子 proseText = text 块逐字投影（'\n' 连接、不含 args），
 *      无 text 块的 A 不带字段，R/U 原子恒不带。
 * 变异映射（scripts/mutate.mjs EV-PK）：摘携写（groupCheckpointText 的
 *   appendProseKeep 退回 base）⇒ PK-I1 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { atomize } from '../src/atomize.ts'
import { eventText } from '../src/log-access.ts'
import { appendProseKeep } from '../src/factor/engine.ts'
import { FACTOR_COMPACTED_MARKER, FACTOR_PROSE_KEEP_MIN_CHARS, FACTOR_PROSE_KEEP_QUOTE_MAX } from '../src/constants.ts'
import type { FactorEngine } from '../src/factor/engine.ts'

interface Internals {
  factor: FactorEngine
  bindSession(session: Session): void
}

async function boot(): Promise<{ internals: Internals }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'prose keep persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50 } as never)
  return { internals: ctx.compaction as unknown as Internals }
}

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

function appendUser(session: Session, text: string, turn: number): void {
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), turn } as never, { surfaceOp: 'append' })
}

/** 混合 A（prose 文本块 + tool-call）+ R，形态逐字节同 factor-group-prune 夹具。 */
function appendGroupP(session: Session, turn: number, callId: string, filePath: string, resultText: string, prose: string): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: prose }, { type: 'tool-call', id: callId, name: 'read', arguments: JSON.stringify({ file_path: filePath }) } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, callId, name: 'read', arguments: JSON.stringify({ file_path: filePath }) } as never)
  session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: resultText }], isError: false }],
      source: { kind: 'tool', callId },
      id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
}

function surfaceEvents(session: Session): Array<{ seq: number; type: string; data?: Record<string, unknown> }> {
  const evs = session.snapshotEvents() as unknown as Array<{ seq: number; type: string; data?: Record<string, unknown> }>
  return [...session.surface.nodes].map(s => evs[s as number] as { seq: number; type: string; data?: Record<string, unknown> })
}

function factorCheckpoints(session: Session): Array<{ seq: number }> {
  return surfaceEvents(session).filter(e => {
    if (e.type !== 'user/message') return false
    const src = (e.data as { source?: { kind?: string } } | undefined)?.source
    return src?.kind === 'compact-checkpoint' && eventText(session, e.seq).startsWith(FACTOR_COMPACTED_MARKER)
  })
}

// ---------------------------------------------------------------------------
// PK-U1..U3 纯函数面
// ---------------------------------------------------------------------------

test('PK-U1 资格线：prose 缺省/149 字符 ⇒ base 逐字节不变', () => {
  assert.equal(appendProseKeep(FACTOR_COMPACTED_MARKER, undefined), FACTOR_COMPACTED_MARKER)
  assert.equal(appendProseKeep(FACTOR_COMPACTED_MARKER, 'L'.repeat(FACTOR_PROSE_KEEP_MIN_CHARS - 1)), FACTOR_COMPACTED_MARKER)
})

test('PK-U2 恰 150 字符 ⇒ 尾行逐字形状锁（base 在前，前缀判据不破）', () => {
  const prose = 'K'.repeat(FACTOR_PROSE_KEEP_MIN_CHARS)
  const out = appendProseKeep(FACTOR_COMPACTED_MARKER, prose)
  assert.equal(out, FACTOR_COMPACTED_MARKER + '\n助手说明（原文保留）：' + prose)
  assert.ok(out.startsWith(FACTOR_COMPACTED_MARKER), 'marker 前缀判据（swallowableX/resume 找回）')
})

test('PK-U3 超上限截断：2000 字 + 省略号，2001 起原文不入检查点', () => {
  const prose = 'T'.repeat(FACTOR_PROSE_KEEP_QUOTE_MAX + 100)
  const out = appendProseKeep(FACTOR_COMPACTED_MARKER, prose)
  assert.ok(out.endsWith('…'))
  assert.ok(out.includes('T'.repeat(FACTOR_PROSE_KEEP_QUOTE_MAX)))
  assert.ok(!out.includes('T'.repeat(FACTOR_PROSE_KEEP_QUOTE_MAX + 1)))
})

// ---------------------------------------------------------------------------
// PK-A1 atomize 投影面
// ---------------------------------------------------------------------------

test('PK-A1 A 原子 proseText = text 块逐字投影（不含 args），无 text 块不带字段', async () => {
  const session = await makeSession('prose-keep-atomize')
  appendUser(session, '任务', 1)
  appendGroupP(session, 1, 'c1', 'C:/Proj/a.ts', 'RESULT', '前半段\n后半段')
  session.append('assistant/message', {
    stream: [], turn: 1, step: 2,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'tool-call', id: 'c2', name: 'read', arguments: '{}' } as never],
    }),
  } as never, { surfaceOp: 'append' })
  const atoms = atomize({} as never, session)
  const a1 = atoms.find(a => a.type === 'A' && a.toolCallIds[0] === 'c1')
  assert.ok(a1, '混合 A 原子在场')
  assert.equal(a1.proseText, '前半段\n后半段', '多 text 块 \'\\n\' 连接（proseTextOf 同源口径）')
  assert.ok(!a1.proseText.includes('file_path'), 'args 不进投影（P4★）')
  const a2 = atoms.find(a => a.type === 'A' && a.toolCallIds[0] === 'c2')
  assert.ok(a2 && a2.proseText === undefined, '无 text 块的 A 不带字段')
  assert.ok(atoms.filter(a => a.type === 'R').every(a => a.proseText === undefined), 'R 恒不带')
  assert.ok(atoms.filter(a => a.type === 'U').every(a => a.proseText === undefined), 'U 恒不带')
})

// ---------------------------------------------------------------------------
// PK-I1 引擎级：驱逐检查点携散文
// ---------------------------------------------------------------------------

test('PK-I1 qualifying 旧组检查点携散文（逐字），亚阈值组仍纯标记，R/args 照常离场', async () => {
  const { internals } = await boot()
  const session = await makeSession('prose-keep-group')
  internals.bindSession(session)
  appendUser(session, '任务', 1)
  const keep = 'KEEP-'.repeat(30) // 恰 150 字符 ⇒ qualifying
  const under = 'L'.repeat(149)
  appendGroupP(session, 1, 'c1', 'C:/Proj/a.ts', 'OLD CONTENT '.repeat(40), keep)
  appendGroupP(session, 2, 'c2', 'C:/Proj/b.ts', 'NEW CONTENT '.repeat(40), under)
  appendGroupP(session, 3, 'c3', 'C:/Proj/focus.ts', 'FOCUS CONTENT', 'doing read')
  const result = internals.factor.compactIfNeeded(session, 100_000)
  assert.ok(result !== null, '压缩事务发射')
  const texts = surfaceEvents(session).map(e => eventText(session, e.seq))
  assert.ok(!texts.some(t => t.includes('OLD CONTENT')), 'R1 离场')
  assert.ok(!texts.some(t => t.includes('NEW CONTENT')), 'R2 离场')
  assert.ok(!texts.some(t => t.includes('C:/Proj/a.ts')), 'args 随 A 同死（不进引文）')
  assert.ok(texts.some(t => t.includes('FOCUS CONTENT')), '焦点轮保留')
  const cps = factorCheckpoints(session)
  const carry = cps.filter(c => eventText(session, c.seq).includes('KEEP-'))
  assert.equal(carry.length, 1, '恰一枚携散文检查点（qualifying 组）')
  assert.equal(eventText(session, carry[0].seq), FACTOR_COMPACTED_MARKER + '\n助手说明（原文保留）：' + keep)
  assert.ok(cps.filter(c => c.seq !== carry[0].seq).every(c => eventText(session, c.seq) === FACTOR_COMPACTED_MARKER),
    '亚阈值组检查点逐字节=纯标记（零既有形态震动）')
})
