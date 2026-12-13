/**
 * §B-2 接管形态验收：结构去重驱逐、§C 分派器核准跳闸一、takeover 发射（prune-only
 * 不触浓缩链）、terminal-b6 连续计数不空转。
 *
 * 地面真值锚（2026-11-25 三域影子对照）：工具域=仅剪（0-LLM）；terminal-b6 只在
 * 不可剪残余超 W_eff 时出现，≥3 轮连击必须停止空转。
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
import { ProseCondenser, PROSE_CHECKPOINT_PREFIX } from '../src/factor/prose-condenser.ts'
import { FactorEngine, type FactorEngineHost } from '../src/factor/engine.ts'
import { sessionEvents, eventText } from '../src/log-access.ts'

function appendUser(session: Session, text: string, turn?: number): void {
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
    ...(turn === undefined ? {} : { turn }),
  } as never, { surfaceOp: 'append' })
}

/** 宿主再注入原子（form/kind 结构化标记，surface 落 user/message——档案实锤形状）。 */
function appendInjected(session: Session, kind: string, form: string, text: string, turn = 1): void {
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text }], source: { kind, form } as never }),
    turn,
  } as never, { surfaceOp: 'append' })
}

function appendGroup(session: Session, turn: number, callId: string, tool: string, args: string, resultText: string): void {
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
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: resultText }], isError: false }],
      source: { kind: 'tool', callId },
      id: 'm_' + callId,
    },
  } as never, { surfaceOp: 'append' })
}

function surfTexts(session: Session): string[] {
  return [...session.surface.nodes].map(s => eventText(session, s as number))
}

async function boot(config: Record<string, unknown> = {}): Promise<{ ctx: Context; engine: ArgpEngine; host: FactorEngineHost; factor: FactorEngine }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'takeover test persona' } })
  await ctx.plugin(ArgpEngine, { recencyGuard: 0, maxPasses: 8, ...config })
  const engine = ctx.compaction as ArgpEngine
  const host = engine as unknown as FactorEngineHost
  return { ctx, engine, host, factor: new FactorEngine(host) }
}

test('§B-2a 结构去重：宿主再注入旧副本整节点离场，每 kind 保留最新；幂等', async () => {
  const { host, factor } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const session = await mkSession('dedup-1')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  host.bindSession(session)
  appendUser(session, '开始任务')
  appendInjected(session, 'agent-instructions', 'instructions', 'GLOSSARY V1 ' + 'a'.repeat(800))
  appendGroup(session, 1, 'c1', 'read', '{"file_path":"C:/x.ts"}', 'R1')
  appendInjected(session, 'agent-instructions', 'instructions', 'GLOSSARY V2 ' + 'b'.repeat(800), 2)
  appendInjected(session, 'skill-catalog', 'catalog', 'CATALOG V1')
  appendInjected(session, 'skill-catalog', 'catalog', 'CATALOG V2', 2)
  const r = factor.dedupeReinjected(session)
  assert.ok(r !== null, '有重复副本必须发射去重事务')
  const texts = surfTexts(session)
  assert.ok(texts.some(t => t.includes('GLOSSARY V2')), '最新副本保留')
  assert.ok(!texts.some(t => t.includes('GLOSSARY V1')), '旧副本驱逐')
  assert.ok(texts.some(t => t.includes('CATALOG V2')) && !texts.some(t => t.includes('CATALOG V1')), 'catalog 同规则')
  assert.ok(texts.some(t => t.includes('开始任务')), '真 user 消息不动')
  assert.equal(factor.dedupeReinjected(session), null, '再去重无可驱逐 ⇒ null（幂等）')
})

test('§C 分派器核准跳闸一：占比不过旧闸一时，approved 仍浓缩；未核准字节不变', async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const session = await mkSession('gate-bypass')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  let calls = 0
  const prose = new ProseCondenser(ctx, engine as never, {
    focalTurns: 1,
    complete: async () => { calls += 1; return '浓缩检查点。' },
  })
  const off = await prose.condense(session, { provider: 't', model: 'm' }, 100_000, undefined, 100_000)
  assert.equal(off, null, '未核准 + 占比不过闸一 ⇒ 不动作（现网锁）')
  assert.equal(calls, 0)
  const on = await prose.condense(session, { provider: 't', model: 'm' }, 100_000, undefined, 100_000,
    { approved: true, maxOutputTokens: 4096 })
  assert.ok(on !== null, '分派器核准必须浓缩（闸一主权移交判据表）')
  assert.equal(calls, 1, '核准路径才起 LLM')
  assert.ok(surfTexts(session).some(t => t.startsWith(PROSE_CHECKPOINT_PREFIX)), '检查点落 surface')
})

test('§B-2b takeover prune-only：按形态发射且不触浓缩链；决策落盘 mode=takeover', async () => {
  const logf = join(tmpdir(), 'argp-dispatch-tko-' + Date.now() + '.jsonl')
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  process.env['ARGP_FACTOR_DISPATCH_LOG'] = logf
  try {
    const { engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
    const session = await mkSession('tko-prune')
    session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
    ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 64_000)
    ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
    appendUser(session, '开始任务')
    appendGroup(session, 1, 'c1', 'read', '{"file_path":"C:/Proj/a.ts"}', 'OLD CONTENT'.repeat(60))
    appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'NEW CONTENT'.repeat(60))
    appendUser(session, '收尾')
    const agent = { session, options: {} } as never
    const result = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(result !== null, 'prune-only 形态必须发射组剪')
    const texts = surfTexts(session)
    assert.ok(!texts.some(t => t.includes('OLD CONTENT')), '旧 R 随组离场')
    assert.ok(!texts.some(t => t.startsWith(PROSE_CHECKPOINT_PREFIX)), 'prune-only 不得触浓缩链')
    const rec = JSON.parse(readFileSync(logf, 'utf-8').trim().split('\n').pop() as string)
    assert.equal(rec.mode, 'takeover')
    assert.equal(rec.form, 'prune-only')
    assert.match(rec.reason, /仅剪/)
    assert.ok(typeof rec.condensableProseAgedTokens === 'number', '三桶 aged 字段必须随快照落影子流水（观察哨数据面）')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
    delete process.env['ARGP_FACTOR_DISPATCH_LOG']
    if (existsSync(logf)) unlinkSync(logf)
  }
})

test('§B-2b terminal-b6 连续计数：第 3 轮起不空转（求生剪也停），计数落桶', async () => {
  const { engine } = await boot({ windowTokens: 1024, retainTokens: 128 })
  const session = await mkSession('tko-b6')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 1024)
  const bind = engine as unknown as { bindSession: (s: Session) => void }
  bind.bindSession(session)
  // 全 user 面（无可剪 R）+ 无再注入副本：F ≈ C > W_eff=1024 ⇒ terminal-b6。
  appendUser(session, 'U'.repeat(5000))
  const st = (engine as unknown as { stateOf: (s: Session) => { b6Streak: number } }).stateOf(session)
  const agent = { session, options: {} } as never
  const signals = async () => new AbortController().signal
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  try {
    await engine.compactIfNeeded(agent, 'pressure', await signals())
    assert.equal(st.b6Streak, 1)
    await engine.compactIfNeeded(agent, 'pressure', await signals())
    assert.equal(st.b6Streak, 2)
    const eventsBefore = sessionEvents(session).length
    const r3 = await engine.compactIfNeeded(agent, 'pressure', await signals())
    assert.equal(st.b6Streak, 3)
    assert.equal(r3, null, '第 3 轮起不空转：不发射任何事务')
    assert.equal(sessionEvents(session).length, eventsBefore, '不空转=零写入')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
  }
})

test('§G takeover 主权闭环：快照异常决策缺失 ⇒ 兜底 prune-only（0-LLM），不落旧双闸', async () => {
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  try {
    const { engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
    const session = await mkSession('tko-fallback')
    session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
    ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 64_000)
    ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
    appendUser(session, '开始任务')
    appendGroup(session, 1, 'c1', 'read', '{"file_path":"C:/Proj/a.ts"}', 'OLD CONTENT'.repeat(60))
    appendGroup(session, 2, 'c2', 'read', '{"file_path":"C:/Proj/b.ts"}', 'NEW CONTENT'.repeat(60))
    appendUser(session, '收尾')
    // 制造决策缺失：快照组成阶段抛异常（b6RiskSummary 是 snapshot 首步之一）。
    ;(engine as unknown as { b6RiskSummary: () => never }).b6RiskSummary = () => { throw new Error('test-snapshot-throw') }
    const agent = { session, options: {} } as never
    const result = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    const texts = surfTexts(session)
    assert.ok(result !== null, '兜底 prune-only 仍须发射求生剪')
    assert.ok(!texts.some(t => t.includes('OLD CONTENT')), '旧 R 随组离场')
    assert.ok(!texts.some(t => t.startsWith(PROSE_CHECKPOINT_PREFIX)),
      '决策缺失时 LLM 通路禁用：不得出现检查点（旧双闸 condense 漏道=g5-focus 实锤）')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
  }
})

test('§F churn 抑制：上次 prune-only 释放不足地板且入场无新面 ⇒ 跳过组剪；新面 ≥ 地板自动解锁', async () => {
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  try {
    const { engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
    const session = await mkSession('tko-churn')
    session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
    ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 32_768)
    ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
    appendUser(session, '开始')
    appendGroup(session, 1, 'c1', 'read', '{}', 'OLD '.repeat(400)) // ≈400 tok，释放 < 地板 1638
    appendUser(session, '收尾', 2) // 2.2.2：老组必须非焦点才成组离场（打包带走裁定，半拆不剪）
    const agent = { session, options: {} } as never
    const r1 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r1 !== null, '首轮 prune-only 照常发射（churn 账本记下小释放）')
    // 第二轮：入场只添一枚小可剪面——增量 < 地板 ∧ 上次释放 < 地板 ⇒ 抑制（g2 的 11 连发形状）。
    // 2.2.2 注：小面给非焦点轮（组可整组离场），否则 r2 的 null 出自结构无可剪而非 churn 门。
    appendGroup(session, 2, 'ck', 'read', '{}', 'ping '.repeat(60)) // ≈240 chars < 地板
    appendUser(session, 'ping', 3)
    const evBefore = sessionEvents(session).length
    const r2 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.equal(r2, null, 'churn 抑制：无效连发不成组剪')
    assert.equal(sessionEvents(session).length, evBefore, '抑制轮零事务写入')
    // 第三轮：入场出现 ≥ 地板的新可剪面 ⇒ 自动解锁（健康锯齿不误伤的同一机制）
    appendGroup(session, 3, 'c3', 'read', '{}', 'BIG '.repeat(6000)) // ≈6K tok > 地板
    appendUser(session, '尾', 4)
    const r3 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r3 !== null, '入场新面 ≥ 地板 ⇒ 自动解锁再发射')
    assert.ok(!surfTexts(session).some(t => t.includes('BIG BIG BIG')), '新组随组剪离场')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
  }
})

test('§F 健康锯齿不误伤：每次事务释放充分（≥地板）时连发不受抑制', async () => {
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  try {
    const { engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
    const session = await mkSession('tko-churn-healthy')
    session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
    ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 32_768)
    ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
    appendUser(session, '开始')
    appendGroup(session, 1, 'c1', 'read', '{}', 'OLD '.repeat(3000)) // ≈3K tok 释放 > 地板
    appendUser(session, '收尾', 2) // 2.2.2：老组非焦点化（打包带走裁定下走整组离场）
    const agent = { session, options: {} } as never
    const r1 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r1 !== null, '首轮发射且释放充分')
    appendGroup(session, 2, 'c2', 'read', '{}', 'NEW '.repeat(3000))
    appendUser(session, '再收尾', 3)
    const r2 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r2 !== null, '上次释放 ≥ 地板 ⇒ 上轮有效，本轮照剪（不是 churn）')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
  }
})

test('§F 摘要 no-op 不清 churn 账：浓缩断供轮保留旧账，浅剪连发仍被抑制（2.2.1 重置门修复）', async () => {
  // 变异锁：摘回 summarize 分支的无条件重置（不看 proseResult）⇒ r3 断言红
  //（g2 型浅剪连发复活）。断供形态用 stub 模拟（浓缩异常/barrier 散点不发射同形）；
  // 真 barrier-mid-history fixture 判据级锁在包一（design-2.2.x §1.6）。
  process.env['ARGP_FACTOR_DISPATCH'] = '2'
  try {
    const { engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
    const session = await mkSession('tko-churn-noop')
    session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
    ;(engine as unknown as { declaredContextWindows: WeakMap<Session, number> }).declaredContextWindows.set(session, 32_768)
    ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
    appendUser(session, '开始')
    appendGroup(session, 1, 'c1', 'read', '{}', 'OLD '.repeat(400)) // ≈400 tok < 地板 1638
    appendUser(session, '收尾', 2)
    session.append('turn/start', { turn: 2 })
    appendGroup(session, 2, 'c2', 'read', '{}', 'KEPT '.repeat(400)) // open turn 保护，留待 r3
    const agent = { session, options: {} } as never
    const r1 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r1 !== null, '首轮 prune-only 发射（账本记 c1 小释放）')
    const st = (engine as unknown as { stateOf: (s: Session) => { lastPruneRelease: number; lastPruneEntryCtx: number } }).stateOf(session)
    assert.ok(st.lastPruneRelease >= 0 && st.lastPruneRelease < 1638, 'churn 账本记的是抑制前置形态')
    // r2：强制 summarize-only + 浓缩断供（null）⇒ 该形态零驱逐零写入，只过重置门。
    //（summarize-then-prune 的 doGroupPrune 不受 churn 门控——形态语义，本测试不掺入。）
    ;(engine as unknown as { prose: { condense: () => Promise<null> } }).prose = { condense: async () => null }
    const eng = engine as unknown as {
      compactByDispatch: (...a: [never, never, { form: string }, number, number, number, AbortSignal]) => Promise<unknown>
    }
    const origDispatch = eng.compactByDispatch.bind(engine)
    eng.compactByDispatch = (a, s, d, w, rt, inc, sig) => origDispatch(a, s, { ...d, form: 'summarize-only' }, w, rt, inc, sig)
    appendUser(session, 'ping', 2)
    const r2 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.equal(r2, null, '断供轮无事务')
    assert.ok(st.lastPruneRelease >= 0, '★断供轮不清账（修复前此处即 -1）')
    // r3：关 c2 的轮（turn/start 事件 off-surface，零 token 增长）⇒ 抑制条件依旧成立。
    session.append('turn/start', { turn: 3 })
    const evBefore = sessionEvents(session).length
    const r3 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.equal(r3, null, '无新面 ⇒ churn 抑制必须跨过错过的断供轮继续生效')
    assert.equal(sessionEvents(session).length, evBefore, '抑制轮零事务写入')
    // r4 解锁对照：证明 r3 的 null 出自 churn 而非结构无可剪。
    eng.compactByDispatch = origDispatch as never
    appendGroup(session, 3, 'c3', 'read', '{}', 'BIG '.repeat(6000)) // ≈6K tok ≥ 地板
    const r4 = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    assert.ok(r4 !== null, '入场新面 ≥ 地板 ⇒ 解锁再发射')
    assert.ok(!surfTexts(session).some(t => t.includes('KEPT')), 'c2 随解锁轮离场')
  } finally {
    delete process.env['ARGP_FACTOR_DISPATCH']
  }
})

// ── §G：上下文形摘要装配（宿主同款）——ctx.llm stub 捕获请求形状 + usage 回填 ──
test('§G approved 走上下文装配：system 前缀+区原文+尾指令+tools+header 路由；usage 回填 summary 事件', async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  // 严格 cordis ctx 禁直接 set —— shim ctx 供 llm stub（adapter 走 ctx.get('llm')）。
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () {
        yield { type: 'usage', usage: { inputTokens: 22066, outputTokens: 900, cacheReadTokens: 20480 } }
        yield { type: 'text-delta', text: '## Primary Request and Intent\n- 上下文装配验证' }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-assembly')
  session.append('system/message', {
    message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] },
  } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  session.append('request/header', { reason: 'change' as never,
    header: { config: { provider: 'hdr-p', model: 'hdr-m', reasoningEffort: 'medium' }, tools: [{ name: 'read', description: 'd', parameters: {} }] },
  } as never)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100_000,
    undefined, 100_000, { approved: true, maxOutputTokens: 4096 })
  assert.ok(result !== null, 'approved 浓缩必须发射')
  assert.equal(captured.length, 1, '恰一次 ctx.llm.stream')
  const opts = captured[0] as { provider: string; model: string; tools?: unknown[]; purpose?: string; maxTokens?: number;
    reasoningEffort?: string;
    messages: Array<{ role?: string; content?: Array<{ text?: string }> }> }
  assert.equal(opts.provider, 'hdr-p', '路由取 requestHeader().config（与主对话同路由=命中前提）')
  assert.equal(opts.model, 'hdr-m')
  assert.equal(opts.reasoningEffort, 'medium',
    '思考档取 header.config 原值透传——radiance 流式×reasoning_effort=null 不复用深前缀（实锤 2026-11-25）')
  assert.equal(opts.purpose, 'compaction')
  assert.equal(opts.maxTokens, 4096, '分派器输出预算透传')
  assert.ok(Array.isArray(opts.tools) && opts.tools.length === 1, 'tools 逐字节透传 requestHeader().tools')
  const msgs = opts.messages
  assert.equal(msgs[0]?.role, 'system', 'messages[0]=system 头')
  const last = msgs[msgs.length - 1]
  const lastText = (last?.content ?? []).map(b => b.text ?? '').join('')
  assert.ok(lastText.includes('compaction engine') && lastText.includes('INCLUDING tool calls'), '尾部 user 指令=CTX 形头')
  assert.ok(msgs.length >= 3, 'system + 驱逐区原文（含工具轮消息）+ 指令')
  // G2：usage/rawOutput/llmStreamCall 回填 compaction/summary
  const events = sessionEvents(session) as unknown as Array<{ type: string; data?: Record<string, unknown> }>
  const summ = events.filter(e => e.type === 'compaction/summary').pop()?.data
  assert.ok(summ !== undefined)
  assert.deepEqual(summ?.usage, { inputTokens: 22066, outputTokens: 900, cacheReadTokens: 20480 },
    '§G2 摘要真实账单回填（cacheReadTokens≈region=缓存命中实证位）')
  assert.equal(summ?.llmStreamCall, true)
  assert.equal(summ?.provider, 'hdr-p')
  assert.equal(summ?.model, 'hdr-m')
})

test('§G 头原子入队：span 前的领头检查点随前缀入请求（wire 字节保真，滚并驱逐）', async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () {
        yield { type: 'usage', usage: { inputTokens: 1200, outputTokens: 120 } }
        yield { type: 'text-delta', text: '## Primary Request and Intent\n- 头原子保真' }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-headatom')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  session.append('request/header', { reason: 'change' as never, header: { config: { provider: 'hdr-p', model: 'hdr-m', reasoningEffort: 'medium' } } } as never)
  // 领头历史浓缩节点：excluded+可吞 → 领头零散文 run「跑空」不入 span（g4 实锤 @209
  // 的 msg#1 分叉源）——但它就在 wire 上，回放必须带上。
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text: PROSE_CHECKPOINT_PREFIX + '\nEarlier rounds have been condensed. 前情摘要正文。' }], source: { kind: 'user' } as never }),
    turn: 0,
  } as never, { surfaceOp: 'append' })
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100_000,
    undefined, 100_000, { approved: true, maxOutputTokens: 4096 })
  assert.ok(result !== null)
  const opts = captured[0] as { messages: Array<{ role?: string; content?: Array<{ text?: string }> }> }
  const texts = opts.messages.map(m => (m.content ?? []).map(b => b.text ?? '').join(''))
  assert.equal(texts[0], 'persona prefix', 'msgs[0]=system 头')
  assert.ok(texts[1]?.includes(PROSE_CHECKPOINT_PREFIX),
    '领头检查点必须随前缀入请求（跳过则第 2 条消息即与 wire 分叉，cache 掉回 1 块——g4 @209 实锤）')
  assert.ok(texts.some(t => t.includes('compaction engine')), '尾部指令仍在最后')
  assert.ok(!texts.some((t, i) => i < texts.length - 1 && t.includes('compaction engine')), '指令只在尾部')
  const surf = surfTexts(session)
  assert.equal(surf.filter(t => t.startsWith(PROSE_CHECKPOINT_PREFIX)).length, 1,
    '领头检查点被 span 滚并（textA 语义）→ 面上新检查点唯一；回放保真是本测主旨')
  assert.ok(surf.some(t => !t.startsWith(PROSE_CHECKPOINT_PREFIX) && t.includes('轮次 3')), 'span 后焦点轮留面')
})

test('§G 未授权路径形状不变：重建 transcript（U: 前缀）+ 无 tools + agent 路由 + 无 usage meta', async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () {
        yield { type: 'usage', usage: { inputTokens: 900, outputTokens: 100 } }
        yield { type: 'text-delta', text: '## Primary Request and Intent\n- legacy' }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-legacy')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  session.append('request/header', { reason: 'change' as never, header: { config: { provider: 'hdr-p', model: 'hdr-m' } } } as never)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(400), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  // 未授权 + 占比过旧闸一（windowTokens 小 ⇒ 触发），走 legacy A 形态
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 100)
  assert.ok(result !== null)
  const opts = captured[0] as { provider: string; tools?: unknown[]; messages: Array<{ content?: Array<{ text?: string }> }> }
  assert.equal(opts.provider, 'agent-p', 'legacy 用 agent 路由（非 header）')
  assert.ok(opts.tools === undefined, 'legacy 不透传 tools（重建 transcript 形状）')
  const firstText = (opts.messages[0]?.content ?? []).map(b => b.text ?? '').join('')
  assert.ok(firstText.startsWith('U:'), 'legacy 首消息=重建 U: 标记')
  const events = sessionEvents(session) as unknown as Array<{ type: string; data?: Record<string, unknown> }>
  const summ = events.filter(e => e.type === 'compaction/summary').pop()?.data
  assert.ok(summ?.usage === undefined && summ?.llmStreamCall === undefined, 'legacy 不写 usage meta')
})

// ── form:'host'（2026-11-27）：手动压缩换输入形态，不借授权 ─────────────────────
test("§G form:'host' 不借 approved：宿主装配 + header 路由 + tools 透传 + usage 回填", async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () {
        yield { type: 'usage', usage: { inputTokens: 900, outputTokens: 100, cacheReadTokens: 800 } }
        yield { type: 'text-delta', text: '## Primary Request and Intent\n- host form' }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-host-form')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  session.append('request/header', { reason: 'change' as never,
    header: { config: { provider: 'hdr-p', model: 'hdr-m' }, tools: [{ name: 'read', description: 'd', parameters: {} }] },
  } as never)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(400), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 100, { form: 'host' })
  assert.ok(result !== null, '手动 host 形态浓缩必须发射')
  const opts = captured[0] as { provider: string; tools?: unknown[]; maxTokens?: number; messages: Array<{ role?: string; content?: Array<{ text?: string }> }> }
  assert.equal(opts.provider, 'hdr-p', '★host 形态取 header 路由（与主对话同路由=前缀复用前提）')
  assert.ok(Array.isArray(opts.tools) && opts.tools.length === 1, 'tools 与主对话逐字节一致')
  assert.equal(opts.messages[0]?.role, 'system', '★messages[0]=system 头（旧 A 形态首条是 U: 文本，缓存从第 0 token 就不同）')
  const lastText = (opts.messages[opts.messages.length - 1]?.content ?? []).map(b => b.text ?? '').join('')
  assert.ok(lastText.includes('INCLUDING tool calls'), '尾部指令=CTX 形头')
  const events = sessionEvents(session) as unknown as Array<{ type: string; data?: Record<string, unknown> }>
  const summ = events.filter(e => e.type === 'compaction/summary').pop()?.data
  assert.deepEqual(summ?.usage, { inputTokens: 900, outputTokens: 100, cacheReadTokens: 800 },
    '★host 形态也回填真实账单（手动压缩的缓存命中从此可核）')
  assert.equal(summ?.llmStreamCall, true)
})

test("§G form:'host' 摘要 provider error ⇒ 保原文（null），且不落任何压缩事件", async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  let hits = 0
  const llmStub = {
    stream: () => {
      hits += 1
      return (async function* () {
        // 宿主契约：provider 报错归一为终态 finish，不抛异常。
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider 429' } } }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-host-form-error')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(400), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 100, { form: 'host' })
  assert.equal(hits, 1, '本用例必须真的走到 LLM 调用（否则 null 无意义）')
  assert.equal(result, null, '★provider error 要保原文，不得把半截/空摘要写成检查点')
  const events = sessionEvents(session) as unknown as Array<{ type: string }>
  assert.equal(events.some(e => e.type === 'compaction/start'), false, '失败路径不得开启压缩事务')
})

test("§G form:'host' 外部取消 + aborted finish ⇒ 抛 AbortError（取消必须向上传播）", async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  let abortedHits = 0
  const llmStub = {
    stream: () => {
      abortedHits += 1
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'aborted' } }
      })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-host-form-abort')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(400), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, controller.signal, 100, { form: 'host' }),
    (e: unknown) => e instanceof Error && e.name === 'AbortError',
    '★外部取消不得被当成“本轮不处置”吞掉',
  )
  assert.equal(abortedHits, 1, '本用例必须真的走到 LLM 调用')
})

test("§G form:'host' 不绕过散文闸一（未过线仍不浓缩、零 LLM）", async () => {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () { yield { type: 'text-delta', text: 'x' } })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession('ctx-host-form-gate')
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  // 声明窗极大 ⇒ 散文字符远低于 50% 线 ⇒ 闸一不通过。
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 10_000_000, { form: 'host' })
  assert.equal(result, null, '★form 只换输入形态，不继承 approved 的闸一豁免')
  assert.equal(captured.length, 0, '未过闸一不得发生任何 LLM 调用')
})

// ── 手动份额闸（2026-12-07 裁定）：摘要腿与自动分派器同源（θ=0.5）──────────────────
// 闸一改读份额：散文在线下时 share < θ 立即摘要、share ≥ θ 拒摘要（剪枝腿接棒）；
// 散文在线上摘要照旧、占比只进回执前导句。不传 manualToolShare ⇒ 上一用例锁的旧闸一。

/** MG 共用夹具：3 轮散文 + llm 桩；declaredWindow 由用例决定线上/线下。 */
async function mgFixture(id: string) {
  const { ctx, engine } = await boot({ windowTokens: 100_000, retainTokens: 50 })
  const captured: Record<string, unknown>[] = []
  const llmStub = {
    stream: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return (async function* () { yield { type: 'text-delta', text: '## Primary Request and Intent\n- mg summary' } })()
    },
  }
  const shimCtx = { logger: ctx.logger, get: (n: string) => n === 'llm' ? llmStub : undefined } as never
  const session = await mkSession(id)
  session.append('system/message', { message: { role: 'system', content: [{ type: 'text', text: 'persona prefix' }] } } as never, { surfaceOp: 'append' })
  ;(engine as unknown as { bindSession: (s: Session) => void }).bindSession(session)
  const prose = new ProseCondenser(shimCtx, engine as never, { focalTurns: 1 })
  const summaryText = () => {
    const events = sessionEvents(session) as unknown as Array<{ type: string; data?: { summary?: Array<{ text?: string }> } }>
    return events.filter(e => e.type === 'compaction/summary').pop()?.data?.summary?.[0]?.text ?? ''
  }
  return { engine, prose, session, captured, summaryText }
}

test('MG-1 线下 + share 40% < θ：手动份额闸放行，立即摘要且回执带占比前导', async () => {
  const { prose, session, captured, summaryText } = await mgFixture('ctx-mg-share-allow')
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 10_000_000, { form: 'host', manualToolShare: 0.4 })
  assert.ok(result !== null, '★工具面不主导时散文在线下也必须摘要（旧行为死等 50% 线=用户按了没反应）')
  assert.equal(captured.length, 1, '放行路径必须真调 LLM')
  assert.ok(summaryText().startsWith('工具内容占比 40.0%（低于 50%），上下文已摘要：'), '摘要回执前导句：' + summaryText())
})

test('MG-2 线下 + share 60% ≥ θ：拒摘要（null、零 LLM），剪枝腿接棒', async () => {
  const { prose, session, captured } = await mgFixture('ctx-mg-share-deny')
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(200), t)
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 10_000_000, { form: 'host', manualToolShare: 0.6 })
  assert.equal(result, null, '★工具面主导时摘要被份额闸拒绝（剪扛杠杆）')
  assert.equal(captured.length, 0, '拒摘要不得发生任何 LLM 调用')
})

test('MG-3 线上 + share 61% ≥ θ：摘要照做，前导句诚实标「不低于」', async () => {
  const { prose, session, captured, summaryText } = await mgFixture('ctx-mg-share-overline')
  for (let t = 1; t <= 3; t++) appendUser(session, '轮次 ' + t + ' 的散文内容 ' + 'x'.repeat(400), t)
  const result = await prose.condense(session, { provider: 'agent-p', model: 'agent-m' }, 100, undefined, 100, { form: 'host', manualToolShare: 0.61 })
  assert.ok(result !== null, '散文在线上摘要照旧（份额只作线下拒因与回执前导，不劫持线上摘要）')
  assert.equal(captured.length, 1)
  assert.ok(summaryText().startsWith('工具内容占比 61.0%（不低于 50%），上下文已摘要：'), '线上+高份额的前导诚实渲染「不低于」：' + summaryText())
})
