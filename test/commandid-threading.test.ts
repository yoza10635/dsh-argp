/**
 * S2 CommandId 穿参正控锁批（R 批三，2026-12-09；TXN-12 暴露面）。
 *
 * 病灶（R 批二勘定谳）：sourceCommandId 同值五事件契约**无直接锁**——既有夹具
 * `compactSourceCommandId` 全 undefined（六处），非默认分支零覆盖；触发名
 * `validateSourceCommandId` 系虚名（实体=宿主 compactionOwner + compactCheckpointSource
 * 一致性，只在**加载期**发力）。P0 原形（1.7.0-beta.5）：只 start 带而 summary/end 不带
 * ⇒ /compact 过的会话重启加载必炸。本批按「写入侧同值 + 宿主 fold oracle 收口」双锁：
 *  - CID1 成功路：start/summary/checkpoint/end 四事件同值 + `assertReleasedV4Relationships`
 *    （宿主加载链同款校验，surface-fold-legality 同 oracle）过；
 *  - CID2 失败路：受保护头注错 ⇒ catch error-end 与 start 同值（五事件第五处）；
 *  - CID3 自动压缩形：undefined ⇒ 四事件**键皆缺席**（一致缺席同样满足契约，负形不漂）。
 * 变异台账 EV-CID1（穿参条件摘除 ⇒ CID1 红）/EV-CID2（checkpoint 穿参摘除 ⇒ CID1 红）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { assertReleasedV4Relationships } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import type { CommandId } from '@deepseek-ai/dsh-commands'
import { pruneIntervals, type PruneTxHost } from '../src/prune-tx.ts'
import { sessionEvents } from '../src/log-access.ts'

/** brand 仅类型 import（零运行时依赖，oldest 线同形安全），值用 as-cast。 */
const CMD = 'cmd-argp-s2-42' as unknown as CommandId

function makeHost(cmd: CommandId | undefined): PruneTxHost {
  return {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    stateOf: () => ({
      prunedNodeIndex: new Map(), records: [], lastRealPromptTokens: 0, lastRealAnchorSeq: 0,
      compactSourceCommandId: cmd,
    }) as never,
    charsPerToken: 4,
    telemetryCap: 100,
    bindSession: () => {},
    atomize: () => [],
    tombstoneMergeMinRun: 8,
    recencyGuard: 0,
    turnGuard: 0,
  } as unknown as PruneTxHost
}

/** 宿主加载侧校验（surface-fold-legality 同款伪 artifact）。 */
function assertHostLoadable(session: Session): void {
  const events = sessionEvents(session) as unknown as { type: string }[]
  const artifact = {
    header: { version: 4, id: String(session.id), createdAt: 1, isSeeded: false, delegationDepth: 0, cwd: 'C:/workspace/test' },
    events,
  }
  assertReleasedV4Relationships(artifact as never, new Set(events.map(e => e.type)) as never)
}

/** 合法 v4 骨架一轮：system head(轮内) + user + A/R 协议组 + turn 收尾（fold-legality 同形）。 */
function seedTurn(session: Session, turn = 1): { aSeq: number; rSeq: number } {
  const callId = 'c' + turn
  session.append('turn/start', { turn } as never)
  session.append('step/start', { turn, step: 1 } as never)
  session.append('system/message', {
    turn, step: 1,
    message: { role: 'system', content: [{ type: 'text', text: 'persona' }], source: { kind: 'system-prompt' }, id: 'sys_' + turn },
  } as never, { surfaceOp: 'append' })
  session.append('user/message', {
    content: [{ type: 'text', text: 'task' }], source: { kind: 'user' }, role: 'user', id: 'u_' + turn,
  } as never, { surfaceOp: 'append' })
  const aSeq = session.append('assistant/message', {
    turn, step: 1, stream: [],
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'doing read' }, { type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
      source: { kind: 'model', provider: 'test', model: 'test' }, id: 'a_' + turn,
    },
  } as never, { surfaceOp: 'append' }).seq
  session.append('tool/call', { turn, step: 1, callId, name: 'read', arguments: '{}' } as never)
  const rSeq = session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
      content: [{ type: 'text', text: 'R'.repeat(1200) }], isError: false, id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' }).seq
  session.append('step/end', { turn, step: 1 } as never)
  session.append('turn/end', { turn } as never)
  return { aSeq, rSeq }
}

type Ev = { type: string; data?: Record<string, unknown> }
function evsOf(session: Session): Ev[] { return sessionEvents(session) as unknown as Ev[] }
function only(list: Ev[], type: string): Ev {
  const hits = list.filter(e => e.type === type)
  assert.equal(hits.length, 1, `恰一条 ${type}`)
  return hits[0]!
}
function pruneGroup(session: Session, group: { aSeq: number; rSeq: number }, host: PruneTxHost) {
  return pruneIntervals(host, session,
    [{ seqs: [group.aSeq, group.rSeq], chars: 1200, atoms: [] }], 1, false,
    [{ type: 'user', text: 'ARGP 压缩检查点' }], 'factor-prune')
}

test('CID1 成功路正控：start/summary/checkpoint/end 四事件同值 ⇒ 宿主 fold oracle 收口', async () => {
  const session = await mkSession('cid1-pos')
  const group = seedTurn(session)
  const result = pruneGroup(session, group, makeHost(CMD))
  assert.notEqual(result, null, '事务必须成功落盘')
  const evs = evsOf(session)
  const start = only(evs, 'compaction/start')
  const summary = only(evs, 'compaction/summary')
  const end = only(evs, 'compaction/end')
  const compactionId = start.data?.compactionId
  assert.equal(start.data?.sourceCommandId, CMD, 'start 携穿参')
  assert.equal(summary.data?.sourceCommandId, CMD, 'summary 同值（P0 原形=此位缺值）')
  assert.equal(end.data?.sourceCommandId, CMD, '成功 end 同值')
  assert.equal(end.data?.error, undefined, '成功路 end 不带 error')
  const checkpoints = evs.filter(e => e.type === 'user/message'
    && (e.data as { source?: Record<string, unknown> } | undefined)?.source?.compactionId === compactionId)
  assert.equal(checkpoints.length, 1, '恰一枚压缩 checkpoint')
  assert.equal((checkpoints[0]!.data as { source: Record<string, unknown> }).source.sourceCommandId, CMD,
    'checkpoint source.sourceCommandId 同值（宿主 validateCheckpoint 发力位）')
  assertHostLoadable(session)
})

test('CID2 失败路：catch error-end 与 start 同值（五事件第五处）', async () => {
  const session = await mkSession('cid2-err')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  const seqs: number[] = []
  for (const text of ['u1:' + 'x'.repeat(400), 'u2:' + 'y'.repeat(400)]) {
    seqs.push(session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq)
  }
  // 受保护 system 头注错（brackets ②b 同注入）：start 已落、成功 end 之前 throw ⇒ catch 补 error end。
  assert.throws(
    () => pruneIntervals(makeHost(CMD), session, [{ seqs: [0, ...seqs], chars: 800, atoms: [] }],
      1, false, [{ type: 'user' as const, text: 'CP' }], 'factor-prune'),
    /protected system head/,
  )
  const evs = evsOf(session)
  const start = only(evs, 'compaction/start')
  const end = only(evs, 'compaction/end')
  assert.equal(evs.filter(e => e.type === 'compaction/summary').length, 0, '注错路不发 summary')
  assert.equal(start.data?.sourceCommandId, CMD)
  assert.equal(end.data?.sourceCommandId, CMD, 'error end 同值（catch 分支同用 sourceCommandIdField）')
  assert.ok(typeof end.data?.error === 'string' && (end.data?.error as string).length > 0)
})

test('CID3 自动压缩负形：undefined ⇒ 四事件键一致缺席，缺席态同样可加载', async () => {
  const session = await mkSession('cid3-abs')
  const group = seedTurn(session)
  assert.notEqual(pruneGroup(session, group, makeHost(undefined)), null)
  const evs = evsOf(session)
  const compactionId = only(evs, 'compaction/start').data?.compactionId
  for (const type of ['compaction/start', 'compaction/summary', 'compaction/end']) {
    assert.ok(!('sourceCommandId' in (only(evs, type).data ?? {})), `${type} 键缺席（undefined ⇒ 不写键）`)
  }
  const checkpoint = evs.filter(e => e.type === 'user/message'
    && (e.data as { source?: Record<string, unknown> } | undefined)?.source?.compactionId === compactionId)
  assert.equal(checkpoint.length, 1)
  assert.ok(!('sourceCommandId' in ((checkpoint[0]!.data as { source: Record<string, unknown> }).source)),
    'checkpoint source 键缺席')
  assertHostLoadable(session)
})
