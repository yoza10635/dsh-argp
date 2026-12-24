/**
 * attachment:image 结构标签链（image-prune 设计稿 §11.2 / 五轮 P0-②，c1 批）。
 *
 * 锁面：
 *  - hasImageBlocks **图专属**判据（file 不算——attachment:file 预留位不被弄脏）；
 *  - indexKeys 发生侧扩段（五轮 P0-②：addPruned/labelKeysOf 同走 indexKeys，
 *    不扩则 attachment:image 永不进倒排；非图原子键形与顺序**逐字节不变**）；
 *  - facetOfKey 前缀闭合表认 attachment（拒收闸本体，四审勘正口径）；
 *  - tagRsFromLog 恒日志面发生位（真值才写字段——非图原子对象形状零变化）；
 *  - 账本闭环（倒排/labelKeysOf/queryPruned/vocabularyRows('attachment')）；
 *  - **行为中性三面**：renderVocabulary 无键零输出；list_labels 默认扫掠空表静默；
 *    显式 category=attachment 如实空表。含图 R 今日硬保不入账本 ⇒ 行关态全链静默。
 *
 * 变异纪律：摘 indexKeys 扩段 → T2/T5 红；摘 list_labels 静默 continue → T7b 红；
 * hasImageBlocks 改混 file → T1 红；tagRsFromLog 无条件写 hasImage → T4 红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import type { FactorEngine } from '../src/factor/engine.ts'
import { execTool, toolText } from './tool-execute-shape.ts'
import { FactorLedger, indexKeys, facetOfKey, renderVocabulary } from '../src/factor/factor-ledger.ts'
import { hasImageBlocks, tagRsFromLog, type EventLike } from '../src/factor/factor-atoms.ts'
import type { RTags } from '../src/factor/types.ts'

function mkTags(over: Partial<RTags> = {}): RTags {
  return {
    tool: 'read', files: [], scopes: [], commands: [], errorcodes: [],
    errorish: false, writeish: false,
    readRange: null, sizeChars: 10, rejects: {}, ...over,
  }
}

const R_WITH = (blocks: unknown[]): EventLike => ({
  seq: 5, type: 'tool/result',
  data: { turn: 1, message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c1', content: blocks, isError: false }], source: { kind: 'tool', callId: 'c1' }, id: 'm_c1' } },
})

// ---------------------------------------------------------------------------
// T1 图专属判据
// ---------------------------------------------------------------------------

test('hasImageBlocks：image 真 / file 假 / 嵌套层 image 真 / 无块假（图专属，file 不混入）', () => {
  assert.equal(hasImageBlocks(R_WITH([{ type: 'image' }]).data), true)
  assert.equal(hasImageBlocks(R_WITH([{ type: 'file' }]).data), false, 'file 不算图——attachment:file 预留位独立')
  assert.equal(hasImageBlocks({ content: [{ type: 'image' }] }), true, '顶层 data.content 同扫')
  assert.equal(hasImageBlocks(R_WITH([{ type: 'text', text: 'x' }]).data), false)
  assert.equal(hasImageBlocks(undefined), false)
})

// ---------------------------------------------------------------------------
// T2 indexKeys 发生侧扩段
// ---------------------------------------------------------------------------

test('indexKeys：hasImage=true 产 attachment:image 于尾；假值/缺省零键；非图原子键形逐字节不变', () => {
  assert.deepEqual(
    indexKeys(mkTags({ files: ['c:/a.ts'], hasImage: true })),
    ['document:c:/a.ts', 'tool:read', 'attachment:image'],
  )
  assert.deepEqual(indexKeys(mkTags({ hasImage: false })), ['tool:read'])
  assert.deepEqual(indexKeys(mkTags()), ['tool:read'], '缺省不写=与既有键形逐字节同（行关态零漂移的发生侧）')
})

// ---------------------------------------------------------------------------
// T3 facet 前缀闭合表（拒收闸本体）
// ---------------------------------------------------------------------------

test('facetOfKey：attachment:image/attachment:file 都归 attachment facet', () => {
  assert.equal(facetOfKey('attachment:image'), 'attachment')
  assert.equal(facetOfKey('attachment:file'), 'attachment', '前缀闭合表认族形（值段未发的 file 亦然）')
})

// ---------------------------------------------------------------------------
// T4 tagRsFromLog 发生位（恒日志面）
// ---------------------------------------------------------------------------

test('tagRsFromLog：含图 R 填 tags.hasImage=true；纯 file R 不写字段（对象形状零变化）', () => {
  const calls: EventLike[] = [{ seq: 3, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'screenshot', arguments: '{}' } }]
  const img = tagRsFromLog([...calls, R_WITH([{ type: 'text', text: 'shot' }, { type: 'image' }])], undefined, s => [s])
  assert.equal(img.get(5)?.tags.hasImage, true)
  assert.equal(img.get(5)?.hasAttachment, true)
  const file = tagRsFromLog([...calls, R_WITH([{ type: 'text', text: 'f' }, { type: 'file' }])], undefined, s => [s])
  assert.equal('hasImage' in (file.get(5)?.tags ?? {}), false, 'file R：hasImage 字段根本不写')
  assert.equal(file.get(5)?.hasAttachment, true)
})

// ---------------------------------------------------------------------------
// T5 账本闭环（倒排/标签回显/查询/词表行）
// ---------------------------------------------------------------------------

test('账本：hasImage 入账 → attachment:image 倒排可查、labelKeysOf 回显、词表行列出', () => {
  const l = new FactorLedger()
  l.addPruned({ rootSeq: 11, turn: 2, tags: mkTags({ tool: 'screenshot', hasImage: true }) })
  assert.deepEqual(l.stat('attachment:image')?.rootSeqs, [11])
  assert.deepEqual(l.labelKeysOf(11), ['tool:screenshot', 'attachment:image'])
  const q = l.queryPruned({ labels: ['attachment:image'], limit: 10 })
  assert.equal(q.rows.length, 1, 'attachment:image 作查询标签必须命中')
  const v = l.vocabularyRows('attachment', 10)
  assert.equal(v.rows.length, 1)
  assert.equal(v.rows[0]?.key, 'attachment:image')
  assert.equal(v.rows[0]?.count, 1)
  assert.equal(v.rejected, 0, 'labelAllowed 是内容门，attachment:image 天然通过（四审勘正口径）')
})

// ---------------------------------------------------------------------------
// T6 renderVocabulary 两态（无键静默 / 有键入普通段末）
// ---------------------------------------------------------------------------

test('renderVocabulary：无 attachment 键零输出（行关态中性）；有键出 attachment 段', () => {
  const plain = new FactorLedger()
  plain.addPruned({ rootSeq: 1, turn: 1, tags: mkTags({ files: ['c:/a.ts'] }) })
  assert.ok(!renderVocabulary({ ledger: plain }).text.includes('attachment'), '无键=零字输出')
  const withImg = new FactorLedger()
  withImg.addPruned({ rootSeq: 1, turn: 1, tags: mkTags({ files: ['c:/a.ts'], hasImage: true }) })
  const t = renderVocabulary({ ledger: withImg }).text
  assert.ok(t.includes('attachment（已清空的带附件项，recall_history 可取回）：'), '有键出段')
  assert.ok(t.includes('- attachment:image ×1'), '行内覆盖数入列')
})

// ---------------------------------------------------------------------------
// T7 e2e：list_labels 三面（默认静默 / 显式如实 / 严拒枚举含 attachment）+ 文案面
// ---------------------------------------------------------------------------

interface EngineInternals {
  factor: FactorEngine | null
  bindSession(session: Session): void
}

async function boot(): Promise<{ ctx: Context; internals: EngineInternals }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'image label persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0 })
  return { ctx, internals: ctx.compaction as unknown as EngineInternals }
}

function appendPair(session: Session): void {
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '开始任务' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  for (const [turn, callId, file] of [[1, 'c1', 'a.ts'], [2, 'c2', 'b.ts']] as const) {
    const args = '{"file_path":"C:/Proj/' + file + '"}'
    session.append('assistant/message', {
      stream: [], turn, step: 1,
      message: createAssistantMessage({
        source: { provider: 'test', model: 'test' },
        content: [{ type: 'text', text: 'doing read' }, { type: 'tool-call', id: callId, name: 'read', arguments: args } as never],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn, callId, name: 'read', arguments: args } as never)
    session.append('tool/result', {
      turn, step: 1,
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'CONTENT'.repeat(50) }], isError: false }], source: { kind: 'tool', callId }, id: 'm_' + callId },
    } as never, { surfaceOp: 'append' })
  }
}

test('list_labels e2e：默认扫掠无 attachment 行（静默中性）；显式查询如实空表；严拒枚举含 attachment；两 description 教 attachment:image', async () => {
  const { ctx, internals } = await boot()
  const factor = internals.factor as FactorEngine
  const session = await mkSession('image-label-e2e')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  internals.bindSession(session)
  appendPair(session)
  assert.ok(factor.compactIfNeeded(session, 1000) !== null, '前置剪枝发射（词表有料）')
  const all = toolText(await execTool(ctx, { name: 'list_labels', callId: 'q1', agentSession: session, args: {} }))
  assert.ok(!all.includes('attachment'), '默认扫掠：无覆盖 ⇒ 静默，不出 "no pruned item" 空表行')
  const att = toolText(await execTool(ctx, { name: 'list_labels', callId: 'q2', agentSession: session, args: { category: 'attachment' } }))
  assert.ok(att.includes('no pruned item carries a attachment label'), '显式查询如实空表（查询向诚实优先于静默）')
  const bogus = toolText(await execTool(ctx, { name: 'list_labels', callId: 'q3', agentSession: session, args: { category: 'bogus' } }))
  assert.ok(bogus.includes('attachment'), '严拒枚举列 attachment（可发现性）')
  const getDesc = (n: string): string => (ctx.tools as unknown as { get(x: string): { description: string } }).get(n).description
  assert.ok(getDesc('list_labels').includes('attachment:image'), 'list_labels description 教键形')
  assert.ok(getDesc('recall_history').includes('attachment:image'), 'recall_history description 教找回通道')
})
