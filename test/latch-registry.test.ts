/**
 * B1 闩注册表锁面（ratchet 10，结构治理 2026-12-09）。
 *
 * 治理 §0 的病理是「决策矩阵肿出工作记忆」——本锁面把「每状态位六字段在册」钉成机器判据：
 *   LL1 字段枚举（夹具三形态 + 真 src 恰 33 位全名册）；LL2 ratchet 10 双向相等 + 六字段完备
 *   （新位未登记/销账未尽/枚举非法各自判红）；LL3 交互对合法性（未注册引用/自对/重对）；
 *   LL4 矩阵渲染确定性 + 新鲜度判据（篡改即 STALE）；LL5 真矩阵新鲜（docs/ 缺席则 skip，CI 安全）。
 * 语义不在锁面内断言——session-state.ts 字段头注是语义真相，这里只锁结构、名册与投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  enumerateFields, validate, renderMatrix, checkMatrix, LATCHES, PAIRS,
  type Latch, type Pair,
} from '../scripts/latch-registry.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATE = path.join(HERE, '..', 'src', 'session-state.ts')
const MATRIX = path.join(HERE, '..', 'docs', 'latch-matrix.md')

/** 夹具：与真文件同构的最小 SessionRuntimeState（注释/可选位/泛型体三形态齐）。 */
const FIXTURE = [
  'export interface SessionRuntimeState {',
  '  /** alpha 注释 */',
  '  alpha: number',
  '  beta?: string',
  '  gamma: Map<number, string>',
  '}',
  'export function createSessionRuntimeState() { return {} }',
  '',
].join('\n')

const FIX_LATCHES: Latch[] = [
  { name: 'alpha', line: 3, set: ['src/x.ts:1'], consume: ['src/y.ts:2'], reset: '轮变归零', lifetime: '轮', polarity: '观测' },
  { name: 'beta', line: 4, set: ['src/x.ts:3'], consume: ['（无生产消费方）'], reset: '永不', lifetime: '单调', polarity: '保护' },
  { name: 'gamma', line: 5, set: ['src/x.ts:9'], consume: ['src/y.ts:9'], reset: '消费即清', lifetime: '消费即清', polarity: '释放' },
]

test('LL1 字段枚举：夹具三形态、无接口出空、真 src 恰 33 位全名册', () => {
  assert.deepEqual(enumerateFields(FIXTURE), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(enumerateFields('export const nothing = 1\n'), [])
  // ratchet 10 的测量面自锁：字段名册逐名钉死，加/删/改名都先在这里显形（声明序不锁，锁名册）。
  assert.deepEqual([...enumerateFields(readFileSync(STATE, 'utf8'))].sort(), [
    'auditWarnings', 'b6Streak', 'cacheSamples', 'clampBites', 'clampGuardWarned', 'clampLatch',
    'compactRecoveryKind', 'compactSourceCommandId', 'compactionAwaitingReply', 'hidePending', 'hideStubMode', 'lastCompaction', 'lastPruneEntryCtx',
    'lastPruneRelease', 'lastRealAnchorSeq', 'lastRealOutTokens', 'lastRealPromptTokens',
    'prunedNodeIndex', 'prunedNodeTotal', 'rebuiltCompactionIds', 'recallBudgetTurn', 'recallCalls',
    'recallCallsThisTurn', 'recallCharsUsed', 'recallTurn', 'records', 'resolvedWindowTokens',
    'searchIndex', 'searchQuery', 'shadowedPending', 'shadowedScanned', 'shadowedSession', 'shadowedSet',
  ])
})

test('LL2 ratchet 10 双向相等 + 六字段完备：真 src 零红；未登记/未销账/枚举非法/空字段各自判红', () => {
  assert.deepEqual(validate(readFileSync(STATE, 'utf8')), [])
  // 夹具基线零红
  assert.deepEqual(validate(FIXTURE, FIX_LATCHES, []), [])
  // 新位未登记
  const grown = FIXTURE.replace('  gamma: Map<number, string>', '  gamma: Map<number, string>\n  delta: boolean')
  assert.deepEqual(validate(grown, FIX_LATCHES, []), [
    'UNREGISTERED：状态位 delta 未入注册表（ratchet 10：新位必登记）',
  ])
  // 位已删而注册表未销账
  const shrunk = FIXTURE.replace('  beta?: string\n', '')
  assert.ok(validate(shrunk, FIX_LATCHES, []).some((r) => r.startsWith('STALE-ENTRY：注册表条目 beta')))
  // 六字段完备 + 枚举非法
  const bad: Latch[] = [{ ...FIX_LATCHES[0], set: [], lifetime: '世纪' as unknown as Latch['lifetime'], polarity: '吸积' as unknown as Latch['polarity'] }]
  const reds = validate(FIXTURE.replace('  beta?: string\n', '').replace('  gamma: Map<number, string>\n', ''), bad, [])
  assert.ok(reds.some((r) => r === 'INCOMPLETE：alpha 置位点为空'))
  assert.ok(reds.some((r) => r.startsWith('BAD-LIFETIME：alpha = 世纪')))
  assert.ok(reds.some((r) => r.startsWith('BAD-POLARITY：alpha = 吸积')))
})

test('LL3 交互对合法性：真名册在册对零红；未注册引用/自对/重对各自判红', () => {
  const realSrc = readFileSync(STATE, 'utf8')
  assert.ok(PAIRS.length >= 12) // 交互对不能退化成空册——空册=矩阵病复发
  const badPairs: Pair[] = [
    { a: 'records', b: 'nope', note: 'x' },
    { a: 'records', b: 'records', note: 'x' },
    { a: 'records', b: 'recallCalls', note: 'x' },
    { a: 'recallCalls', b: 'records', note: 'x 反向重复' },
  ]
  const reds = validate(realSrc, LATCHES, badPairs)
  assert.ok(reds.some((r) => r === 'BAD-PAIR：交互对引用未注册位 nope'))
  assert.ok(reds.some((r) => r === 'SELF-PAIR：records'))
  assert.equal(reds.filter((r) => r.startsWith('DUPLICATE-PAIR：')).length, 1)
})

test('LL4 矩阵投影确定性 + 新鲜度：同输入两次渲染逐字节等；篡改即 MATRIX-STALE', () => {
  const realSrc = readFileSync(STATE, 'utf8')
  const a = renderMatrix(realSrc)
  const b = renderMatrix(realSrc)
  assert.equal(a, b) // 无时间戳、固定枚举序——生成物可 diff
  assert.ok(a.includes('ratchet 10：字段集与注册表双向相等'))
  for (const l of LATCHES) assert.ok(a.includes('`' + l.name + '` (:' + l.line + ')'), l.name)
  assert.ok(a.includes('C(33,2) = 528'))
  assert.deepEqual(checkMatrix(a, b), [])
  assert.deepEqual(checkMatrix(a + '\n手改一行\n', b), [
    'MATRIX-STALE：docs/latch-matrix.md 与注册表渲染不一致——重跑 npm run latches:emit',
  ])
})

test('LL5 真矩阵新鲜：盘上投影与注册表渲染逐字节一致（本地文档区缺席则 skip）', (t) => {
  if (!existsSync(MATRIX)) return t.skip('docs/latch-matrix.md 缺席（本地文档区，CI 无此面）')
  const disk = readFileSync(MATRIX, 'utf8')
  assert.deepEqual(checkMatrix(disk, renderMatrix(readFileSync(STATE, 'utf8')), MATRIX), [])
})
