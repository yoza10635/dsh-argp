/**
 * TRG-21 max-tokens 触发臂契约测试（session-02f9754a 实证：声明窗 > 真实容量
 * 且端点以 200 静默截断代 400 ⇒ 四层防线全哑，唯一显形信号 = 宿主横幅同判据
 * `turn/end ∧ reason.kind='max-tokens'`）。
 * 锁四件事：
 *  ①三形消歧真值表（MT-U1..U5）：钳制形不抢（>95%·W_eff 归 TRG-3）、
 *    自预算形永不触发（out≡声明预算，容差 1）、预算未知/无新鲜锚保守只观测、
 *    声明失真形（02f9754a 形：1M 虚构窗、占用远低线、out≢预算）判回收；
 *  ②plateau 纯判据（MT-U6/7）：±2% 带边界、prev 缺席/样本非正不坐实、常量锁；
 *  ③接线（MT-I1..I4）：失真形闩上 ⇒ 下一 pre-step 消费发 context-overflow 回收、
 *    compaction/summary 落 recoveryKind='max-tokens'（三向分账第三键）、消费即清；
 *    自预算/预算未知/无锚不闩；钳制形与 clampLatch 互斥共存（同锚点不双闩）；
 *  ④plateau 降档（MT-I5/6/7）：单枚不降、双枚 ±2% 坐实 ⇒ observedCap 经 §A 通道
 *    更小者胜、effectiveWindowFor 换锚（四线共源）；带外不降；样本面只收
 *    钳制∪失真（自预算样本被排除的样本面锁）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { ArgpEngine } from '../src/argp-engine.ts'
import {
  MAX_TOKENS_PLATEAU_TOLERANCE,
  maxTokensArmVerdict,
  maxTokensPlateauMatch,
} from '../src/max-tokens-arm.ts'
import type { SessionRuntimeState } from '../src/session-state.ts'
import type { FactorEngine } from '../src/factor/engine.ts'

// ---------------------------------------------------------------- ① 三形消歧真值表

test('MT-U1 失真形（02f9754a 形）：1M 虚构窗、face+out=262144 ≪ 95% 线、out≢预算 ⇒ distortion', () => {
  // 实锤数据形：声明 1M、gateway 真实 262144、请求预算 131072、
  // 截断时占用恰 262144、out 远小于预算 ⇒ 端点按不可见上限掐。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 240_000, outTokens: 22_144,
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'distortion')
  // 窗未知（windowEff=0）不判钳制形（0.95×0=0 不得白过）——失真形判定本就不依赖窗。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 240_000, outTokens: 22_144,
    windowEff: 0, budgetTokens: 131_072,
  }), 'distortion')
})

test('MT-U2 钳制形不抢：占用 > 95%·W_eff ⇒ clamp-owned（TRG-3 管辖，同锚同线已判）', () => {
  // 0.95×262144=249036.8：249037 过线。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 249_037, outTokens: 0,
    windowEff: 262_144, budgetTokens: 65_536,
  }), 'clamp-owned')
  // 恰不过线 ⇒ 进消歧后续支路（预算已知、out≢预算 ⇒ distortion）。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 249_036, outTokens: 0,
    windowEff: 262_144, budgetTokens: 65_536,
  }), 'distortion')
  // 钳制形优先于自预算判定：out≡预算 但占用已过线 ⇒ 仍 clamp-owned。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 196_608, outTokens: 65_536,
    windowEff: 262_144, budgetTokens: 65_536,
  }), 'clamp-owned')
})

test('MT-U3 自预算形永不触发：out ≡ 声明预算（容差 1，stop token 计数差），占用低线', () => {
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 10_000, outTokens: 131_072,
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'self-budget')
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 10_000, outTokens: 131_073, // budget+1：计入 stop token
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'self-budget')
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 10_000, outTokens: 131_071, // budget−1：容差带内
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'self-budget')
  // 容差带外一格（out = budget−2）⇒ 判失真形——单发回收成本低，宁可多回收不误伤。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: true, faceTokens: 10_000, outTokens: 131_070,
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'distortion')
})

test('MT-U4 预算未知/非正 ⇒ budget-unknown（自预算形无从排除，保守只观测）', () => {
  for (const b of [undefined, 0, -5]) {
    assert.equal(maxTokensArmVerdict({
      anchorFresh: true, faceTokens: 10_000, outTokens: 123,
      windowEff: 262_144, budgetTokens: b,
    }), 'budget-unknown', `budget=${String(b)}`)
  }
})

test('MT-U5 无新鲜锚 ⇒ no-anchor（拿旧锚/空账判形即定罪无据）', () => {
  assert.equal(maxTokensArmVerdict({
    anchorFresh: false, faceTokens: 240_000, outTokens: 22_144,
    windowEff: 1_000_000, budgetTokens: 131_072,
  }), 'no-anchor')
  // 新鲜锚优先于一切支路判定。
  assert.equal(maxTokensArmVerdict({
    anchorFresh: false, faceTokens: 0, outTokens: 0,
    windowEff: 0, budgetTokens: undefined,
  }), 'no-anchor')
})

// ------------------------------------------------------------ ② plateau 纯判据

test('MT-U6 plateau 容差 ±2%：带内坐实、带外不坐实、边界含等号', () => {
  assert.equal(MAX_TOKENS_PLATEAU_TOLERANCE, 0.02)
  // prev=262144 ⇒ 容差 5242.88：+5242 带内（含）、+5243 带外；−对称同判。
  assert.equal(maxTokensPlateauMatch(262_144, 267_386), true)
  assert.equal(maxTokensPlateauMatch(262_144, 267_387), false)
  assert.equal(maxTokensPlateauMatch(262_144, 256_902), true)
  assert.equal(maxTokensPlateauMatch(262_144, 256_901), false)
})

test('MT-U7 plateau 保守面：prev 缺席（首轮只记样本）、样本非正一律不坐实', () => {
  assert.equal(maxTokensPlateauMatch(undefined, 262_144), false)
  assert.equal(maxTokensPlateauMatch(0, 0), false)
  assert.equal(maxTokensPlateauMatch(262_144, 0), false)
  assert.equal(maxTokensPlateauMatch(-1, -1), false)
})

// ---------------------------------------------------------- ③④ 引擎接线

interface ArmInternals {
  factor: FactorEngine | null
  requestMaxTokens: WeakMap<Session, number>
  observedContextWindows: WeakMap<Session, number>
  declaredContextWindows: WeakMap<Session, number>
  stateOf(session: Session): SessionRuntimeState
  effectiveWindowFor(session: Session): number
}

const DECLARED_WINDOW = 1000

async function bootTakeover(): Promise<{ ctx: Context; internals: ArmInternals }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'arm persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0 })
  return { ctx, internals: ctx.compaction as unknown as ArmInternals }
}

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

/** 可剪面：两枚大 tool 组（同 clamp-gate/egress 夹具）。 */
function appendGroups(session: Session): void {
  session.append('user/message', { ...createUserMessage({ content: [{ type: 'text', text: '开始任务' }], source: { kind: 'user' } }), turn: 1 } as never, { surfaceOp: 'append' })
  for (const [turn, callId, path, text] of [
    [1, 'c1', 'a.ts', 'OLD CONTENT'],
    [2, 'c2', 'b.ts', 'NEW CONTENT'],
  ] as const) {
    const args = { file_path: `C:/Proj/${path}` }
    session.append('assistant/message', {
      stream: [], turn, step: 1,
      message: createAssistantMessage({
        source: { provider: 'test', model: 'test' },
        content: [{ type: 'tool-call', id: callId, name: 'read', arguments: args } as never],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn, callId, name: 'read', arguments: args } as never)
    session.append('tool/result', {
      turn, step: 1,
      message: {
        role: 'user',
        content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: text.repeat(200) }], isError: false }],
        source: { kind: 'tool', callId },
        id: 'm_' + callId,
      },
    } as never, { surfaceOp: 'append' })
  }
}

/** 桥接宿主事件：落日志再回放末尾事件（合成事件无 log offset，会被投影注册表拒收）。 */
function bridge(ctx: Context, session: Session): void {
  const evs = session.snapshotEvents()
  ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit('session/event', session, evs[evs.length - 1])
}

function bridgeDeclaredWindow(ctx: Context, session: Session): void {
  session.append('request/context', { contextWindow: DECLARED_WINDOW } as never)
  bridge(ctx, session)
}

/** usage 应答锚（无停止原因 ⇒ 钳制闸 no-bite，样本只走本臂）。 */
function bridgeUsage(ctx: Context, session: Session, face: number, out: number, turn: number): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: '应答正文' }],
    }),
    usage: { inputTokens: face, outputTokens: out, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never, { surfaceOp: 'append' })
  bridge(ctx, session)
}

/** 宿主横幅同判据事件：turn/end ∧ reason.kind。 */
function bridgeTurnEnd(ctx: Context, session: Session, turn: number, kind = 'max-tokens'): void {
  session.append('turn/end', { turn, reason: { kind } } as never)
  bridge(ctx, session)
}

function makeAgent(session: Session): { session: Session; steer: (msg: unknown) => unknown; options: Record<string, unknown> } {
  return { session, steer: () => undefined, options: {} }
}

function emitPreStep(ctx: Context, agent: unknown): Promise<unknown> {
  return agentEvents(ctx, agent as Agent).waterfall(
    'agent/pre-step',
    { agent, messages: [], turn: 9, step: 1, signal: new AbortController().signal } as never,
    (() => Promise.resolve(undefined)) as never,
  )
}

test('MT-I1 失真形闩上 ⇒ 下一 pre-step 消费发回收，summary 落 recoveryKind=max-tokens，消费即清', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i1')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 300, 40, 3) // 占用 340 ≤ 950 线、out≢预算 ⇒ distortion
  bridgeTurnEnd(ctx, session, 3)

  const st = internals.stateOf(session)
  assert.equal(st.maxTokensLatch, true, '失真形应闩')
  assert.equal(st.maxTokensHits, 1)
  assert.equal(st.clampLatch, false, '钳制闸同锚不闩（无 stop=length 证据）')

  await emitPreStep(ctx, makeAgent(session))
  assert.equal(st.maxTokensLatch, false, '消费即清')
  assert.equal(st.compactRecoveryKind, undefined, '瞬态身分 finally 清')

  const summaries = session.snapshotEvents().filter((e) => e.type === 'compaction/summary')
  assert.ok(summaries.length >= 1, '失真回收应发出压缩事务')
  assert.ok(
    summaries.some((e) => (e.data as { recoveryKind?: string }).recoveryKind === 'max-tokens'),
    'compaction/summary 应带 recoveryKind=max-tokens（三向分账第三键）',
  )
})

test('MT-I2 自预算形永不触发：out ≡ 预算 ⇒ 不闩不发事务', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i2')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 600)
  bridgeUsage(ctx, session, 300, 600, 3) // 占用 900 ≤ 950、out ≡ 预算 ⇒ self-budget
  bridgeTurnEnd(ctx, session, 3)
  const st = internals.stateOf(session)
  assert.equal(st.maxTokensLatch, false)
  assert.equal(st.maxTokensHits, 0)
  await emitPreStep(ctx, makeAgent(session))
  const summaries = session.snapshotEvents().filter((e) => e.type === 'compaction/summary')
  assert.ok(!summaries.some((e) => (e.data as { recoveryKind?: string }).recoveryKind === 'max-tokens'))
})

test('MT-I3 钳制形不抢：同锚点 clampLatch 与 maxTokensLatch 互斥（钳形只走 TRG-3）', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i3')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  // stop='length' 权威位 + 占用过线：钳制闸 bite 闩 clampLatch；本臂判 clamp-owned 不抢。
  session.append('assistant/message', {
    stream: [], turn: 3, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test', replayState: { response: { stopReason: 'length' } } } as never,
      content: [{ type: 'text', text: '被钳断的应答' }],
    }),
    usage: { inputTokens: 960, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never, { surfaceOp: 'append' })
  bridge(ctx, session)
  bridgeTurnEnd(ctx, session, 3)
  const st = internals.stateOf(session)
  assert.equal(st.clampLatch, true, '钳制形归 TRG-3')
  assert.equal(st.maxTokensLatch, false, '本臂不得抢闩')
  assert.equal(st.maxTokensHits, 0)
})

test('MT-I4 预算未知/无锚保守面：都不闩不清账', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i4')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  // 预算未知（不设 requestMaxTokens）：占用低线、out 小——budget-unknown 只观测。
  bridgeUsage(ctx, session, 300, 40, 3)
  bridgeTurnEnd(ctx, session, 3)
  const st = internals.stateOf(session)
  assert.equal(st.maxTokensLatch, false, '预算未知不得闩')
  assert.equal(st.maxTokensHits, 0)
})

test('MT-I4b 无 usage 锚直接 turn/end：anchorFresh 假（lastRealAnchorSeq=-1 不得被 seq>-1 蒙混）', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i4b')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeTurnEnd(ctx, session, 2) // 没有任何 usage 锚的 turn/end
  const st = internals.stateOf(session)
  assert.equal(st.maxTokensLatch, false, '空账定罪不得闩')
  assert.equal(st.maxTokensHits, 0)
})

test('MT-I5 plateau 单枚不降：首个失真样本只记账，observedCap 不落', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i5')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 300, 40, 3)
  bridgeTurnEnd(ctx, session, 3)
  assert.equal(internals.observedContextWindows.get(session), undefined, '单枚不得降档')
  assert.equal(internals.effectiveWindowFor(session), DECLARED_WINDOW)
})

test('MT-I6 plateau 双枚坐实：±2% 带内 ⇒ observedCap 更小者胜、有效窗换锚（四线共源）', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i6')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 300, 40, 3) // 样本 340
  bridgeTurnEnd(ctx, session, 3)
  bridgeUsage(ctx, session, 305, 40, 4) // 样本 345：|345−340|=5 ≤ 6.8 ⇒ 坐实
  bridgeTurnEnd(ctx, session, 4)
  assert.equal(internals.observedContextWindows.get(session), 345, 'observedCap 降档=坐实样本')
  assert.equal(internals.effectiveWindowFor(session), 345, '四线共源换锚（effectiveWindowFor）')
})

test('MT-I7 plateau 带外不降：样本差 >2% 只更新样本', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i7')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 300, 40, 3) // 样本 340
  bridgeTurnEnd(ctx, session, 3)
  bridgeUsage(ctx, session, 330, 45, 4) // 样本 375：|375−340|=35 > 6.8 ⇒ 带外
  bridgeTurnEnd(ctx, session, 4)
  assert.equal(internals.observedContextWindows.get(session), undefined, '带外不得降档')
  assert.equal(internals.effectiveWindowFor(session), DECLARED_WINDOW)
})

test('MT-I8 plateau 样本面锁：自预算形样本不采（输出预算墙不是上下文墙）', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i8')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 40)
  bridgeUsage(ctx, session, 300, 40, 3) // self-budget（占用 340、out ≡ 预算 40）：样本 340 不采
  bridgeTurnEnd(ctx, session, 3)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 305, 40, 4) // distortion：样本 345——与 340 在 ±2% 带内，
  // 若自预算样本被误采即坐实成假墙降档；样本面正确时 345 是首样本 ⇒ 单枚不降。
  bridgeTurnEnd(ctx, session, 4)
  assert.equal(internals.observedContextWindows.get(session), undefined,
    '自预算样本不得进 plateau 样本面（否则 340+345 两枚即坐实假墙）')
})

test('MT-I10 plateau 降档更小者胜：已学 observedCap=300 < 坐实样本 ⇒ 不被大值覆盖', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i10')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  internals.observedContextWindows.set(session, 300) // §A 已学的更紧真窗
  bridgeUsage(ctx, session, 300, 40, 3) // 占用 340 > 95%·300 ⇒ clamp-owned（样本面内）
  bridgeTurnEnd(ctx, session, 3)
  bridgeUsage(ctx, session, 305, 40, 4) // 345 坐实，但 345 > 300 ⇒ 更小者胜不覆盖
  bridgeTurnEnd(ctx, session, 4)
  assert.equal(internals.observedContextWindows.get(session), 300, '大值不得覆盖已学小 cap')
  assert.equal(internals.effectiveWindowFor(session), 300)
})

test('MT-I9 非 max-tokens 的 turn/end 一律无视（stop/error 轮末与横幅判据严格区分）', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('arm-i9')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeUsage(ctx, session, 300, 40, 3)
  bridgeTurnEnd(ctx, session, 3, 'stop')
  const st = internals.stateOf(session)
  assert.equal(st.maxTokensLatch, false)
  assert.equal(st.maxTokensHits, 0)
  assert.equal(internals.observedContextWindows.get(session), undefined)
})
