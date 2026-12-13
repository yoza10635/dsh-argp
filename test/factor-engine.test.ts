/**
 * src/factor/engine.ts 组合根契约测试（design-2.0 §3.2；真 Session + graph 引擎当宿主）。
 *
 * 契约面：
 *  - 决策序：覆盖证明/新鲜度/体积驱动 pruneOrder（无 LLM）；
 *  - 硬保护：sticky 交集成员、未闭合轮 R、焦点非再生不落剪；
 *  - 发射：prune-tx 成对（shadowedRange=replace 范围逐区间）、桩 content-only、
 *    R 节点离场否——**永不离场**；桩文案禁引退役工具名；
 *  - 重放幂等：重复 decide 不双计、已剪（shadowed）不再入候选；
 *  - 可再生性时序纪律：重放批不采快照（regenerable 恒未知），在线新 R 才采样。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { FactorEngine, type FactorEngineHost } from '../src/factor/engine.ts'
import { eventText, sessionEvents } from '../src/log-access.ts'
import { FACTOR_COMPACTED_MARKER } from '../src/constants.ts'

async function makeFactorEngine(fileSnap?: Map<string, { mtimeMs: number; size: number }>): Promise<{ host: FactorEngineHost; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'factor test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  const host = engine as unknown as FactorEngineHost
  if (fileSnap !== undefined) host.fileSnapshot = (key: string) => fileSnap.get(key) ?? null
  return { host, factor: new FactorEngine(host) }
}

function appendUser(session: Session, text: string): void {
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
}

/** 一条完整协议组：A(内嵌 tool-call 块) × tool/call 日志事件 × tool/result(V3 形态)。 */
function appendGroup(session: Session, turn: number, callId: string, tool: string, args: string, resultText: string, isError = false): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing ' + tool }, { type: 'tool-call', id: callId, name: tool, arguments: args } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, callId, name: tool, arguments: args } as never)
  session.append('tool/result', {
    turn, step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: resultText }], isError }],
      source: { kind: 'tool', callId },
      id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
}

const READ_ARGS = '{"file_path":"C:/Proj/a.ts"}'

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

test('决策序：焦点实体被保护、非焦点旧 read 入剪；A+R 组整组离场 + 空 developer（2026-11-13 裁定）', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-order')
  host.bindSession(session)
  appendUser(session, '开始任务')
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'OLD CONTENT'.repeat(50))
  appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'NEW CONTENT'.repeat(50))
  appendUser(session, '收尾')

  const decision = factor.decide(session, 1000)
  assert.equal(decision.plan.pruneOrder.length, 1, '只有非焦点旧 read 可剪')
  const focalR = [...decision.candidates.entries()].find(([, x]) => x.turn === 2)
  assert.ok(focalR !== undefined)
  assert.equal(decision.plan.pruneOrder.includes(focalR[0]), false, '焦点实体非再生 → 硬保护')

  const result = factor.compactIfNeeded(session, 1000)
  assert.ok(result !== null, '压力目标可达必须发射')
  const events = sessionEvents(session) as unknown as Array<{ seq: number; type: string; data?: Record<string, unknown> }>
  const prunes = events.filter(e => e.type === 'compaction/prune')
  assert.equal(prunes.length, 1, '一个 A+R 组 ⇒ 一个 shadow-price 区间')
  const surfaceTexts = [...session.surface.nodes].map(s => eventText(session, s as number))
  assert.ok(!surfaceTexts.some(t => t.includes('OLD CONTENT')), '旧 R 随组离场')
  assert.ok(!surfaceTexts.some(t => t.includes('C:/Proj/a.ts')), '旧 A（args）随组离场')
  assert.ok(surfaceTexts.some(t => t.includes('NEW CONTENT')), '焦点 R 保留')
  assert.ok(surfaceTexts.some(t => t.includes('C:/Proj/b.ts')), '焦点 A 保留')
  const cps = [...session.surface.nodes].filter(s => {
    const e = events[s as number]
    const src = (e?.data as { source?: { kind?: string } } | undefined)?.source
    return e?.type === 'user/message' && src?.kind === 'compact-checkpoint'
      && JSON.stringify(e.data).includes(FACTOR_COMPACTED_MARKER)
  })
  assert.equal(cps.length, 1, '组剪落压缩检查点')
  assert.ok(!events.some(e => e.type === 'tool/result' && JSON.stringify(e.data).includes('已剪·因子')),
    '新方案不再产生 pointer/stub 文本')
  assert.ok(factor.ledger.prunedCount >= 1, '被剪账本入账（shadowed diff 投影）')
})

test('重放幂等：重复 decide 不双计；已剪不重复入候选', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-replay')
  host.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'X'.repeat(500))
  appendGroup(session, 2, 'c2', 'bash', '{"command":"npm run build"}', 'ok')
  factor.compactIfNeeded(session, 100)
  const n1 = factor.ledger.prunedCount
  factor.decide(session, 100)
  factor.decide(session, 100)
  assert.equal(factor.ledger.prunedCount, n1, 'rootSeq 去重：重复观察不双计')
})

test('硬保护：sticky 交集成员不落剪（同文件×错误码复发夹修复宣称）', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-sticky')
  host.bindSession(session)
  appendUser(session, '修 CI')
  appendGroup(session, 1, 'f1', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'ERROR ERESOLVE cannot resolve\nexit code 1', true)
  appendGroup(session, 2, 'w1', 'write', '{"file_path":"C:/Proj/a.ts"}', 'written')
  appendGroup(session, 3, 'f2', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'ERROR ERESOLVE cannot resolve\nexit code 1', true)
  appendUser(session, '继续')

  const d = factor.decide(session, 10000)
  const fSeq = [...d.candidates.entries()].find(([, x]) => x.tags.errorcodes.includes('ERESOLVE') && x.turn === 1)
  assert.ok(fSeq !== undefined, '失败 R 在候选集')
  assert.equal(d.plan.pruneOrder.includes(fSeq[0]), false, 'sticky 交集成员绝不入剪枝区间')
  assert.ok(d.stickyActive >= 1)
  const vocab = factor.vocabulary(session)
  assert.ok(vocab.text.includes('ERESOLVE'), 'sticky 标注行进词表')
})

test('resume 重放：新引擎实例从日志重建被剪账本与词表；桩不冒充 R', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-resume')
  host.bindSession(session)
  appendUser(session, '开始任务')
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'OLD'.repeat(100))
  appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'focus elsewhere')
  const r = factor.compactIfNeeded(session, 1000)
  assert.ok(r !== null)
  const n = factor.ledger.prunedCount
  // 模拟 resume：同 session 全新 FactorEngine（§1.5-9 无版本 pin 的续跑断言）
  const { FactorEngine: FE } = await import('../src/factor/engine.ts')
  const resumed = new FE(host)
  const vocab = resumed.vocabulary(session)
  assert.ok(vocab.text.includes('document:c:/proj/a.ts'), '被剪标签经日志重放重建（原 R 已离场 surface）')
  assert.equal(resumed.ledger.prunedCount, n, '重放账本与在线一致')
  const d = resumed.decide(session, 10)
  assert.ok(![...d.candidates.values()].some(x => x.resultText.startsWith('[已剪·因子]')),
    '桩不是新 R：不得入候选/sticky 通道（resolveRootSeqs 折链 + STUB_PREFIX 排除）')
})

test('open 轨不硬保护：单次失败（无宣称无复发）的 R 离开焦点后照常可剪', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-open-track')
  host.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'f1', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'npm ERR! ERESOLVE unresolved\ncode 1', true)
  appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'focus elsewhere')
  const d = factor.decide(session, 10000)
  const failed = [...d.candidates.entries()].find(([, x]) => x.tags.errorcodes.includes('ERESOLVE'))
  assert.ok(failed !== undefined)
  assert.equal(d.plan.pruneOrder.includes(failed[0]), true,
    'open 轨是观察对象不是硬保护位（误报防线：否则文本信号误报即杀剪枝面）')
})

test('未闭合轮硬保护：turn/start 未闭合时本轮 R 不参剪', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-openturn')
  host.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'OLD'.repeat(200))
  session.append('turn/start', { turn: 2 })
  // bash 族：command 键不会被 A 文本命中 ⇒ fresh 非焦点，硬保护位只能来自未闭合轮
  appendGroup(session, 2, 'c2', 'bash', '{"command":"cargo test"}', 'error: test failed\ncode 101')

  const d = factor.decide(session, 10000)
  const fresh = [...d.candidates.entries()].find(([, x]) => x.turn === 2)
  assert.ok(fresh !== undefined)
  assert.equal(d.plan.pruneOrder.includes(fresh[0]), false, '未闭合轮的 R 不进剪枝区间')
})

test('可再生性时序纪律：重放批恒未知，在线新增 R 才采样放行', async () => {
  // a.ts 键也在表里：MD6 变异（重放批也采样）会让 c1 拿到"伪事件时快照"而误放行
  const snap = new Map<string, { mtimeMs: number; size: number }>([
    ['c:/proj/a.ts', { mtimeMs: 500, size: 7 }],
    ['c:/proj/b.ts', { mtimeMs: 1000, size: 10 }],
  ])
  const { host, factor } = await makeFactorEngine(snap)
  const session = await makeSession('factor-regen')
  host.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'REPLAYED'.repeat(100))
  // 首观察 = 重放批：不采快照 → regenerable 恒未知（保守不可再生）
  const d1 = factor.decide(session, 10000)
  assert.ok([...d1.candidates.values()][0] !== undefined)
  assert.equal(d1.plan.pruneOrder.length, 0, '重放批无再生证明 ⇒ 无硬保护例外时仍按排序走；此处 a.ts 非焦点本可剪？——'
    + '实际焦点判据：turn1 即 latest 轮，a.ts 被 A args 回显引用 → 焦点非再生硬保护')
  // 在线新增 read b.ts（焦点内但**有再生证明**）：焦点不护可再生者（§2.3 难点1 答案）
  appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'ONLINE'.repeat(100))
  const d2 = factor.decide(session, 10000)
  assert.ok(d2.plan.pruneOrder.length >= 1, '可再生证明使在线 R 入剪')
  const firstSeq = d2.plan.pruneOrder[0]
  assert.equal(d2.candidates.get(firstSeq)?.turn, 2, '可再生（①键）压倒一切：焦点内可再生者先剪，焦点非再生者反而留守')
})

test('可再生性：多文件读逐文件对比自己的基线（全部未变才算可再生产，B3）', async () => {
  const base = new Map<string, { mtimeMs: number; size: number }>([
    ['c:/proj/a.ts', { mtimeMs: 500, size: 7 }],
    ['c:/proj/c.ts', { mtimeMs: 1000, size: 10 }],
    ['c:/proj/d.ts', { mtimeMs: 1000, size: 10 }],
  ])
  const firstTurn = async (id: string, dMtime: number): Promise<number | undefined> => {
    const current = new Map(base)
    const { host, factor } = await makeFactorEngine(current)
    const session = await makeSession(id)
    host.bindSession(session)
    appendUser(session, '任务')
    appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'REPLAYED'.repeat(100))
    factor.decide(session, 10_000) // 首观察=重放批：不采快照（时序纪律）
    // 在线新增：一次读两个文件（path 数组）。本笔 decide 完成快照采样（c.ts / d.ts 两条）。
    appendGroup(session, 2, 'c2', 'read', '{"path":["C:/Proj/c.ts","C:/Proj/d.ts"]}', 'MULTI'.repeat(100))
    factor.decide(session, 10_000)
    // 采样之后才改文件：这才是"读后已变"的真实形态（基线在观察时已冻结）。
    current.set('c:/proj/d.ts', { mtimeMs: dMtime, size: 10 })
    // target=1：只取排序首位 ⇒ 谁先被剪直接暴露再生证明。
    const d = factor.decide(session, 1)
    const seq = d.plan.pruneOrder[0]
    return seq === undefined ? undefined : d.candidates.get(seq)?.turn
  }
  assert.equal(await firstTurn('regen-multi-stable', 1000), 2,
    '★两文件均未变 ⇒ 可再生产 ⇒ 最新轮也先剪（0-再生键压倒轮龄）')
  assert.equal(await firstTurn('regen-multi-changed', 2000), 1,
    '★任一文件已变 ⇒ 不可再生 ⇒ 回落到旧者先剪（旧实现两种形态都恒 false）')
})

test('降级链：目标不可达只报缺口，不拉硬保护入区、不静默', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('factor-shortfall')
  host.bindSession(session)
  appendUser(session, '任务')
  session.append('turn/start', { turn: 1 })
  appendGroup(session, 1, 'c1', 'read', READ_ARGS, 'BIG'.repeat(300)) // 唯一候选在未闭合轮 → 硬保护
  const before = sessionEvents(session).length
  const result = factor.compactIfNeeded(session, 500)
  assert.equal(result, null, '可剪面为零：不发射')
  assert.equal(sessionEvents(session).length, before, '不发射 = 零写入')
})

test('§D 影子反事实：开/关发射逐字节同；shadow 只旁路记录，降级硬保护只可能多释放', async () => {
  const build = async (id: string) => {
    const { host, factor } = await makeFactorEngine()
    const session = await makeSession(id)
    host.bindSession(session)
    appendUser(session, '修 CI')
    appendGroup(session, 1, 'f1', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'ERROR ERESOLVE cannot resolve\nexit code 1', true)
    appendGroup(session, 2, 'w1', 'write', '{"file_path":"C:/Proj/a.ts"}', 'written')
    appendGroup(session, 3, 'f2', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'ERROR ERESOLVE cannot resolve\nexit code 1', true)
    appendUser(session, '继续')
    return { factor, session }
  }
  // OFF: baseline emitted order.
  const off = await build('shadow-off')
  const orderOff = [...off.factor.decide(off.session, 100000).plan.pruneOrder]

  // ON: env-gated; must emit the identical plan, and write a shadow log line.
  const logf = join(tmpdir(), 'argp-shadow-' + Date.now() + '.jsonl')
  process.env['ARGP_FACTOR_SHADOW'] = '1'
  process.env['ARGP_FACTOR_SHADOW_LOG'] = logf
  try {
    const on = await build('shadow-on')
    const dOn = on.factor.decide(on.session, 100000)
    assert.deepEqual(dOn.plan.pruneOrder, orderOff, 'shadow 开关不得改变发射 pruneOrder')
    assert.ok(existsSync(logf), 'shadow 日志应落盘')
    const line = JSON.parse(readFileSync(logf, 'utf-8').trim().split('\n').pop() as string)
    assert.ok(line.shadowReleased >= line.curReleased, '把 sticky/focal/err 降级为软排序只可能多释放')
    assert.ok(line.shadowShortfall <= line.curShortfall, '降级后缺口不可能变大')
    assert.ok((line.extraSeqs ?? []).some((e: { demoted: string[] }) => e.demoted.length > 0),
      '额外释放的枚必来自被降级的硬保护位')
  } finally {
    delete process.env['ARGP_FACTOR_SHADOW']
    delete process.env['ARGP_FACTOR_SHADOW_LOG']
    if (existsSync(logf)) unlinkSync(logf)
  }
})

// S7 批（R 批三，2026-12-09）：CFG-5 疑点定案的 timing 锁——shadow 两枚 env 系
// **每 decide() 活读**（@live，engine.ts:810/resolveShadowLogPath 现读 process.env），
// env-world 头注 @boot 已在定案批改标。本锁防「改回构造期快照」的时序腐烂。
test('SH-T1 shadow timing 锁：同一引擎实例内 env 中途开→关→开，落盘随行随行停（boot 快照不容）', async () => {
  const { host, factor } = await makeFactorEngine()
  const session = await makeSession('shadow-timing')
  host.bindSession(session)
  appendUser(session, '修 CI')
  appendGroup(session, 1, 'f1', 'edit', '{"file_path":"C:/Proj/a.ts"}', 'ERROR ERESOLVE cannot resolve\nexit code 1', true)
  appendGroup(session, 2, 'w1', 'write', '{"file_path":"C:/Proj/a.ts"}', 'written')
  appendUser(session, '继续')
  const logf = join(tmpdir(), 'argp-shadow-t-' + Date.now() + '.jsonl')
  const lineCount = (): number => existsSync(logf)
    ? readFileSync(logf, 'utf-8').trim().split('\n').filter(Boolean).length
    : 0
  try {
    factor.decide(session, 100000)
    assert.equal(lineCount(), 0, 'env 关 ⇒ 零落盘（缺省面只读不写）')
    process.env['ARGP_FACTOR_SHADOW'] = '1'
    process.env['ARGP_FACTOR_SHADOW_LOG'] = logf
    factor.decide(session, 100000)
    assert.equal(lineCount(), 1, '中途开启后**下一次** decide 即落盘 ⇒ 消费点活读 process.env，非构造快照')
    delete process.env['ARGP_FACTOR_SHADOW']
    factor.decide(session, 100000)
    assert.equal(lineCount(), 1, '中途关 ⇒ 立即停写（快照缓存形必在此留新行）')
    process.env['ARGP_FACTOR_SHADOW'] = '1'
    factor.decide(session, 100000)
    assert.equal(lineCount(), 2, '再开 ⇒ 再写（双向活读，两向皆 lock）')
  } finally {
    delete process.env['ARGP_FACTOR_SHADOW']
    delete process.env['ARGP_FACTOR_SHADOW_LOG']
    if (existsSync(logf)) unlinkSync(logf)
  }
})
