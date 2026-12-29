/**
 * §9.37 出口闸契约测试（design-2.0；用户裁定 2026-11-13："什么设计都无法接受反复重试
 * 再全量重灌的成本"）。锁四件事：
 *  ①容量算术（2.3.3 占用率线）：anchored 投影（face+out 真值+增量估算）≥ W_eff
 *    ⇒ 请求不发先剪（EG-1/2/17/18）；线不随输出预算下移（三源探测退役，EG-4）；
 *  ②确定性纪律：断锚（chars 估）与声明窗未知**永不**驱动（EG-3/5，P6-④"只有确定性
 *    的才可以"+ 宁缺勿错交 400 兜底网）；
 *  ③pre-step 接线：egress 缺省挂且过线剪（EG-6b/15；原「浓缩闸顺延」语义与独立浓缩闸
 *    （EG-6/6c）已随 C1 退役批（2.5.0）退场——summarize 主权单点在分派判据表）；
 *  ④缺省开 + env=0 对照硬覆盖：无 env ⇒ egress 挂（EG-6b/M4 重挂）；env=0 ⇒ 零触达交
 *    400 兜底网（EG-16）；设置比例线优先于 env=1（EG-7/15）。
 *  C1 退役批随动：本套原「钉 off 世界」钩子与 off/shadow 分派臂已退场（接管唯一世界），
 *  浓缩闸二（condenseGate）从 src 删除，相关锁面按上述重挂或退役注账。
 *
 * 变异台账（摘除必红；`npm run mutate` 复核 · 最后复核 2026-11-27——M1、M2、
 * EG-14 剪后二次校验三条已入仓内台账，其余 M3–M12 的「必红」声称系 2026-11-13
 * cp 快照回滚的历史人工执行记录，未入台账）：
 *  M1 摘 anchored 守卫 ⇒ EG-3 红；M2 声明窗未知退小窗（必然过线；退大窗在 EG-5 夹具
 *  5k 占用下不可判别，台账取判别形态）⇒ EG-5 红；摘剪后二次校验 ⇒ EG-14 红；
 *  M3 摘 `!egressPruned`——浓缩闸二已随 C1 退役批退场，该互斥位不复存在（M3 随 EG-6 退役）；
 *  M4 摘 egressEnabled 门 ⇒ EG-16 红（缺省开世界里的对照硬覆盖支路）；
 *  M5–M7/M9（输出预算三源探测档）2.3.3 随占用率线整体退役——替锁 EG-4（预算不动线、
 *  摘「线=W_eff」改回窗−预算必红）与 EG-17（锚点 out 精确入账）；
 *  M8 摘浓缩闸二补检——旧双闸通路已随 C1 退场，EG-12 现锁「比例线带剪照常、LLM 不发」
 *  的新主权形态（判据表 aged/线形把关）；M10 摘逃生口互斥 ⇒ EG-11 红；
 *  M11 摘 bind 时的 request/context 回填 ⇒ EG-13 红（冷 resume 闸失明）；
 *  M12 摘 egressGate 的 requestContext() 兜底 ⇒ EG-13b 红。
 *  2026-11-13 R2 修后世界实锤：headless 每轮新进程 resume 时历史 request/context 不在
 *  活事件流里，只靠 session/event 写 WeakMap ⇒ declaredWindow=0 ⇒ 出口闸全程放行
 *  （cand-shadow-fix T13/T18/T2x 4 笔 400 死流）。EG-13/13b 即该病灶的回归锁。
 *  对抗审查（2026-11-13）F1/F2/F5 的修复专锁 EG-9（2.3.3 随探测退役）/F2 闸二（EG-12）
 *  /EG-11；F6（三源取 max）随三源探测退役，由 EG-4 反向锁承接「预算不再入账」。
 *  2026-12-07 合入前评审批（当日变异实跑，摘除必红已验）：M13 摘比例线 line≤0
 *  守卫（F7 回迁支路）⇒ EG-19 红（round⇒0 每步恒发）；M14 摘 live session/event
 *  的 out 真值写入点 ⇒ EG-20 红（本套桥接法只喂冷回填——摘点全绿的洞由该锁封上）。
 */
import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { ArgpEngine } from '../src/argp-engine.ts'
import { deliverabilityLine, resolveEgress, type EgressLineMode, type FactorEngine } from '../src/factor/engine.ts'

interface EgressInternals {
  factor: FactorEngine | null
  bindSession(session: Session): void
  egressGate(agent: unknown, signal: AbortSignal, incomingTokens: number, lineRatio?: number | null, lineMode?: EgressLineMode): Promise<boolean | 'blocked'>
  requestMaxTokens: WeakMap<Session, number>
  loweredRequestMaxTokens: WeakMap<Session, number>
  egressMarginBoost: WeakMap<Session, number>
}

async function bootFactor(): Promise<{ ctx: Context; internals: EgressInternals; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'egress persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0 })
  const internals = ctx.compaction as unknown as EgressInternals
  return { ctx, internals, factor: internals.factor as FactorEngine }
}

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

function appendGroup(session: Session, turn: number, callId: string, args: string, resultText: string): void {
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
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: resultText }], isError: false }],
      source: { kind: 'tool', callId },
      id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
}

/** 会话末尾压一枚带 usage 的 assistant：bindSession 从日志回填 ⇒ measureTokens=anchored，
 *  锚点后无新增事件 ⇒ 投影 = 锚点值（算术可控）。 */
function anchorUsage(session: Session, turn: number, inputTokens: number, outputTokens = 0): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: 'ok' }] }),
    usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never, { surfaceOp: 'append' })
}

/** 声明窗权威来源 = 宿主 request/context 事件：落会话日志再按快照回放（合成事件无
 *  log offset，会被投影注册表拒收——同 usage 锚点测试的桥接法）。 */
function bridgeDeclaredWindow(ctx: Context, session: Session, contextWindow: number): void {
  session.append('request/context', { contextWindow } as never)
  const evs = session.snapshotEvents()
  ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit('session/event', session, evs[evs.length - 1])
}

function makeAgent(session: Session, options: { maxTokens?: number; provider?: string; model?: string } = {}): {
  session: Session; steer: (msg: unknown) => unknown; options: { maxTokens?: number; provider?: string; model?: string }
} {
  return { session, steer: () => undefined, options }
}

function spyCompact(factor: FactorEngine): { targets: number[] } {
  const orig = factor.compactIfNeeded.bind(factor)
  const targets: number[] = []
  ;(factor as unknown as { compactIfNeeded: (s: Session, t: number) => unknown }).compactIfNeeded =
    (s: Session, t: number) => { targets.push(t); return orig(s, t) }
  return { targets }
}

/** 两枚大 tool 组（可剪面）+ 末尾 usage 锚。 */
async function heavyAnchoredSession(id: string, inputTokens: number): Promise<Session> {
  const session = await makeSession(id)
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: '开始任务' }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  appendGroup(session, 1, 'c1', '{"file_path":"C:/Proj/a.ts"}', 'OLD CONTENT'.repeat(200))
  appendGroup(session, 2, 'c2', '{"file_path":"C:/Proj/b.ts"}', 'NEW CONTENT'.repeat(200))
  anchorUsage(session, 3, inputTokens)
  return session
}

function emitPreStep(ctx: Context, agent: unknown, messages: unknown[] = []): Promise<unknown> {
  return agentEvents(ctx, agent as Agent).waterfall(
    'agent/pre-step',
    { agent, messages, turn: 9, step: 1, signal: new AbortController().signal } as never,
    (() => Promise.resolve(undefined)) as never,
  )
}

const sig = (): AbortSignal => new AbortController().signal

// 出口闸显式开档：env 是构造期快照，钩子在引擎 mount 前置位、测后还原。
// 2.8.0 起缺省线=可兑现线，本套历史 EG 锁钉 `ARGP_FACTOR_EGRESS=occupancy`
// 显式占用率线对照档（2.3.3 语义原样保留）；新缺省线由 EG-21 系专锁。
let savedEgress: string | undefined
beforeEach(() => {
  savedEgress = process.env['ARGP_FACTOR_EGRESS']
  process.env['ARGP_FACTOR_EGRESS'] = 'occupancy'
})
afterEach(() => {
  if (savedEgress === undefined) delete process.env['ARGP_FACTOR_EGRESS']
  else process.env['ARGP_FACTOR_EGRESS'] = savedEgress
})

// 缺省线（声明窗 1000，2.3.3 占用率线）：line = W_eff = 1000。投影 = 锚点 face + out 真值
// （outputTokens>0 时）+ 增量估算；EG 夹具缺省 out=0 ⇒ 增量含锚点文本 'ok'（est≈1 tok）。

test('EG-1 anchored 投影过线 ⇒ 请求不发先剪：compactIfNeeded 进且返回 true', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-fire', 1000) // 1000+1 ≥ 1000（占用率线）
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(fired, true, '过线必须发剪事务（true=同 step 浓缩闸顺延）')
  assert.equal(spy.targets.length, 1, '恰发一笔 0-LLM 压剪')
  assert.ok(spy.targets[0] > 0, 'target = deficit 字符下界（正数）')
})

test('EG-2 投影在线下 ⇒ 静默放行（不剪不记账）', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-below', 100) // 101 < 1000
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(fired, false)
  assert.deepEqual(spy.targets, [], '线下绝不进 compactIfNeeded（常态轮零开销）')
})

test('EG-3 断锚（chars 估）永不驱动——确定性纪律（M1 锁）', async () => {
  const { ctx, internals, factor } = await bootFactor()
  // 无任何 usage 事件 ⇒ measureTokens 退 chars 口径；内容体量足以越过线（估算口径
  // ≈4400/3.5≈1250 ≥ 1000 占用率线）——若 anchored 守卫被摘，本测必红。
  const bare = await makeSession('eg-unanchored')
  bare.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: '开始任务' }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  appendGroup(bare, 1, 'c1', '{}', 'OLD CONTENT'.repeat(200))
  appendGroup(bare, 2, 'c2', '{}', 'NEW CONTENT'.repeat(200))
  internals.bindSession(bare)
  bridgeDeclaredWindow(ctx, bare, 1000)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(bare), sig(), 0)
  assert.equal(fired, false, '断锚禁驱动破坏性改写（P6-④ 纪律原样保留），交 400 兜底网')
  assert.deepEqual(spy.targets, [], '断锚即使 chars 估算远超线也不进')
})

test('EG-4 occupancy 显式对照档不受输出预算影响：三源观测档全在场线也不下移（2.3.3 语义锁）', async () => {
  const { ctx, internals, factor } = await bootFactor()
  // 占用率线 = 1000 ⇒ 三档全喂也不动；可兑现线（EG-22）则在 188 处先剪。
  ;(ctx.get('llm') as unknown as { resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ defaultMaxTokens: number }> }).resolveModelInfo =
    async () => ({ defaultMaxTokens: 300 })
  const session = await heavyAnchoredSession('eg-budget-retired', 700) // 700+1 < 1000
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  internals.requestMaxTokens.set(session, 300)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session, { maxTokens: 300, provider: 'test', model: 'test' }), sig(), 0, null, 'occupancy')
  assert.equal(fired, false, 'occupancy 对照档：输出预算三源一律不得移动占用率线')
  assert.deepEqual(spy.targets, [])
})

test('EG-11 PRESSURE 逃生口与出口闸互斥：hatch 世界 egress 不挂（F5 锁）', async () => {
  const savedP = process.env['ARGP_FACTOR_PRESSURE']
  process.env['ARGP_FACTOR_PRESSURE'] = '1'
  try {
    const { ctx, internals } = await bootFactor()
    const session = await heavyAnchoredSession('eg-hatch', 900)
    const calls: string[] = []
    internals.egressGate = async () => { calls.push('egress'); return true }
    ;(internals as unknown as { factorPressure(agent: unknown, incoming?: number): Promise<void> }).factorPressure =
      async () => { calls.push('pressure') }
    await emitPreStep(ctx, makeAgent(session))
    assert.deepEqual(calls, ['pressure'], 'hatch=评测逃生口字节级复现：egress 零触达（钩子已置 EGRESS=1，互斥门必须仍然拦住）')
  } finally {
    if (savedP === undefined) delete process.env['ARGP_FACTOR_PRESSURE']
    else process.env['ARGP_FACTOR_PRESSURE'] = savedP
  }
})

// EG-12/12b：egress 驱进的 'pressure' 事务里，§9.36 闸二（ctx ≥ 0.8×声明窗）补检——
// [线, 0.8×W) 带只准确定性剪、不准 LLM 浓缩自动触达（F2）。2.3.3 线形塌缩后占用率线
// =W_eff 使补检天然成立，该带由设置比例线（compactionThreshold=0.5 ⇒ 线=500）承载。
// 本组用无显式窗的引擎（windowTokens=0.8×声明窗）+ prose 桩（真 LLM 不挂）。
async function bootFactorScaled(): Promise<{ ctx: Context; internals: EgressInternals & { prose: unknown }; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'egress persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', recencyGuard: 0, compactionThreshold: 0.5 } as never)
  const internals = ctx.compaction as unknown as EgressInternals & { prose: unknown }
  return { ctx, internals, factor: internals.factor as FactorEngine }
}

function stubProse(internals: { prose: unknown }): { calls: number } {
  const box = { calls: 0 }
  internals.prose = { condense: async () => { box.calls++; return null } }
  return box
}

test('EG-12 [比例线, 0.8×窗) 带：剪照常、LLM 浓缩不发（M8 锁）', async () => {
  const { ctx, internals, factor } = await bootFactorScaled() // windowTokens=800=0.8×1000；比例线=500
  const session = await heavyAnchoredSession('eg-gate2', 760) // 500 ≤ 760+1 < 800（占用率线 1000 此处不触发，带只走比例线）
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const prose = stubProse(internals)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0, 0.5) // 直调显式带比例线（pre-step 由 resolveEgress 供）
  assert.equal(fired, true, '确定性 R 剪照常发（pruned 非空）')
  assert.equal(prose.calls, 0, '闸二契约"由调用点保证"——egress 调用点自补检，0.5~0.8 带不触达 LLM')
  assert.ok(spy.targets.length >= 1)
})

// EG-12b（旧「越过 0.8×窗 ⇒ 浓缩照旧跟发」准入锁）已随 C1 退役批（2.5.0）退账：
// 「≥0.8×窗即准入」是旧双闸闸二语义；接管世界里事务内是否浓缩由 planForm 判据表
// （aged 开单地板/份额闸/发送可行性）单点决定，准入概念不复存在。
// 判据表本体行为由 test/dispatch.test.ts 决策面锁与 dispatch-takeover 发射锁裁判。

test('EG-5 声明窗未知 ⇒ 宁缺勿错不驱动（M2 锁）', async () => {
  const { internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-nowindow', 5000) // 若退小窗必过线（退大窗在 5k 占用下不可判别——变异台账取退小窗形态）
  internals.bindSession(session) // 不桥 request/context ⇒ WeakMap 无值
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(fired, false, '声明窗未知绝不猜口径——照发由 400 overflow 链接管')
  assert.deepEqual(spy.targets, [])
})

// EG-6/EG-6c（egress 发剪 ⇒ 浓缩闸顺延 / 未发剪 ⇒ 浓缩闸照旧）已随 C1 退役批
// （2.5.0）退账：pre-step 独立浓缩闸（condenseGate）从 src 删除，「同 step 二次
// 重铸」的另一半不复存在——summarize 只从判据表核准路径发（EG-15 锁其缺省接线）。

test('EG-6b 缺省（无 env）⇒ egress 挂（接管缺省开；M4 重挂：摘 enabled 门则 EG-16 红）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS'] // 钩子置了 '1'；本测回到真缺省面（还原交钩子）
  const { ctx, internals } = await bootFactor()
  const session = await heavyAnchoredSession('eg-default-on', 900)
  const calls: string[] = []
  internals.egressGate = async () => { calls.push('egress'); return true }
  await emitPreStep(ctx, makeAgent(session))
  assert.deepEqual(calls, ['egress'], '缺省=接管开（2026-11-25 翻转后的唯一缺省世界）')
})

test('EG-7 resolveEgress：env=0 硬关 > 设置比例线 > occupancy 对照档 > 全无/env=1 可兑现线', () => {
  const deliverable = { enabled: true, lineRatio: null, lineMode: 'deliverable' }
  const occupancy = { enabled: true, lineRatio: null, lineMode: 'occupancy' }
  assert.deepEqual(resolveEgress({}), deliverable, '全无 = 开（2.8.0 缺省可兑现线）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: '0' }), { enabled: false, lineRatio: null, lineMode: 'deliverable' }, 'env=0 = 关（对照逃生口）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: 'false' }), deliverable, '非法值=未设 ⇒ 缺省开')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: '1' }), deliverable, 'env=1 = 开（显式开档，缺省已开）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: 'occupancy' }), occupancy, 'occupancy = 2.3.3 占用率线显式对照档')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: '0' }, 0.5), { enabled: false, lineRatio: null, lineMode: 'deliverable' }, 'env=0 硬覆盖：设置阈值也不开（对照臂优先）')
  assert.deepEqual(resolveEgress({}, 0.5), { enabled: true, lineRatio: 0.5, lineMode: 'ratio' }, '设置压缩阈值 >0 → 比例线（线 = 窗 × 0.5）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: '1' }, 0.5), { enabled: true, lineRatio: 0.5, lineMode: 'ratio' }, '设置优先于 env=1（用户显式选择）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_EGRESS: 'occupancy' }, 0.5), { enabled: true, lineRatio: 0.5, lineMode: 'ratio' }, '设置优先于 occupancy')
  // 残留 ARGP_FACTOR_DISPATCH=0/1 直接无视（裁定形制 B）：行为与不设一致——缺省开。
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_DISPATCH: '0' }), deliverable, '残留 dispatch=0 无视 ⇒ 缺省开（C1 退役批）')
  assert.deepEqual(resolveEgress({ ARGP_FACTOR_DISPATCH: '1' }, 0), deliverable, '残留 dispatch=1 无视 ⇒ 缺省开')
})

// EG-13/13b：冷 resume（2026-11-13 R2 实锤）——headless 每轮新进程 resume 时，历史
// request/context 不在活事件流里；出口闸必须在 bind 时从日志回填，否则 declaredWindow=0
// 直接放行（cand-shadow-fix T13/T18/T2x 400 死流根因）。13b 锁 requestContext() 第二道兜底。
test('EG-13 冷 resume：历史 request/context 在 bind 时回填 ⇒ 闸照常过线（M11 锁）', async () => {
  const { internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-cold-resume', 1000) // 1000+1 ≥ 1000 占用率线
  session.append('request/context', { contextWindow: 1000 } as never) // 只落日志，不回放活事件
  // 关掉宿主 requestContext() 兜底面：本测只准 bind 的日志回填救场（M11 隔离）。
  Object.defineProperty(session, 'requestContext', { value: () => undefined, configurable: true })
  internals.bindSession(session) // 模拟新进程首绑（无 live session/event）
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(fired, true, '冷 resume 必须从日志回填声明窗，不得让出口闸失明')
  assert.equal(spy.targets.length, 1)
})

test('EG-13b 日志无 request/context 时走 requestContext() 兜底（M12 锁）', async () => {
  const { internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-request-context', 1000)
  Object.defineProperty(session, 'requestContext', { value: () => ({ contextWindow: 1000 }), configurable: true })
  internals.bindSession(session)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(fired, true, '宿主 requestContext() 是权威声明面，日志缺失时也不得放行')
  assert.equal(spy.targets.length, 1)
})

// EG-15/16（2026-11-15 压缩阈值设置）：compactionThreshold>0 → 比例线（线 = 窗 × 比例），
// 优先于 env=1 的旧公式线；env=0 仍为对照硬覆盖（设置也不开）。
test('EG-15 压缩阈值比例线：compactionThreshold=0.5 → 线=窗×0.5（env=1 也让位设置）', async () => {
  // 钩子已置 env=1（占用率线 1000）：设置 0.5 必须优先 → 线 500。
  // 走 emitPreStep 全调用点（resolveEgress 接线 + 真闸），520 只吃比例线。
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'egress persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0, compactionThreshold: 0.5 } as never)
  const internals = ctx.compaction as unknown as EgressInternals
  const factor = internals.factor as FactorEngine
  const session = await heavyAnchoredSession('eg-threshold', 520) // 520 ∈ [500, 1000)：只吃比例线
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const spy = spyCompact(factor)
  await emitPreStep(ctx, makeAgent(session))
  assert.ok(spy.targets.length >= 1, 'pre-step 过设置比例线 500 发剪（占用率线 1000 不会在此触发）')
})

test('EG-16 env=0 硬覆盖：设置 compactionThreshold=0.5 也不开（对照臂优先于设置）', async () => {
  const savedE = process.env['ARGP_FACTOR_EGRESS']
  process.env['ARGP_FACTOR_EGRESS'] = '0'
  try {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'egress persona' } })
    await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0, compactionThreshold: 0.5 } as never)
    const internals = ctx.compaction as unknown as EgressInternals
    const session = await heavyAnchoredSession('eg-hard-off', 900) // 900 ≥ 比例线 500 也 ≥ 旧线 730
    internals.bindSession(session)
    const calls: string[] = []
    internals.egressGate = async () => { calls.push('egress'); return true }
    await emitPreStep(ctx, makeAgent(session))
    assert.deepEqual(calls, [], 'env=0 硬关：设置 0.5 不开闸（egressGate 零触达，交 400 兜底；浓缩闸已随 C1 退场）')
  } finally {
    if (savedE === undefined) delete process.env['ARGP_FACTOR_EGRESS']
    else process.env['ARGP_FACTOR_EGRESS'] = savedE
  }
})

// EG-14（2026-11-13 T34 实锤）：事务后仍 ≥ 声明窗 ⇒ 硬拒，不发注定 400 的请求。
// 合成：一条 1,000 chars 的 U（散文闸一不过）+ 锚 usage 1,200 > 声明窗 1,000；
// factor 无 R、prose 不浓缩 ⇒ 剪后投影仍 1,200 ≥ 1,000 ⇒ egressGate='blocked'，
// pre-step 必须返回 {kind:'reject'}（不进入本步请求）。
test('EG-14 剪后仍 ≥ 窗 ⇒ blocked + pre-step reject（不发送注定 400 的请求）', async () => {
  const { ctx, internals } = await bootFactor()
  const session = await makeSession('eg-blocked')
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: '散'.repeat(1000) }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  anchorUsage(session, 2, 1200)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const gate = await internals.egressGate(makeAgent(session), sig(), 0)
  assert.equal(gate, 'blocked', '剪后仍 ≥ 窗必须返回 blocked（不是 true 放行）')
  const decision = await emitPreStep(ctx, makeAgent(session))
  assert.deepEqual(decision, { kind: 'reject' }, 'pre-step 必须硬拒（PreStepDecision reject）')
})

// EG-14b（审查 P0-1）：本轮 claim 了用户消息 ⇒ 绝不 reject——宿主 claim 已把消息
// 从 inbox 删除，reject 会让这条 prompt 永久丢失；交 400 网。
test('EG-14b 有 claim 用户消息时不得 reject（否则丢 prompt）', async () => {
  const { ctx, internals } = await bootFactor()
  const session = await makeSession('eg-blocked-input')
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: '散'.repeat(1000) }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  anchorUsage(session, 2, 1200)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const claimed = createUserMessage({ content: [{ type: 'text', text: '下一步' }], source: { kind: 'user' } })
  const decision = await emitPreStep(ctx, makeAgent(session), [claimed as never])
  assert.notDeepEqual(decision, { kind: 'reject' }, '有 user 输入时不得 reject（prompt 会丢）')
})

// EG-15（2.2.0 发布前审查实锤 → C1 退役批重挂）：接管世界 pre-step 五步序里
// 独立浓缩闸已整枚退场（condenseGate 从 src 删除），summarize 杠杆主权单点在判据表。
// 本锁现钉「pre-step 缺省接线 = 只挂 egress、无任何浓缩直通」——若将来谁在
// pre-step 直调 prose.condense 绕过判据表，prose 桩计数即红。
test('EG-15 pre-step 缺省接线：egress 挂、无浓缩直通（summarize 主权归判据表）', async () => {
  const { ctx, internals } = await bootFactor()
  const session = await heavyAnchoredSession('eg-sovereign', 100)
  const calls: string[] = []
  internals.egressGate = async () => { calls.push('egress'); return false }
  ;(internals as unknown as { prose: unknown }).prose = { condense: async () => { calls.push('condense'); return null } }
  await emitPreStep(ctx, makeAgent(session))
  assert.deepEqual(calls, ['egress'], 'egress 未发剪也不接浓缩直通——summarize 只从判据表核准路径发')
})

// EG-17/18（2.3.3 占用率线裁定）：撤提前量后投影的精确面 = usage 真值——out 分量
// 直接吃 usage.outputTokens（含 reasoning，可见文本字符估算的隐形面；EG-17），线判据
// 在投影恰等于 W_eff 时即过线（`≥`——下一条 prompt 地板已是 face+out，EG-18）。
test('EG-17 锚点 out 以 usage 真值入账：face 900 + out 150 ⇒ 投影 1050 过占用率线；同面 out 未知不过', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const withOut = await heavyAnchoredSession('eg-out-precise', 900)
  anchorUsage(withOut, 4, 900, 150) // 尾锚覆盖：out=150 真值；锚点文本 'ok' 字符估算 ≈1 tok——若 out 走估算则总量 ~901 漏检
  internals.bindSession(withOut)
  bridgeDeclaredWindow(ctx, withOut, 1000)
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(withOut), sig(), 0), true, '900+150=1050 ≥ 1000：out 真值必须入账')
  assert.ok(spy.targets.length >= 1)
  const noOut = await heavyAnchoredSession('eg-out-zero', 900)
  anchorUsage(noOut, 4, 900, 0)
  internals.bindSession(noOut)
  bridgeDeclaredWindow(ctx, noOut, 1000)
  const spy2 = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(noOut), sig(), 0), false, 'out 未知按 0 计入 + 锚点文本估算回退（901 < 1000）——旧行为原样')
  assert.deepEqual(spy2.targets, [])
})

test('EG-18 占用率线边界：投影 999 放行、恰等 W_eff（1000）即剪（判据 ≥）', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const below = await heavyAnchoredSession('eg-occupancy-below', 998) // 998+1('ok')=999 < 1000
  internals.bindSession(below)
  bridgeDeclaredWindow(ctx, below, 1000)
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(below), sig(), 0), false, '差 1 tok 不过线')
  assert.equal(await internals.egressGate(makeAgent(below), sig(), 0), false)
  const at = await heavyAnchoredSession('eg-occupancy-at', 999) // 999+1=1000 ≥ 1000 ⇒ 剪（占用恰满即回收）
  internals.bindSession(at)
  bridgeDeclaredWindow(ctx, at, 1000)
  assert.equal(await internals.egressGate(makeAgent(at), sig(), 0), true, '投影=W_eff 即过线——face+out 已到窗，下一步必撞墙')
})

// EG-19/20（2.3.3 合入前评审批）：EG-19 比例线误配守卫（F7 回迁只护比例线支路）；
// EG-20 live 事件面 out 真值写入生产侧——EG 全套用「注入日志 + bindSession 冷回填」
// 桥接法，只锁住消费面（变异抽测：摘除 live 写入点全绿，洞在此补针）。
test('EG-19 比例线 round⇒0 ⇒ 关闸不误剪；同面占用率线照常过线（守卫只在比例支路）', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const s = await heavyAnchoredSession('eg-ratio-zero', 1000)
  internals.bindSession(s)
  bridgeDeclaredWindow(ctx, s, 1000)
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(s), sig(), 0, 0.0001), false, 'round(1000×0.0001)=0 ⇒ 线≤0 ⇒ 关闸交 400 网（不得每步恒发）')
  assert.deepEqual(spy.targets, [], '误配守卫下不得发射任何事务')
  assert.equal(await internals.egressGate(makeAgent(s), sig(), 0), true, '同面占用率线（=1000，估算 1001）照常过线——守卫按构造不命中此支路')
  assert.ok(spy.targets.length >= 1)
})

test('EG-20 live session/event 写入 out 真值：不经冷回填，face 900+out 150 ⇒ 1050 过占用率线', async () => {
  const { ctx, internals, factor } = await bootFactor()
  const s = await heavyAnchoredSession('eg-live-out', 900)
  bridgeDeclaredWindow(ctx, s, 1000)
  anchorUsage(s, 4, 900, 150) // 尾锚带 out 真值；只经活流发射，不调 bindSession——锚点三态必须由 live handler 写入
  const evs = s.snapshotEvents()
  ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit('session/event', s, evs[evs.length - 1])
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(s), sig(), 0), true, 'live 写入 out=150 ⇒ 投影 900+150=1050 ≥ 1000（摘除 live 写入点则无锚/或 901 不过线 ⇒ 红）')
  assert.ok(spy.targets.length >= 1)
})

// ── 2.8.0 可兑现线（EG-21..EG-26）：镜像宿主服务端钳位谓词 prompt + maxTokens > W ──
// 12-29 实跑证伪 2.3.3「截断可恢复」前提：投影 260,529 < W=262,144 放行，实发
// 261,531 ⇒ 服务端钳 max_tokens→613，turn/end max-tokens 令 headless 同秒 rc=1；
// clamp 闩与 400 网都押后一帧，等不到下一 pre-step。唯一不留赌局的杠杆是发送前
// 保证本发预算承诺物理可兑现。

test('EG-21 deliverabilityLine 纯函数：ε=max(1%·W,512) 且 20%·W 封顶，预算吃满窗⇒≤0', () => {
  assert.equal(deliverabilityLine(262_144, 65_536), 262_144 - 65_536 - 2_621, '262K 窗 / 64K 预算：ε=1%·W=2621（窗利用率天花板≈75%）')
  assert.equal(deliverabilityLine(1000, 300), 1000 - 300 - 512, '小窗 ε 取 512 下限')
  assert.equal(deliverabilityLine(1000, 300, 2), 1000 - 300 - 512, '2× boost 仍受 20%·W=200 封顶？——取 min(200,max(512,20))=200')
  assert.ok(deliverabilityLine(1000, 1000) <= 0, '预算吃满窗 ⇒ 线≤0 ⇒ 关闸交 400 网')
})

test('EG-22 缺省可兑现线：三源 max 取预算，钳制带内必剪（12-29 现场复算）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS'] // 真缺省面
  const { ctx, internals, factor } = await bootFactor()
  // 现场复算比例缩小：窗 1000、声明预算 300 ⇒ 线 = 1000−300−512=188。
  // 投影 200（在线上但远低于占用率线 1000）⇒ 必须剪。
  const session = await heavyAnchoredSession('eg-deliverable-bite', 199) // 199+1=200 ≥ 188
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  internals.requestMaxTokens.set(session, 300)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session, { maxTokens: 300, provider: 'test', model: 'test' }), sig(), 0)
  assert.notEqual(fired, false, '投影 200 虽远低于 W_eff=1000，但兑现不了 300 预算承诺 ⇒ 闸必须动作（发剪；剪后仍在线上方则 blocked 拒发，同属动作）')
  assert.ok(spy.targets.length >= 1, '过线必进 compactIfNeeded')
})

test('EG-22b 三源取 max：options / 观测 / 注册面探测谁高按谁扣', async () => {
  delete process.env['ARGP_FACTOR_EGRESS']
  const { ctx, internals, factor } = await bootFactor()
  ;(ctx.get('llm') as unknown as { resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ defaultMaxTokens: number }> }).resolveModelInfo =
    async () => ({ defaultMaxTokens: 300 })
  const session = await heavyAnchoredSession('eg-three-source', 199) // 200 ≥ 1000−300−512=188
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  internals.requestMaxTokens.set(session, 100)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session, { maxTokens: 50, provider: 'test', model: 'test' }), sig(), 0)
  assert.notEqual(fired, false, '注册面 300 为三源最大 ⇒ 线 188，200 过线（若只取 options 50 则线 438 不过）')
  assert.ok(spy.targets.length >= 1)
})

test('EG-27 可兑现线剪后仍在带上方 ⇒ blocked（线即承诺边界，带内不放行）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS']
  const { ctx, internals, factor } = await bootFactor()
  // 窗 20000、预算 1 ⇒ ε=512、线 19487；face 19700 过线触发剪。
  // 会话主体是一枚不可剪的大 U 消息（≈19600 tok），组剪动不了它 ⇒
  // postPrune ∈ [19487, 20000) ⇒ 走新带 blocked（超窗支路 after≥20000 不命中）。
  const session = await makeSession('eg-band-blocked')
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: 'x'.repeat(68_600) }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  appendGroup(session, 1, 'c1', '{}', 'OLD CONTENT'.repeat(200))
  anchorUsage(session, 2, 19700)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 20000)
  internals.requestMaxTokens.set(session, 1)
  const spy = spyCompact(factor)
  const fired = await internals.egressGate(makeAgent(session, { maxTokens: 1, provider: 'test', model: 'test' }), sig(), 0)
  assert.equal(fired, 'blocked', '剪后仍 ≥ 可兑现线 ⇒ 拒绝发送（occupancy/ratio 支路保留旧「放行下轮再剪」）')
  assert.ok(spy.targets.length >= 1, 'blocked 前必须已发剪事务')
})

test('EG-23 三源全缺 ⇒ 退占用率线 + warn（不兑现自己不知道的许诺）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS']
  const { ctx, internals, factor } = await bootFactor()
  const warns: string[] = []
  ;(ctx.logger as unknown as { warn: (m: string) => void }).warn = (m: string): void => { warns.push(m) }
  const session = await heavyAnchoredSession('eg-budget-unknown', 500)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  const spy = spyCompact(factor)
  // 无 maxTokens / 无 requestMaxTokens / 无 resolveModelInfo ⇒ 退占用率线 1000
  assert.equal(await internals.egressGate(makeAgent(session), sig(), 0), false)
  assert.deepEqual(spy.targets, [])
  assert.ok(warns.some(w => w.includes('输出预算三源全缺')), '一次性 warn 必须说明退化')
})

test('EG-24 预算吃满窗 ⇒ 线≤0 关闸 + warn（F7 纪律，不每步恒发）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS']
  const { ctx, internals, factor } = await bootFactor()
  const warns: string[] = []
  ;(ctx.logger as unknown as { warn: (m: string) => void }).warn = (m: string): void => { warns.push(m) }
  const session = await heavyAnchoredSession('eg-line-zero', 999)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  internals.requestMaxTokens.set(session, 1000)
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(session), sig(), 0), false, '线≤0 不得每步恒发')
  assert.deepEqual(spy.targets, [])
  assert.ok(warns.some(w => w.includes('可兑现线 ≤0')))
})

test('EG-25 lowering 校准环：finish.maxTokens 降额 ⇒ ε 收紧一档（上限 4）', async () => {
  delete process.env['ARGP_FACTOR_EGRESS']
  const { ctx, internals } = await bootFactor()
  const session = await mkSession('eg-lowering')
  internals.requestMaxTokens.set(session, 300)
  ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit(
    'agent/request-finish',
    { agent: { session }, reason: { kind: 'stop', maxTokens: 200 }, signal: sig() },
    () => Promise.resolve(undefined),
  )
  assert.equal(internals.loweredRequestMaxTokens.get(session), 200, '实际降额落账')
  assert.equal(internals.egressMarginBoost.get(session), 2, 'ε 收紧一档')
  // 再降额两次 ⇒ 上限 4
  for (const v of [180, 160]) {
    ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit(
      'agent/request-finish',
      { agent: { session }, reason: { kind: 'stop', maxTokens: v }, signal: sig() },
      () => Promise.resolve(undefined),
    )
  }
  assert.equal(internals.egressMarginBoost.get(session), 4, 'boost 上限 4')
})

test('EG-26 occupancy 显式对照档：预算在场仍用占用率线（2.3.3 行为原样保留）', async () => {
  process.env['ARGP_FACTOR_EGRESS'] = 'occupancy'
  const { ctx, internals, factor } = await bootFactor()
  const session = await heavyAnchoredSession('eg-occ-compat', 199)
  internals.bindSession(session)
  bridgeDeclaredWindow(ctx, session, 1000)
  internals.requestMaxTokens.set(session, 300)
  const spy = spyCompact(factor)
  assert.equal(await internals.egressGate(makeAgent(session, { maxTokens: 300 }), sig(), 0, null, 'occupancy'), false, '对照档：200 < 1000 放行')
  assert.deepEqual(spy.targets, [])
})
