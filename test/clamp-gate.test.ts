/**
 * 2.3.3 钳制咬合双闸门契约测试（MC-Clone v4.1 马拉松实证：宿主以钳代拒，
 * 钳后请求 prompt+budget ≡ W 恰好合法 ⇒ 400 永不到场，贴窗 length 无兜底）。
 * 锁四件事：
 *  ①真值表（CG-U1..U8 含 U2b/U2c/U4b）：合取 `stop='length' ∧ (face+out)>95%·W_eff`
 *    （占用率口径：钳制 ⇒ face+out≡W，纯 face 漏 (W−budget,95%W] 带）、
 *    未知窗拒入、护栏不等式 `5%·W_eff ≥ budget`（含预算未知）降级为观测；
 *  ②停止原因提取位（CG-E1/2）：replayState.response.stopReason 权威位优先、
 *    顶层回兜、异形成分 undefined；
 *  ③接管世界接线（CG-I1/2/3）：bite ⇒ 闩上 + 下一 pre-step 消费发 clamp 回收，
 *    compaction/summary 落 recoveryKind='clamp'（与 endpoint-400 分账的字段通道）；
 *    消费即清、护栏降级不闩；
 *  ④世界门控退役（CG-I4，C1 退役批）：残留 ARGP_FACTOR_DISPATCH=0/1 直接无视 ⇒
 *    照常评估照常闩（原 off/shadow 零评估零闩的字节级复现契约随旧世界退场）。
 *
 * 已知盲区（不锁、如实披露）：僵尸小步 stop='toolUse' 形态清白，本闸门失明
 * （clamp-gate.ts 头注）；零伤害识别只有发送前预算算术（τ 线，未实现）。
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
import { CLAMP_ARMS_RATIO, clampGateVerdict, clampStopReasonOf } from '../src/clamp-gate.ts'
import type { SessionRuntimeState } from '../src/session-state.ts'
import type { FactorEngine } from '../src/factor/engine.ts'

// ---------------------------------------------------------------- ① 真值表
// 线判据 = 占用率 (face+out) > 95%·W_eff（占用率口径裁定 2026-12-06：钳制 ⇒
// face+out ≡ W，纯 face 口径会漏 face ∈ (W−budget, 95%W] 的钳制带）。

test('CG-U1 bite：262144 窗、face+out 249037（>95%）、budget 65536 ⇒ bite', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
})

test('CG-U2 武装线边界：占用 249036 不过线、249037 过线（0.95×262144=249036.8），out 参与过线', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_036, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite')
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
  // 差 1 token 由 out 补齐即过线——占用率口径的核心贡献位。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_036, outTokens: 1, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
  // 整窗比例常量本身即线值（改常量必须同步本测试——5% 余量语义依赖它）。
  assert.equal(CLAMP_ARMS_RATIO, 0.95)
})

test('CG-U2b 钳制漏检带闭合：face 94.07% + out=W−face（6.93%）占用 ≡ W ⇒ bite；face-only 会漏', () => {
  // 钳制指纹 face+out ≡ W 但 face ≤ 95% 线（out ≥ 5%W 的长答被钳）——旧口径盲区。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 246_416, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite')
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 246_416, outTokens: 15_728, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
})

test('CG-U2c 贴墙自打预算同回收（语义修正非误伤）：占用 95.15% ⇒ bite', () => {
  // face=90.08% + out=13500（未钳、模型自打满预算）：物理占用已过线，
  // 下一条 prompt 地板 = face+out，本步不回收下一步必撞墙 ⇒ 处置正确。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 235_930, outTokens: 13_500, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
  // 低占用退化循环仍在排除面内：占用不过线。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 78_643, outTokens: 13_500, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite')
})

test('CG-U3 非 length 一律 no-bite（僵尸 toolUse 盲区即此，头注披露）', () => {
  for (const r of ['toolUse', 'stop', undefined, '']) {
    assert.equal(clampGateVerdict({ stopReason: r, faceTokens: 262_143, outTokens: 9_999, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite', `stopReason=${String(r)}`)
  }
})

test('CG-U4 窗未知（windowEff=0）拒入：0.95×0=0 不得让占用>0 白过', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 999_999, outTokens: 1_000, windowEff: 0, budgetTokens: 65_536 }), 'no-bite')
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 999_999, outTokens: undefined, windowEff: -1, budgetTokens: 65_536 }), 'no-bite')
})

test('CG-U4b out 未知/非正按 0 计入（不放大占用、不 NaN）', () => {
  for (const o of [undefined, 0, -7, NaN]) {
    assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: o, windowEff: 262_144, budgetTokens: 65_536 }), 'bite', `out=${String(o)}`)
    assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_036, outTokens: o, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite', `out=${String(o)}`)
  }
})

test('CG-U5 护栏边界：budget 13107（=5%W）降级、13108 起 bite', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: 0, windowEff: 262_144, budgetTokens: 13_107 }), 'guard-advisory')
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: 0, windowEff: 262_144, budgetTokens: 13_108 }), 'bite')
})

test('CG-U6 预算未知/非正 ⇒ guard-advisory（低预算保留契约断裂，只观测）', () => {
  for (const b of [undefined, 0, -5]) {
    assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 249_037, outTokens: 400, windowEff: 262_144, budgetTokens: b }), 'guard-advisory', `budget=${String(b)}`)
  }
})

test('CG-U7 1M 窗 + 32K 输出预算 ⇒ guard-advisory（5%·1M=50000 ≥ 32768）', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 950_001, outTokens: 0, windowEff: 1_000_000, budgetTokens: 32_768 }), 'guard-advisory')
  // 同窗下 64K 预算则护栏成立（50000 < 65536）。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 950_001, outTokens: 0, windowEff: 1_000_000, budgetTokens: 65_536 }), 'bite')
})

test('CG-U8 占用恰等于 W（钳满）仍判 bite；双零不过线', () => {
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 262_144, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'bite')
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 0, outTokens: 0, windowEff: 262_144, budgetTokens: 65_536 }), 'no-bite')
  // face 不足但 out 把占用推过线（face 60% + out 36%）：过线即判，护栏成立 ⇒ bite。
  assert.equal(clampGateVerdict({ stopReason: 'length', faceTokens: 157_286, outTokens: 94_372, windowEff: 262_144, budgetTokens: 100_000 }), 'bite')
})

test('CG-U9 2.8.0 lowered 护栏改判：宿主降额仍截断 = 钳制受害者实锤，跳过 5%·W 护栏', () => {
  const base = { stopReason: 'length', faceTokens: 249_037, outTokens: 0, windowEff: 262_144, budgetTokens: 13_107 }
  assert.equal(clampGateVerdict(base), 'guard-advisory', '无降额时护栏仍生效（低预算保留契约不破）')
  assert.equal(clampGateVerdict({ ...base, loweredBudgetTokens: 13_107 }), 'guard-advisory', '未低于声明值不算降额')
  assert.equal(clampGateVerdict({ ...base, loweredBudgetTokens: 1024 }), 'bite', '宿主降额至 1024 仍 length ⇒ 跳过护栏直接 bite')
  assert.equal(clampGateVerdict({ ...base, loweredBudgetTokens: undefined }), 'guard-advisory', '降额未知不改判')
})

// ------------------------------------------------------------ ② 停止原因提取

test('CG-E1 replayState.response.stopReason 为权威位，优先于顶层', () => {
  const msg = {
    stopReason: 'stop',
    source: { replayState: { response: { stopReason: 'length' } } },
  }
  assert.equal(clampStopReasonOf(msg), 'length')
})

test('CG-E2 顶层回兜；缺失/异形/非字符串一律 undefined', () => {
  assert.equal(clampStopReasonOf({ stopReason: 'length' }), 'length')
  assert.equal(clampStopReasonOf({ source: {} }), undefined)
  assert.equal(clampStopReasonOf({ source: { replayState: { response: { stopReason: 42 } } } }), undefined)
  assert.equal(clampStopReasonOf(undefined), undefined)
  assert.equal(clampStopReasonOf(null), undefined)
})

// ---------------------------------------------------------- ③④ 引擎接线

interface ClampInternals {
  factor: FactorEngine | null
  requestMaxTokens: WeakMap<Session, number>
  stateOf(session: Session): SessionRuntimeState
}

const DECLARED_WINDOW = 1000
const BITE_FACE = 960 // 96% > 95% 线

async function bootTakeover(): Promise<{ ctx: Context; internals: ClampInternals }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'clamp persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, recencyGuard: 0 })
  return { ctx, internals: ctx.compaction as unknown as ClampInternals }
}

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

/** 可剪面：两枚大 tool 组（同 factor-egress-gate 夹具）。 */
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

/** 贴墙 length 应答：usage face=960，停止原因在 replayState 权威位。 */
function bridgeWallLengthReply(ctx: Context, session: Session, turn = 3): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test', replayState: { response: { stopReason: 'length' } } } as never,
      content: [{ type: 'text', text: '被腰斩的半句话' }],
    }),
    usage: { inputTokens: BITE_FACE, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never, { surfaceOp: 'append' })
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

const DISPATCH_ENV = 'ARGP_FACTOR_DISPATCH'

test('CG-I1 bite 闩上 ⇒ 下一 pre-step 消费发 clamp 回收，summary 落 recoveryKind=clamp，消费即清', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('clamp-i1')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeWallLengthReply(ctx, session)

  const st = internals.stateOf(session)
  assert.equal(st.clampLatch, true, 'bite 后应闩')
  assert.equal(st.clampBites, 1)
  assert.equal(st.clampGuardWarned, false)

  await emitPreStep(ctx, makeAgent(session))
  assert.equal(st.clampLatch, false, '消费即清')

  const summaries = session.snapshotEvents().filter((e) => e.type === 'compaction/summary')
  assert.ok(summaries.length >= 1, 'clamp 回收应发出压缩事务')
  assert.ok(
    summaries.some((e) => (e.data as { recoveryKind?: string }).recoveryKind === 'clamp'),
    'compaction/summary 应带 recoveryKind=clamp（与 endpoint-400 分账字段通道）',
  )
})

test('CG-I2 连续两次 bite：闩不重复计数膨胀（每次消费前 +1），消费后需再截再闩', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('clamp-i2')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 65_536)
  bridgeWallLengthReply(ctx, session, 3)
  bridgeWallLengthReply(ctx, session, 4)
  const st = internals.stateOf(session)
  assert.equal(st.clampBites, 2)
  assert.equal(st.clampLatch, true)
  await emitPreStep(ctx, makeAgent(session))
  assert.equal(st.clampLatch, false, '一次消费清空闩（非计数队列）')
})

test('CG-I3 护栏降级：预算 40（5%·W=50 ≥ 40）⇒ 不闩不消费，仅警告一次', async () => {
  const { ctx, internals } = await bootTakeover()
  const session = await makeSession('clamp-i3')
  appendGroups(session)
  bridgeDeclaredWindow(ctx, session)
  internals.requestMaxTokens.set(session, 40)
  bridgeWallLengthReply(ctx, session)
  const st = internals.stateOf(session)
  assert.equal(st.clampLatch, false, '护栏断裂不得闩')
  assert.equal(st.clampBites, 0)
  assert.equal(st.clampGuardWarned, true, 'advisory 警告置位')
  await emitPreStep(ctx, makeAgent(session))
  const summaries = session.snapshotEvents().filter((e) => e.type === 'compaction/summary')
  assert.ok(!summaries.some((e) => (e.data as { recoveryKind?: string }).recoveryKind === 'clamp'), '降级态不得发 clamp 回收')
})

test('CG-I4 残留 ARGP_FACTOR_DISPATCH=0 直接无视：世界门控已删，同事件照常评估照常闩（C1 退役批）', async () => {
  // 裁定形制 B：残留旗标不设警告不报错、行为与不设一致——原「off 形态零评估零闩」
  // 的字节级复现契约随旧世界退场，本锁钉死「无视 ⇒ 照常」方向（门控若被悄悄加回即红）。
  process.env[DISPATCH_ENV] = '0'
  try {
    const { ctx, internals } = await bootTakeover()
    const session = await makeSession('clamp-i4')
    appendGroups(session)
    bridgeDeclaredWindow(ctx, session)
    internals.requestMaxTokens.set(session, 65_536)
    bridgeWallLengthReply(ctx, session)
    const st = internals.stateOf(session)
    assert.equal(st.clampLatch, true, '残留旗标被无视：bite 照常评估置闩')
    assert.equal(st.clampBites, 1)
    assert.equal(st.clampGuardWarned, false, '正常 bite 不走护栏降级支路')
  } finally {
    delete process.env[DISPATCH_ENV]
  }
})
