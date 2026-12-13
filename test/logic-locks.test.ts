/**
 * 2.0 factor-only 逻辑回归锁（2026-11-13 整体审查的 P0/P1 修复）：
 *   L1 召回计数 per-turn 归零（否则 20 次后整会话永久闸）；
 *   L2 被剪账本按会话分桶（否则跨会话 seq 串台）；
 *   L3 焦点重绑不重放账目（rebuiltCompactionIds 不得清）；
 *   L4 事务后锚点不被日志里的旧 usage 复活（焦点切回不得重剪）；
 *   L5 measureTokens 计入锚点事件本身（assistant 消息属于下一请求）；
 *   L6 skipPresets 在 pre-step 三通道之前生效（minimal 下不得改写 surface）；
 *   L7 冷恢复声明窗→会话桶播种（16,384 默认种子不得伪装已解析值）；
 *   L12 preset 冲突自检 v2（preset-guard）：带外来压缩事务（compactionId 无
 *       `argp-` 前缀）的会话 pre-step 破坏性通道全体让位；uncovered id 只 advisory
 *       不让位（自定义 preset 可无原生压缩组件），covered-clean 与 guard-off 对照组照常。
 *
 * 变异台账（摘修复必须变红，已逐条 cp 快照验证）：
 *   LL1 删 turn/start 归零分支 ⇒ L1 红；
 *   LL2 账本改回进程单例 `ledger` ⇒ L2 红；
 *   LL3 bindSession 恢复 clear() ⇒ L3 红；
 *   LL4 删 restoreUsageAnchor 的"桶已有锚点即早退" ⇒ L4 红；
 *   LL5 budget 的增量比较改回 `>` ⇒ L5 红；
 *   LL6 删 pre-step 的 skipIfPreset 早退 ⇒ L6 红；
 *   LL7 摘 seedBucketFromDeclared 两处调用 ⇒ L7 红（散文扫描 cap 退回 16K 种子，
 *       补召轮素材页永不进检索带——2026-11-26 定点回放实锤）；
 *   LL12 摘 yieldedByPreset 的 foreignCompactionSeen 闩 ⇒ L12 红（foreign 组恢复发射）；
 *       摘 bindSession 的 scanForeignCompaction 调用 ⇒ L12 红（冷启动闩失效）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { asSeq, asSeqs, scanShadowedSeqs, sessionEvents } from '../src/log-access.ts'
import { createSessionRuntimeState, notePrunedNode } from '../src/session-state.ts'
import { shadowedSeqsOf } from '../src/recall.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { DEFAULT_WINDOW_RATIO, DEFAULT_WINDOW_TOKENS } from '../src/constants.ts'
import type { FactorEngine } from '../src/factor/engine.ts'
import { hasAttachmentBlocks } from '../src/factor/factor-atoms.ts'
import type { SessionRuntimeState } from '../src/session-state.ts'
import { execTool, toolText } from './tool-execute-shape.ts'

interface Internals {
  factor: FactorEngine
  bindSession(session: Session): void
  stateOf(session: Session): SessionRuntimeState
  measureTokens(session: Session, extra?: number): { contextTokens: number; source: string }
  activePresetOf(session: Session): string | null | undefined
  skipIfPreset(session: Session): boolean
}

async function boot(extra: Record<string, unknown> = {}): Promise<{ ctx: Context; internals: Internals }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'logic locks persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50, ...extra } as never)
  return { ctx, internals: ctx.compaction as unknown as Internals }
}

function appendUser(session: Session, text: string, turn?: number): void {
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
    ...(turn === undefined ? {} : { turn }),
  } as never, { surfaceOp: 'append' })
}

function appendGroup(session: Session, turn: number, callId: string, filePath: string, resultText: string): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing read' }, { type: 'tool-call', id: callId, name: 'read', arguments: JSON.stringify({ file_path: filePath }) } as never],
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

async function makeSession(id: string): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  return session
}

test('L1 召回安全阀 per-turn：turn/start 归零，21 次后下一轮仍可用', async () => {
  const { ctx, internals } = await boot()
  const session = await makeSession('lock-recall-turn')
  internals.bindSession(session)
  appendUser(session, '任务')
  for (let i = 0; i < 20; i += 1) {
    await execTool(ctx, { name: 'recall_history', callId: 'c' + i, agentSession: session, args: { labels: ['document:c:/none.ts'] } })
  }
  const blocked = toolText(await execTool(ctx, { name: 'recall_history', callId: 'c20', agentSession: session, args: { labels: ['document:c:/none.ts'] } }))
  assert.ok(blocked.includes('per-turn call limit'), '20 次内同轮触发安全阀')
  session.append('turn/start', { turn: 2 } as never)
  const next = toolText(await execTool(ctx, { name: 'recall_history', callId: 'c21', agentSession: session, args: { labels: ['document:c:/none.ts'] } }))
  assert.ok(!next.includes('per-turn call limit'), '新轮必须归零（LL1：不归零则整会话永久闸）')
  assert.ok(next.includes('no pruned item matches'), '归零后进入正常查询路径')
})

test('L2 被剪账本按会话隔离：B 会话不得取到 A 的 seq/内容', async () => {
  const { ctx, internals } = await boot()
  const a = await makeSession('lock-ledger-a')
  const b = await makeSession('lock-ledger-b')
  internals.bindSession(a)
  appendUser(a, '任务 A')
  appendGroup(a, 1, 'a1', 'C:/Proj/a.ts', 'A-ONLY CONTENT '.repeat(30))
  appendGroup(a, 2, 'a2', 'C:/Proj/focus.ts', 'focus')
  assert.ok(internals.factor.compactIfNeeded(a, 1000) !== null, 'A 剪枝发射')
  const hitA = toolText(await execTool(ctx, {
    name: 'recall_history', callId: 'q1', agentSession: a, args: { labels: ['document:c:/proj/a.ts'] },
  }))
  assert.ok(hitA.includes('A-ONLY CONTENT'), 'A 自己能取回')
  // B 有与 A 相同的 seq 布局（同长度历史），但内容不同
  appendUser(b, '任务 B')
  appendGroup(b, 1, 'b1', 'C:/Proj/b.ts', 'B-ONLY CONTENT '.repeat(30))
  appendGroup(b, 2, 'b2', 'C:/Proj/focus.ts', 'focus')
  const missB = toolText(await execTool(ctx, {
    name: 'recall_history', callId: 'q2', agentSession: b, args: { labels: ['document:c:/proj/a.ts'] },
  }))
  assert.ok(missB.includes('no pruned item matches'), 'B 的账本不得含 A 的标签（LL2：单例账本会命中）')
  assert.ok(!missB.includes('B-ONLY CONTENT'), '更不得把 B 的同 seq 事件冒充 A 的原文')
})

test('L3 焦点重绑不重放账目：A→B→A 后 records 不增长', async () => {
  const { internals } = await boot()
  const a = await makeSession('lock-rebind-a')
  appendUser(a, 'shadowed one')
  const u = 1
  const startSeq = a.snapshotEvents().length
  a.append('compaction/start', { compactionId: CompactionId('argp-lock-1'), turn: 1 })
  const pruneSeq = a.snapshotEvents().length
  a.append('compaction/prune', {
    shadowedRange: { start: asSeq(u), end: asSeq(u) },
    shadowedSeqs: asSeqs([u]),
    shadowedTokenCount: 5,
  })
  a.append('user/message', createUserMessage({ content: [{ type: 'text', text: '[elided seq=1]' }], source: { kind: 'argp' } }), {
    surfaceOp: { op: 'replace', startSeq: asSeq(u), endSeq: asSeq(u) },
    sourceEventSeqs: asSeqs([pruneSeq, u]),
  })
  a.append('compaction/end', { compactionId: CompactionId('argp-lock-1'), turn: 1 })
  void startSeq
  internals.bindSession(a)
  const n1 = internals.stateOf(a).records.length
  assert.equal(n1, 1, '首绑重建 1 笔')
  const b = await makeSession('lock-rebind-b')
  internals.bindSession(b)
  internals.bindSession(a)
  assert.equal(internals.stateOf(a).records.length, 1, '切回 A 不得重复追加（LL3）')
})

test('L4 事务后锚点不被日志旧 usage 复活：焦点切回不重剪', async () => {
  const { internals } = await boot()
  const a = await makeSession('lock-anchor-a')
  appendUser(a, '任务')
  a.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    usage: { inputTokens: 200_000, outputTokens: 10 },
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: 'done' }] }),
  } as never, { surfaceOp: 'append' })
  internals.bindSession(a)
  assert.equal(internals.stateOf(a).lastRealPromptTokens, 200_000, '首绑从日志回填真 usage')
  // 模拟压缩事务后的估算锚（prune-tx 写的就是这两行）
  const st = internals.stateOf(a)
  st.lastRealPromptTokens = 40_000
  st.lastRealAnchorSeq = a.seq
  internals.bindSession(await makeSession('lock-anchor-b'))
  internals.bindSession(a)
  assert.equal(st.lastRealPromptTokens, 40_000, '内存锚点必须优先（LL4：回填旧 usage 会让出口闸按压缩前规模重剪）')
})

test('L5 measureTokens 锚点输出不丢：out 真值直入账（2.3.3），out 未知回退锚点文本估算（`>=`）', async () => {
  const { internals } = await boot()
  const text = 'x'.repeat(700) // 700 chars / 3.5 = 200 tok
  const session = await makeSession('lock-anchor-message')
  session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    usage: { inputTokens: 1000, outputTokens: 10 },
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text }] }),
  } as never, { surfaceOp: 'append' })
  internals.bindSession(session)
  const m = internals.measureTokens(session)
  assert.equal(m.source, 'anchored')
  assert.equal(m.contextTokens, 1010, '1000 usage + out 真值 10：out 有读数时锚点文本不再字符估算（真值含 reasoning，比 200 tok 文本估算更准）')
  // LL5 原始病灶仍锁死：out 未知（无 outputTokens）⇒ 回退 `>=` 锚文本字符估算，
  // 若实现误用 `>` 会漏掉这 200 tok（assistant 消息属于下一请求）。
  const noOut = await makeSession('lock-anchor-message-noout')
  noOut.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    usage: { inputTokens: 1000 },
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text }] }),
  } as never, { surfaceOp: 'append' })
  internals.bindSession(noOut)
  assert.equal(internals.measureTokens(noOut).contextTokens, 1200, 'out 未知回退字符估算，旧行为逐字节原样')
})

test('L6 skipPresets 在 pre-step 三通道前生效：minimal 下 pre-step 不得改写 surface', async () => {
  // 控制组：pressure 逃生口打开（第一通道必进）；无 skip 时它确实会发事务。
  const run = async (skipped: boolean): Promise<number> => {
    const { ctx, internals } = await boot(skipped ? { skipPresets: ['minimal'] } : {})
    const session = await makeSession('lock-preset-' + String(skipped))
    internals.bindSession(session)
    appendUser(session, '任务')
    appendGroup(session, 1, 'c1', 'C:/Proj/a.ts', 'OLD '.repeat(200))
    appendGroup(session, 2, 'c2', 'C:/Proj/b.ts', 'focus')
    // 伪造 preset 投影：skip 判定走真实 skipIfPreset/skipPresets 逻辑
    internals.activePresetOf = () => (skipped ? 'minimal' : 'standard')
    // 把逃生口打开，确保"不动作"不是因为缺省通道关闭
    ;(internals as unknown as { pressureTriggerEnabled: boolean }).pressureTriggerEnabled = true
    let calls = 0
    const real = internals.factor.compactIfNeeded.bind(internals.factor)
    internals.factor.compactIfNeeded = (sess: Session, target: number) => { calls += 1; return real(sess, target) }
    const agent = { session, steer: () => undefined, options: {} }
    await agentEvents(ctx, agent as unknown as Agent).waterfall(
      'agent/pre-step',
      { agent, messages: [], turn: 9, step: 1, signal: new AbortController().signal } as never,
      (() => Promise.resolve(undefined)) as never,
    )
    return calls
  }
  assert.equal(await run(false), 1, '控制组：逃生口通道照常发事务')
  assert.equal(await run(true), 0, 'minimal：钩子最先退场，三通道一个都不许动（LL6）')
})

test('L7 附件判据递归：tool-result 嵌套 image/file 也识别（文本+附件混合 R 不得被文本桩吞）', () => {
  assert.equal(hasAttachmentBlocks({ message: { content: [{ type: 'tool-result', content: [{ type: 'text', text: 'ok' }, { type: 'image' }] }] } }), true)
  assert.equal(hasAttachmentBlocks({ message: { content: [{ type: 'tool-result', content: [{ type: 'text', text: 'ok' }] }] } }), false)
  assert.equal(hasAttachmentBlocks({ content: [{ type: 'file' }] }), true)
})

test('L8 手动 compactNow 走 runMaintenance（活跃 turn 不得交错）+ 事务真实落地', async () => {
  const { ctx, internals } = await boot()
  const session = await makeSession('lock-manual')
  internals.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'c1', 'C:/Proj/a.ts', 'OLD '.repeat(200))
  appendGroup(session, 2, 'c2', 'C:/Proj/focus.ts', 'focus')
  const before = session.surface.replaceGeneration
  let maintained = 0
  const agent = {
    session,
    options: {},
    runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      maintained += 1
      return await task(new AbortController().signal)
    },
  }
  const engine = ctx.compaction as unknown as { compactNow(a: unknown, s: AbortSignal): Promise<unknown> }
  const r = await engine.compactNow(agent, new AbortController().signal)
  assert.equal(maintained, 1, 'runMaintenance 必须被调用（宿主 idle 契约）')
  assert.ok(r !== null, '全量剪有可剪面')
  assert.ok(session.surface.replaceGeneration > before, 'surface 已换代')
})

test('L8b 手动 compactNow 回执带份额前导（工具主导 ⇒「不低于 50%」+ 已剪 N/TOTAL）', async () => {
  const { ctx, internals } = await boot()
  const session = await makeSession('lock-manual-share')
  internals.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'c1', 'C:/Proj/a.ts', 'OLD '.repeat(200))
  appendGroup(session, 2, 'c2', 'C:/Proj/b.ts', 'OLD '.repeat(200))
  const agent = {
    session,
    options: {},
    runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> => await task(new AbortController().signal),
  }
  const engine = ctx.compaction as unknown as { compactNow(a: unknown, s: AbortSignal): Promise<unknown> }
  const r = await engine.compactNow(agent, new AbortController().signal)
  assert.ok(r !== null, '全量剪有可剪面')
  const events = sessionEvents(session) as unknown as Array<{ type: string; data?: { summary?: Array<{ text?: string }> } }>
  const text = events.filter(e => e.type === 'compaction/summary').pop()?.data?.summary?.[0]?.text ?? ''
  // 工具主导面（两枚大 R）⇒ 前导「不低于 50%」；分母 2 = 事务开始在面 R 数（含被焦点保护的那枚）。
  assert.match(text, /^工具内容占比 \d+\.\d%（不低于 50%），已剪 \d+\/2 次工具调用/, '★手动剪枝回执必须带份额前导与 N/TOTAL：' + text)
})

test('L9 error-end 事务的 prune 声称不入 shadowed 账（live 节点不得被谎报已剪）', async () => {
  const session = await makeSession('lock-error-end')
  appendUser(session, 'LIVE NODE')
  const live = 1
  session.append('compaction/start', { compactionId: CompactionId('argp-lock-err'), turn: 1 })
  session.append('compaction/prune', {
    shadowedRange: { start: asSeq(live), end: asSeq(live) },
    shadowedSeqs: asSeqs([live]),
    shadowedTokenCount: 5,
  })
  session.append('compaction/end', { compactionId: CompactionId('argp-lock-err'), turn: 1, error: 'replace threw' })
  assert.equal(scanShadowedSeqs(session).has(live), false, 'scan：error-end 声称必须丢弃')
  const st = createSessionRuntimeState()
  const got = shadowedSeqsOf({ stateOf: () => st, charsPerToken: 3.5 }, session)
  assert.equal(got.has(live), false, '增量账本同口径')
  // 控制组：成功 end 正常入账
  const ok = await makeSession('lock-ok-end')
  appendUser(ok, 'SHADOWED')
  ok.append('compaction/start', { compactionId: CompactionId('argp-lock-ok'), turn: 1 })
  ok.append('compaction/prune', { shadowedRange: { start: asSeq(1), end: asSeq(1) }, shadowedSeqs: asSeqs([1]), shadowedTokenCount: 5 })
  ok.append('compaction/end', { compactionId: CompactionId('argp-lock-ok'), turn: 1 })
  assert.equal(scanShadowedSeqs(ok).has(1), true, '成功事务照常入账')
})

test('L10 冷 resume 首召回：进程内账本为空时必须先从日志重放（不谎报 0 条）', async () => {
  const { ctx, internals } = await boot()
  const session = await makeSession('lock-recall-resume')
  internals.bindSession(session)
  appendUser(session, '任务')
  appendGroup(session, 1, 'r1', 'C:/Proj/a.ts', 'RESUME-VISIBLE CONTENT '.repeat(30))
  appendGroup(session, 2, 'r2', 'C:/Proj/focus.ts', 'focus')
  assert.ok(internals.factor.compactIfNeeded(session, 1000) !== null, '剪枝发射')
  // 模拟 headless 每轮新 dsh 进程：FactorEngine 实例是新的，进程内账本为空
  const f = internals.factor as unknown as {
    ledgers: WeakMap<Session, unknown>
    states: WeakMap<Session, unknown>
  }
  f.ledgers = new WeakMap()
  f.states = new WeakMap() // 新进程：会话状态桶（含 ledgerReady）也必须是新的
  const labels = toolText(await execTool(ctx, { name: 'list_labels', callId: 'l1', agentSession: session, args: {} }))
  assert.ok(labels.includes('document:c:/proj/a.ts'), 'list_labels 必须先重放日志账本（LL10）')
  const hit = toolText(await execTool(ctx, {
    name: 'recall_history', callId: 'q1', agentSession: session, args: { labels: ['document:c:/proj/a.ts'] },
  }))
  assert.ok(hit.includes('RESUME-VISIBLE CONTENT'), 'recall_history 冷 resume 必须取回原文')
})

test('L7 冷恢复声明窗→桶播种：出口闸关+零解析进程里 16,384 种子不得伪装已解析值', async () => {
  // 非显式窗世界（补召 arm 同构）：日志带 request/context 262144。
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'seed persona' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor' } as never)
  const internals = ctx.compaction as unknown as Internals
  const declared = await makeSession('lock-seed-declared')
  declared.append('request/context', { contextWindow: 262144 } as never)
  internals.bindSession(declared)
  assert.equal(internals.stateOf(declared).resolvedWindowTokens, Math.floor(262144 * DEFAULT_WINDOW_RATIO),
    'bindSession 即播种 0.8×声明窗（LL7：摘播种则停在 16,384，散文 cap 缩 1/16）')
  // 日志无声明窗 ⇒ 种子不动（宁缺勿错，不凭空造窗）。
  const bare = await makeSession('lock-seed-bare')
  internals.bindSession(bare)
  assert.equal(internals.stateOf(bare).resolvedWindowTokens, DEFAULT_WINDOW_TOKENS)
  // 显式窗配置 ⇒ 播种让位显式值（显式值由首次 resolve 落桶，restore 不抢权）。
  const { internals: ex } = await boot()
  const exp = await makeSession('lock-seed-explicit')
  exp.append('request/context', { contextWindow: 262144 } as never)
  ex.bindSession(exp)
  assert.equal(ex.stateOf(exp).resolvedWindowTokens, DEFAULT_WINDOW_TOKENS, '显式窗世界不播种')
})

test('L11 已剪节点明细有界、计数不失真（A5）', () => {
  const st = createSessionRuntimeState()
  const info = (seq: number): { seq: number; type: 'R'; turn: number; firstLine: string; citedBySeq: number[]; eff: number } =>
    ({ seq, type: 'R', turn: seq, firstLine: 'rebuilt seq=' + seq, citedBySeq: [], eff: 0 })
  for (let i = 0; i < 10; i += 1) notePrunedNode(st, i, info(i), 4)
  assert.equal(st.prunedNodeIndex.size, 4, '明细只保留最近 cap 条（内存有界）')
  assert.equal(st.prunedNodeTotal, 10, '计数单调累计——/argp 报数不得被明细淘汰影响')
  assert.equal(st.prunedNodeIndex.has(9), true, '最新明细在')
  assert.equal(st.prunedNodeIndex.has(0), false, '最旧明细被淘汰')
  notePrunedNode(st, 9, info(9), 4)
  assert.equal(st.prunedNodeTotal, 10, '同一 seq 重复写不重复计数')
})

test('L12 preset 冲突自检 v2：外来压缩事务会话整会话让位；uncovered id 只 advisory 不让位', async () => {
  // 双级判定（preset-guard.ts）：让位 = 会话日志含 compactionId 不带 `argp-` 前缀的
  // compaction/start（原生/第三方引擎并写实证；bind 冷扫描观察，活事件流同效）；
  // id 不在 override 覆盖集 = advisory 提示（自定义 preset 可完全不带原生压缩组件，
  // 按 id 让位即误伤）。桩形镜像 L6：activePresetOf 打桩定住判定面，逃生口打开确保
  // "不动作"不是因为缺省通道关闭。
  const run = async (opts: {
    preset: string
    foreignTx?: boolean
    argpTx?: boolean
    presetGuard?: false
  }): Promise<{ calls: number; warnings: string[] }> => {
    const config: Record<string, unknown> = {}
    if (opts.presetGuard === false) config.presetGuard = false
    const { ctx, internals } = await boot(config)
    const session = await makeSession('lock-pguard-' + opts.preset
      + (opts.foreignTx === true ? '-foreign' : '') + (opts.argpTx === true ? '-argp' : '')
      + (opts.presetGuard === false ? '-off' : ''))
    if (opts.foreignTx === true || opts.argpTx === true) {
      // 事件形 = 宿主 compaction-basic 实录形态：start→end 间无 compaction/prune
      // （原生摘要对本插件账本隐形）；出身只差 compactionId 前缀。铺在 bind 之前，
      // 走冷扫描观察路径（生产同效路径 = 活 session/event）。
      const cid = opts.foreignTx === true ? '550e8400-e29b-41d4-a716-446655440000' : 'argp-graph-lock-tx-1'
      session.append('compaction/start', { compactionId: cid, turn: 1 } as never)
      session.append('compaction/end', { compactionId: cid, turn: 1 } as never)
    }
    internals.bindSession(session)
    appendUser(session, '任务')
    appendGroup(session, 1, 'c1', 'C:/Proj/a.ts', 'OLD '.repeat(200))
    appendGroup(session, 2, 'c2', 'C:/Proj/b.ts', 'focus')
    internals.activePresetOf = () => opts.preset
    ;(internals as unknown as { pressureTriggerEnabled: boolean }).pressureTriggerEnabled = true
    let calls = 0
    const real = internals.factor.compactIfNeeded.bind(internals.factor)
    internals.factor.compactIfNeeded = (sess: Session, target: number) => { calls += 1; return real(sess, target) }
    const agent = { session, steer: () => undefined, options: {} }
    await agentEvents(ctx, agent as unknown as Agent).waterfall(
      'agent/pre-step',
      { agent, messages: [], turn: 9, step: 1, signal: new AbortController().signal } as never,
      (() => Promise.resolve(undefined)) as never,
    )
    return { calls, warnings: internals.stateOf(session).auditWarnings }
  }
  // 实证腿：外来事务 ⇒ 让位——即便 preset 是 covered 的（出身是事实，id 不是）。
  const foreign = await run({ preset: 'standard', foreignTx: true })
  assert.equal(foreign.calls, 0, '外来事务闩上：pre-step 一发事务都不许开（LL12）')
  assert.ok(foreign.warnings.some(w => w.includes('550e8400')), '让位告警须带外来 compactionId 证据（卡面可核查）')
  // guard off ⇒ 旧行为：外来事务仅日志可见，照常发射（并写自负）。
  assert.equal((await run({ preset: 'standard', foreignTx: true, presetGuard: false })).calls, 1,
    'guard off：外来事务也照常发射（仅供特殊部署强留 ARGP）')
  // advisory 腿：uncovered id + 本包自家事务 ⇒ 照常发射（自定义 preset 不误伤），
  // 但核对指引进卡面。covered 判定走真实包内 cordis.patch.yml 解析（G1 打包锁保证
  // standard 在集内；quantum 为虚构自定义 id）。
  const custom = await run({ preset: 'quantum', argpTx: true })
  assert.equal(custom.calls, 1, 'uncovered id 无外来事务：必须照常发射（LL12：让位误伤即红）')
  assert.ok(custom.warnings.some(w => w.includes('quantum')), 'advisory：未覆盖 id 的核对指引须进卡面')
  // 基线：covered id 自家事务 ⇒ 照常、无 preset-guard 告警。
  const clean = await run({ preset: 'standard', argpTx: true })
  assert.equal(clean.calls, 1, 'covered id（override 实覆盖）：照常发射')
  assert.ok(!clean.warnings.some(w => w.includes('preset-guard')), 'covered id：无 advisory 噪声')
})
