/**
 * S1 request-error 驱动锁批（R 批三，2026-12-09；TRG-4/TRG-7/TRG-10 三暴露面）。
 *
 * 病灶（R 批二勘定谳）：`agent/request-error` 钩子是四条触发通道中**唯一零驱动段**——
 * request-error / CONTEXT_WINDOW_EXCEEDED 全 test/ 零命中（TRG-4「logic-locks 外围」
 * 系锁指空），B2 拆分前裸奔敞口最大。本批按宿主发射形（dsh-agent-loop
 * `dispatch.waterfall('agent/request-error', {turn,step,provider,failure,retryPolicy,
 * signal}, last)`，agent 由 `agentEvents` 融合注入）真驱 waterfall。
 *
 * 锁台账（RE；对齐 mutate.mjs EV-RE1..4）：
 *  RE1 TRG-10 恢复臂主路：稳定码 ⇒ 强剪（跳 pressure）⇒ surface 换代 ⇒ retry，
 *      summary.recoveryKind='endpoint-400' 分账入账，quota 记一笔。
 *  RE2 TRG-4 二次校验：事务换代但剪后投影仍 ≥ 有效窗 ⇒ **不 retry**（重发同一超窗
 *      请求只会再吃一发 400），保留原错误，且**不烧 quota**（guard 先于配额递增）。
 *  RE3 TRG-7 observedCap 学习面：数字 400 学真实上限、min(声明,真实) 重锚 W_eff、
 *      更小者胜（双向：大 cap 不覆盖、小 cap 覆盖）。
 *  RE4 TRG-10 配额纪律：缺省 maxOverflowRetries=1 ⇒ 恰一次 retry，二驱 next()。
 *  RE5 思考义务 400 臂独立账：翻桩 + retry + marker（通道在位时）；**不占溢出配额**；
 *      hideStubMode 单调 ⇒ 同签名恰一次自愈（二驱 next()）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { CONTEXT_WINDOW_EXCEEDED_CODE, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import * as dshStoreNs from '@deepseek-ai/dsh-session-store'
import { ArgpEngine } from '../src/argp-engine.ts'
import { THINKING_HIDE_EVENT } from '../src/thinking-hide.ts'
import { sessionEvents } from '../src/log-access.ts'

/** oldest 线（0.2.0-rc.1）无 ignorable 写通道：RE5 的 marker 断言按通道在位性条件化
 *  （retry/翻桩/配额断言与通道无关——emitThinkingHide 拒写也照返 retry）。 */
const HAS_HIDE_CHANNEL = typeof (dshStoreNs as unknown as { appendPluginRecord?: unknown }).appendPluginRecord === 'function'

interface REInternals {
  declaredContextWindows: WeakMap<Session, number>
  observedContextWindows: WeakMap<Session, number>
  overflowRetries: WeakMap<object, number>
  effectiveWindowFor(session: Session): number
  bindSession(session: Session): void
  stateOf(session: Session): { hideStubMode: boolean; hidePending: boolean }
}

async function makeRig(id: string, declared: number): Promise<{
  ctx: Context; engine: ArgpEngine; session: Session; agent: unknown; internals: REInternals
}> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'request-error test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 4000, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  const internals = engine as unknown as REInternals
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  internals.declaredContextWindows.set(session, declared)
  internals.bindSession(session)
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '开始任务' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const agent = { session, options: {} }
  return { ctx, engine, session, agent, internals }
}

function appendGroup(session: Session, turn: number, step: number, callId: string, resultPad: string, reasoning = false): void {
  session.append('step/start', { turn, step } as never)
  session.append('assistant/message', {
    stream: [], turn, step,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [
        ...(reasoning ? [{ type: 'reasoning', text: '推理·' + callId + '·' + 'x'.repeat(80) } as never] : []),
        { type: 'text', text: 'doing ' + callId } as never,
        { type: 'tool-call', id: callId, name: 'read', arguments: '{"file_path":"C:/Proj/' + callId + '.ts"}' } as never,
      ],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step, callId, name: 'read', arguments: '{"file_path":"C:/Proj/' + callId + '.ts"}' } as never)
  session.append('tool/result', {
    turn, step,
    message: {
      role: 'tool', toolCallId: callId, isError: false,
      content: [{ type: 'text', text: resultPad }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
  session.append('step/end', { turn, step } as never)
}

/** 宿主同形驱动：agentEvents 融合 agent ⇒ ctx.waterfall，terminal=()=>undefined（next 面）。
 *  双代事件名各驱一次（0.3.x=request-error / 0.4.x=request-finish）：宿主只认自己那代，
 *  另一代零监听器 ⇒ 走 terminal 返回 undefined，两代互不干扰；取先命中的非 undefined
 *  动作作断言面。 */
async function fireRequestError(
  ctx: Context, agent: unknown,
  failure: { code?: string; message: string },
): Promise<unknown> {
  const bus = agentEvents(ctx as never, agent as never) as unknown as {
    waterfall: (name: string, payload: unknown, terminal: () => Promise<unknown>) => Promise<unknown>
  }
  const signal = new AbortController().signal
  const legacy = await bus.waterfall(
    'agent/request-error',
    { turn: 9, step: 1, provider: 'test', failure, retryPolicy: undefined, signal },
    () => Promise.resolve(undefined),
  )
  const modern = await bus.waterfall(
    'agent/request-finish',
    {
      turn: 9, step: 1, attemptId: 'attempt-1', config: { provider: 'test', model: 'test' },
      reason: { kind: 'error', failure }, startTime: 0, endTime: 1, retryPolicy: undefined, signal,
    },
    () => Promise.resolve(undefined),
  )
  return legacy ?? modern
}

const OVERFLOW_MSG = 'pi-ai detected context overflow: this request would exceed the model context window.'
const THINKING_400_MSG = 'Error 400: The `reasoning_content` in the thinking mode must be passed back to the API.'

/** 恢复事务按 compaction/summary 事件的 recoveryKind 字段分账（CG-I1 既有口径）。
 *  注：GraphPruneRecord.compactRecoveryKind 系台账接口死字段（prune-tx pushBounded
 *  写入点从未填、全 src/test 零读家）——分账真相只在 summary 事件。 */
function summaryRecoveryKinds(session: Session): Array<string | undefined> {
  return (sessionEvents(session) as unknown as Array<{ type: string; data?: { recoveryKind?: string } }>)
    .filter(e => e.type === 'compaction/summary').map(e => e.data?.recoveryKind)
}
function recoveryTxCount(session: Session): number {
  return summaryRecoveryKinds(session).length
}

test('RE1 TRG-10 恢复臂主路：稳定码强剪换代 ⇒ retry + endpoint-400 分账 + 配额记账', async () => {
  const { ctx, session, agent, internals } = await makeRig('re1', 2000)
  appendGroup(session, 1, 1, 'c1', 'OLD CONTENT'.repeat(60))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  appendGroup(session, 2, 1, 'c2', 'NEW CONTENT'.repeat(60))
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } } as never)
  const genBefore = session.surface.replaceGeneration
  const action = await fireRequestError(ctx, agent, { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: OVERFLOW_MSG })
  assert.deepEqual(action, { kind: 'retry' }, '换代且剪后在窗 ⇒ retry 重发')
  assert.ok(session.surface.replaceGeneration > genBefore, 'surface 必须换代（强剪落地）')
  assert.ok(summaryRecoveryKinds(session).includes('endpoint-400'), '恢复事务必须按 endpoint-400 分账（出身分账 2.3.3，summary 事件路）')
  assert.equal(internals.overflowRetries.get(agent as object), 1, '溢出臂配额记一笔')
})

test('RE2 TRG-4 二次校验：换代但剪后仍 ≥ 有效窗 ⇒ 不 retry 且不烧配额', async () => {
  const { ctx, session, agent, internals } = await makeRig('re2', 300)
  // turn1 关闭可剪（换代来源）；turn2 开轮红线不可剪 ⇒ 剪后投影恒 ≥ 300。
  appendGroup(session, 1, 1, 'c1', 'OLD CONTENT'.repeat(60))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  for (let i = 0; i < 4; i++) appendGroup(session, 2, i + 1, 'o' + i, 'OPEN PAD'.repeat(400))
  const genBefore = session.surface.replaceGeneration
  const action = await fireRequestError(ctx, agent, { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: OVERFLOW_MSG })
  assert.equal(action, undefined, '剪后仍 ≥ 窗 ⇒ next()（保留原错误，重发必再 400）')
  assert.ok(session.surface.replaceGeneration > genBefore, '夹具前提：turn1 已剪、surface 换代')
  assert.equal(internals.overflowRetries.get(agent as object), undefined, 'guard 拒发不烧配额（guard 先于递增）')
  assert.ok(summaryRecoveryKinds(session).includes('endpoint-400'), '恢复事务照常分账（拒发 retry ≠ 事务未跑）')
})

test('RE3 TRG-7 observedCap：数字 400 学真实上限、min 重锚、更小者胜双向', async () => {
  const { ctx, session, agent, internals } = await makeRig('re3', 131072)
  appendGroup(session, 1, 1, 'c1', 'OLD CONTENT'.repeat(60))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  await fireRequestError(ctx, agent, {
    code: CONTEXT_WINDOW_EXCEEDED_CODE,
    message: "This model's maximum context length is 8192 tokens. Please reduce the length of the messages.",
  })
  assert.equal(internals.observedContextWindows.get(session), 8192, '数字报文 ⇒ observedCap=8192')
  assert.equal(internals.effectiveWindowFor(session), 8192, 'W_eff=min(声明 131072, 真实 8192)')
  await fireRequestError(ctx, agent, {
    code: CONTEXT_WINDOW_EXCEEDED_CODE,
    message: 'maximum context length is 99999 tokens exceeded',
  })
  assert.equal(internals.observedContextWindows.get(session), 8192, '更大 cap 不回退（更小者胜）')
  await fireRequestError(ctx, agent, {
    code: CONTEXT_WINDOW_EXCEEDED_CODE,
    message: 'maximum context length is 4096 tokens exceeded',
  })
  assert.equal(internals.observedContextWindows.get(session), 4096, '更小 cap 覆盖（取更小者为准）')
  assert.equal(internals.effectiveWindowFor(session), 4096, 'W_eff 随学习面重锚')
})

test('RE4 TRG-10 配额纪律：缺省 1 ⇒ 恰一次 retry，二驱 next() 且不再起事务', async () => {
  const { ctx, session, agent, internals } = await makeRig('re4', 2000)
  appendGroup(session, 1, 1, 'c1', 'OLD CONTENT'.repeat(60))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  appendGroup(session, 2, 1, 'c2', 'NEW CONTENT'.repeat(60))
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } } as never)
  const first = await fireRequestError(ctx, agent, { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: OVERFLOW_MSG })
  assert.deepEqual(first, { kind: 'retry' })
  const txAfterFirst = recoveryTxCount(session)
  // 二驱前垫两组大面关闭轮：首剪耗尽旧可剪轮后，anchored 度量面若不垫到二事务
  // 实剪带（扫参实锤：面 ≈1.2k ⇒ factor 选择零枚空转，≈2.1k ⇒ 真起事务，
  // .tmp/probe-re4b），摘配额闸（:584）的变异与在位行为同为 next()，锁面不可判别。
  // 垫到位后：配额在位 ⇒ :584 拒发（零事务）；闸被摘 ⇒ 真起第二笔事务并 retry ⇒ RE4 红。
  appendGroup(session, 3, 1, 'c3', 'PAD3K '.repeat(540))
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } } as never)
  appendGroup(session, 4, 1, 'c4', 'PAD3K '.repeat(540))
  session.append('turn/end', { turn: 4, reason: { kind: 'completed' } } as never)
  const second = await fireRequestError(ctx, agent, { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: OVERFLOW_MSG })
  assert.equal(second, undefined, 'retries(1) ≥ max(1) ⇒ next()（配额纪律，对齐 compaction-basic）')
  assert.equal(recoveryTxCount(session), txAfterFirst, '二驱不得再起恢复事务')
  assert.equal(internals.overflowRetries.get(agent as object), 1, '配额停在 1')
})

test('RE5 思考义务 400 臂：翻桩+retry+marker（通道在位）、不占溢出配额、同签名恰一次', async () => {
  const { ctx, session, agent, internals } = await makeRig('re5', 2000)
  // 跨轮关闭轮带 reasoning 一组：stubMode 翻档后 planThinkingHide 出非空 targets ⇒ marker 可落。
  appendGroup(session, 1, 1, 'r1', 'result 内容', true)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never)
  appendGroup(session, 2, 1, 'r2', 'result 内容', true)
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } } as never)
  const first = await fireRequestError(ctx, agent, { message: THINKING_400_MSG })
  assert.deepEqual(first, { kind: 'retry' }, '400 执法报文 ⇒ 翻桩重发')
  assert.equal(internals.stateOf(session).hideStubMode, true, '会话翻桩模式（单调不回翻）')
  const markers = (sessionEvents(session) as unknown as Array<{ type: string; ignorable?: boolean }>)
    .filter(e => e.type === THINKING_HIDE_EVENT)
  if (HAS_HIDE_CHANNEL) {
    assert.equal(markers.length, 1, '自愈臂直发 marker（force 直发不等闩）')
    assert.equal(markers[0]!.ignorable, true, 'marker 必须 ignorable（EV-TH5 同纪律）')
  }
  assert.equal(internals.overflowRetries.get(agent as object), undefined, '思考臂不占溢出配额（TRG-10 独立账）')
  const second = await fireRequestError(ctx, agent, { message: THINKING_400_MSG })
  assert.equal(second, undefined, '桩世界同签名不再自愈（hideStubMode 单调 ⇒ 恰一次）')
  const markers2 = (sessionEvents(session) as unknown as Array<{ type: string }>)
    .filter(e => e.type === THINKING_HIDE_EVENT).length
  assert.equal(markers2, HAS_HIDE_CHANNEL ? 1 : 0, '二驱不得再落 marker')
})
