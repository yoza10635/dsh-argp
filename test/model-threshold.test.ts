/**
 * Issue #10 回归锁：按模型分类配置压缩触发线（`compactionThresholdByModel`）。
 *
 * 覆盖 Issue #10 全部验收条件与边界：
 *  1. 纯解析规则与优先级（精确 `provider/model` > 精确 provider+模型通配 > 精确裸 model >
 *     模型家族通配 > `provider/*` > 全局通配 > 全局默认；同级按前缀长/字面数/通配数/字典序确定性消歧）；
 *  2. 未配置任何模型规则时，触发线与既有全局 `compactionThreshold` 完全一致；
 *  3. 配置 A 模型 0.6、B 模型 0.45 后，A 的 line = round(W_eff_A × 0.6)，B 的 line = round(W_eff_B × 0.45)；
 *  4. 模型项填 `0` 表示该模型显式走默认线（占用率/可兑现线），不回退全局 `compactionThreshold`；
 *  5. 未命中规则的模型回退全局 `compactionThreshold`；
 *  6. 同一会话中途切换模型后，下一次发送立即按新模型规则与有效窗计算；
 *  7. volatile 实时改写免重挂生效、`ARGP_FACTOR_EGRESS=0` 硬覆盖不变、YAML 非法形状告警；
 *  8. `/argp` 状态卡显示本次命中的模型、规则、比例、有效窗与计算出的 line（en/zh 双语，纯只读）。
 */
import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mkSession } from './helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { normalizeConfig, type LifecycleHost } from '../src/session-lifecycle.ts'
import { renderArgpStatus, type ArgpStatusHost } from '../src/argp-command.ts'
import type { FactorEngine } from '../src/factor/engine.ts'
import {
  formatModelKey,
  formatThresholdRule,
  matchGlob,
  parseModelKey,
  resolveModelThreshold,
  sanitizeThresholdByModel,
  sanitizeThresholdValue,
} from '../src/model-threshold.ts'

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

function anchorUsage(session: Session, turn: number, inputTokens: number, outputTokens = 0): void {
  session.append('assistant/message', {
    stream: [], turn, step: 1,
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: 'ok' }] }),
    usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never, { surfaceOp: 'append' })
}

function bridgeRequestContext(ctx: Context, session: Session, contextWindow: number, provider?: string, model?: string): void {
  const data: Record<string, unknown> = { contextWindow }
  if (provider !== undefined) data['provider'] = provider
  if (model !== undefined) data['model'] = model
  session.append('request/context', data as never)
  const evs = session.snapshotEvents()
  ;(ctx as unknown as { emit: (n: string, ...a: unknown[]) => void }).emit('session/event', session, evs[evs.length - 1])
}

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

function spyCompact(factor: FactorEngine): { targets: number[] } {
  const orig = factor.compactIfNeeded.bind(factor)
  const targets: number[] = []
  ;(factor as unknown as { compactIfNeeded: (s: Session, t: number) => unknown }).compactIfNeeded =
    (s: Session, t: number) => { targets.push(t); return orig(s, t) }
  return { targets }
}

let savedEgress: string | undefined
beforeEach(() => {
  savedEgress = process.env['ARGP_FACTOR_EGRESS']
  process.env['ARGP_FACTOR_EGRESS'] = 'occupancy'
})
afterEach(() => {
  if (savedEgress === undefined) delete process.env['ARGP_FACTOR_EGRESS']
  else process.env['ARGP_FACTOR_EGRESS'] = savedEgress
})

// ── 纯解析单测（model-threshold.ts）─────────────────────────────────────────

test('MT-U1 工具函数：formatModelKey / parseModelKey / sanitize / matchGlob', () => {
  assert.equal(formatModelKey('provider-a', 'model-x'), 'provider-a/model-x')
  assert.equal(formatModelKey(' provider-a ', ' model-x '), 'provider-a/model-x')
  assert.equal(formatModelKey(undefined, 'model-x'), 'model-x')
  assert.equal(formatModelKey('provider-a', ''), undefined)
  assert.equal(formatModelKey(undefined, undefined), undefined)

  assert.deepEqual(parseModelKey('provider-a/model-x'), { provider: 'provider-a', model: 'model-x' })
  assert.deepEqual(parseModelKey('openrouter/anthropic/claude-3.5'), { provider: 'openrouter', model: 'anthropic/claude-3.5' })
  assert.deepEqual(parseModelKey('bare-model'), { model: 'bare-model' })
  assert.deepEqual(parseModelKey(''), {})
  assert.deepEqual(parseModelKey(undefined), {})

  assert.equal(sanitizeThresholdValue(0.6), 0.6)
  assert.equal(sanitizeThresholdValue(0), 0)
  assert.equal(sanitizeThresholdValue(1), 1)
  assert.equal(sanitizeThresholdValue(-0.1), 0)
  assert.equal(sanitizeThresholdValue(1.5), 0)
  assert.equal(sanitizeThresholdValue(Number.NaN), 0)
  assert.equal(sanitizeThresholdValue('0.5'), 0)

  assert.deepEqual(sanitizeThresholdByModel(null), {})
  assert.deepEqual(sanitizeThresholdByModel(['bad']), {})
  assert.deepEqual(
    sanitizeThresholdByModel({ ' a/b ': 0.5, '': 0.4, bad: 1.5, neg: -0.1, str: '0.2', zero: 0 }),
    { 'a/b': 0.5, zero: 0 },
  )

  assert.equal(matchGlob('provider-b/*', 'provider-b/claude-3.5:latest'), true)
  assert.equal(matchGlob('qwen2.5:??b', 'qwen2.5:32b'), true)
  assert.equal(matchGlob('qwen2.5:??b', 'qwen2.5:7b'), false)
  assert.equal(matchGlob('*sonnet*', 'claude-3.5-sonnet+v2'), true)
  assert.equal(matchGlob('a*b*c', 'axxxbyyyc'), true)
  assert.equal(matchGlob('a*b*c', 'axxxbyyy'), false)
})

test('MT-U2 规则优先级链稳定且不依赖对象键序', () => {
  // 故意逆序排列（最泛到最精确），验证解析结果恒按确定性优先级选胜者
  const rules = {
    '*': 0.9,
    '*/*': 0.85,
    'provider-a/*': 0.8,
    'claude-*': 0.7,
    'claude-3.5-*': 0.65,
    'claude-3.5-sonnet': 0.6,
    'provider-a/claude-*': 0.55,
    'provider-a/claude-3.5-*': 0.5,
    'provider-a/claude-3.5-sonnet': 0.45,
  }

  // 1) 精确 provider/model 最高
  const r1 = resolveModelThreshold({ provider: 'provider-a', model: 'claude-3.5-sonnet' }, 0.3, rules)
  assert.deepEqual(r1, {
    threshold: 0.45, matchKind: 'exact', matchedPattern: 'provider-a/claude-3.5-sonnet', modelKey: 'provider-a/claude-3.5-sonnet',
  })
  assert.equal(formatThresholdRule(r1), 'exact')

  // 2) 精确 provider + 更长模型前缀通配 > 更短前缀通配 > 裸模型 / 家族通配 > provider/*
  const r2 = resolveModelThreshold({ provider: 'provider-a', model: 'claude-3.5-haiku' }, 0.3, rules)
  assert.equal(r2.threshold, 0.5)
  assert.equal(r2.matchKind, 'wildcard')
  assert.equal(r2.matchedPattern, 'provider-a/claude-3.5-*')
  assert.equal(formatThresholdRule(r2), 'wildcard(provider-a/claude-3.5-*)')

  const r3 = resolveModelThreshold({ provider: 'provider-a', model: 'claude-4-opus' }, 0.3, rules)
  assert.equal(r3.threshold, 0.55)
  assert.equal(r3.matchedPattern, 'provider-a/claude-*')

  // 3) 精确裸模型名 > 家族通配 > provider/*
  const r4 = resolveModelThreshold({ provider: 'provider-b', model: 'claude-3.5-sonnet' }, 0.3, rules)
  assert.equal(r4.threshold, 0.6)
  assert.equal(r4.matchKind, 'exact-model')
  assert.equal(formatThresholdRule(r4), 'exact(claude-3.5-sonnet)')

  // 4) 更长家族通配 > 更短家族通配 > provider/*
  const r5 = resolveModelThreshold({ provider: 'provider-b', model: 'claude-3.5-mini' }, 0.3, rules)
  assert.equal(r5.threshold, 0.65)
  assert.equal(r5.matchedPattern, 'claude-3.5-*')

  // 5) provider/* > */* > *
  const r6 = resolveModelThreshold({ provider: 'provider-a', model: 'deepseek-chat' }, 0.3, rules)
  assert.equal(r6.threshold, 0.8)
  assert.equal(r6.matchedPattern, 'provider-a/*')

  // 6) 全局通配（*/* 与 * 同属全局通配层，字面更具体者胜）
  const r7 = resolveModelThreshold({ provider: 'provider-c', model: 'llama-3' }, 0.3, rules)
  assert.equal(r7.threshold, 0.85)
  assert.equal(r7.matchedPattern, '*/*')

  // 7) 大小写不敏感匹配，且保留原始规则名
  const r8 = resolveModelThreshold({ provider: 'Provider-A', model: 'CLAUDE-3.5-SONNET' }, 0.3, rules)
  assert.equal(r8.threshold, 0.45)
  assert.equal(r8.matchKind, 'exact')

  // 8) 无 provider 时，裸模型规则视为 exact，且带 '/' 规则不误匹配
  const r9 = resolveModelThreshold({ model: 'claude-3.5-sonnet' }, 0.3, rules)
  assert.equal(r9.threshold, 0.6)
  assert.equal(r9.matchKind, 'exact')

  // 9) 同级星号/问号与字典序消歧（结果与键序无关）
  const tieA = resolveModelThreshold({ provider: 'p', model: 'abc' }, 0.2, { 'p/a*c': 0.4, 'p/a?c': 0.5 })
  const tieB = resolveModelThreshold({ provider: 'p', model: 'abc' }, 0.2, { 'p/a?c': 0.5, 'p/a*c': 0.4 })
  assert.equal(tieA.threshold, 0.5, '同长度下 ? 比 * 更具体')
  assert.equal(tieB.threshold, 0.5, '与键序无关')
})

test('MT-U3 0 值语义与未命中回退：命中 0 不回退全局值；未命中才回退全局值', () => {
  const rules = { 'provider-a/strong': 0, 'provider-b/*': 0.7 }
  const zeroHit = resolveModelThreshold({ provider: 'provider-a', model: 'strong' }, 0.6, rules)
  assert.deepEqual(zeroHit, {
    threshold: 0, matchKind: 'exact', matchedPattern: 'provider-a/strong', modelKey: 'provider-a/strong',
  })

  const miss = resolveModelThreshold({ provider: 'provider-c', model: 'other' }, 0.6, rules)
  assert.deepEqual(miss, {
    threshold: 0.6, matchKind: 'default', matchedPattern: null, modelKey: 'provider-c/other',
  })
  assert.equal(formatThresholdRule(miss), 'default')

  const noModel = resolveModelThreshold({}, 0.6, rules)
  assert.deepEqual(noModel, {
    threshold: 0.6, matchKind: 'default', matchedPattern: null, modelKey: undefined,
  })
})

// ── 端到端集成锁（ArgpEngine + pre-step + /argp）────────────────────────────

test('MT-1 验收示例：A 模型 0.6、B 模型 0.45、未命中回退全局、空映射等价现状', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'mt1' } })
  await ctx.plugin(ArgpEngine, {
    engine: 'factor',
    windowTokens: 100,
    retainTokens: 50,
    compactionThreshold: 0.8,
    compactionThresholdByModel: {
      'provider-a/model-x': 0.6,
      'provider-a/model-y': 0.45,
      'provider-b/*': 0.7,
    },
  } as never)
  const engine = ctx.compaction as ArgpEngine
  const spy = spyCompact(engine.factor)

  // 模型 A（0.6 ⇒ line = round(1000 × 0.6) = 600）：501 < 600 ⇒ 不触发
  const sA = await heavyAnchoredSession('mt-a', 500)
  engine.bindSession(sA)
  bridgeRequestContext(ctx, sA, 1000, 'provider-a', 'model-x')
  await emitPreStep(ctx, { session: sA, steer: () => undefined, options: { provider: 'provider-a', model: 'model-x' } })
  assert.equal(spy.targets.length, 0, '模型 A（0.6, line=600）在 501 不应触发')

  // 模型 B（0.45 ⇒ line = round(1000 × 0.45) = 450）：501 ≥ 450 ⇒ 触发
  const sB = await heavyAnchoredSession('mt-b', 500)
  engine.bindSession(sB)
  bridgeRequestContext(ctx, sB, 1000, 'provider-a', 'model-y')
  await emitPreStep(ctx, { session: sB, steer: () => undefined, options: { provider: 'provider-a', model: 'model-y' } })
  assert.equal(spy.targets.length, 1, '模型 B（0.45, line=450）在 501 必须触发压缩')

  // 供应商通配 provider-b/*（0.7 ⇒ line = round(2000 × 0.7) = 1400）：1450 ≥ 1400 ⇒ 触发
  const sWild = await heavyAnchoredSession('mt-wild', 1450)
  engine.bindSession(sWild)
  bridgeRequestContext(ctx, sWild, 2000, 'provider-b', 'anything')
  await emitPreStep(ctx, { session: sWild, steer: () => undefined, options: { provider: 'provider-b', model: 'anything' } })
  assert.equal(spy.targets.length, 2, 'provider-b/*（0.7, line=1400）在 1450 必须触发')

  // 未命中规则的模型回退全局 compactionThreshold=0.8（line=800）：751 < 800 不触发，805 ≥ 800 触发
  const sMissLow = await heavyAnchoredSession('mt-miss-low', 750)
  engine.bindSession(sMissLow)
  bridgeRequestContext(ctx, sMissLow, 1000, 'provider-c', 'other')
  await emitPreStep(ctx, { session: sMissLow, steer: () => undefined, options: { provider: 'provider-c', model: 'other' } })
  assert.equal(spy.targets.length, 2, '未命中模型使用全局 0.8（line=800），751 不触发')

  const sMissHigh = await heavyAnchoredSession('mt-miss-high', 805)
  engine.bindSession(sMissHigh)
  bridgeRequestContext(ctx, sMissHigh, 1000, 'provider-c', 'other')
  await emitPreStep(ctx, { session: sMissHigh, steer: () => undefined, options: { provider: 'provider-c', model: 'other' } })
  assert.equal(spy.targets.length, 3, '未命中模型使用全局 0.8（line=800），806 必须触发')
})

test('MT-2 模型项 0 覆盖全局比例：走默认出口线，不回退全局 compactionThreshold', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'mt2' } })
  await ctx.plugin(ArgpEngine, {
    engine: 'factor',
    windowTokens: 100,
    retainTokens: 50,
    compactionThreshold: 0.5,
    compactionThresholdByModel: { 'provider-a/strong': 0 },
  } as never)
  const engine = ctx.compaction as ArgpEngine
  const spy = spyCompact(engine.factor)

  // occupancy 对照档下 0 ⇒ 线=W_eff=1000；若错回退全局 0.5 则线=500 在 601 会误触发
  const s = await heavyAnchoredSession('mt-zero-override', 600)
  engine.bindSession(s)
  bridgeRequestContext(ctx, s, 1000, 'provider-a', 'strong')
  await emitPreStep(ctx, { session: s, steer: () => undefined, options: { provider: 'provider-a', model: 'strong' } })
  assert.equal(spy.targets.length, 0, '模型项=0 必须走占用率线 1000，不得回退全局 0.5（line=500）')
})

test('MT-3 会话内中途切换模型：下一次发送立即按新模型规则与有效窗计算', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'mt3' } })
  const llm = ctx.get('llm') as unknown as {
    resolveModelInfo?: (p: string, m: string, s: AbortSignal) => Promise<{ context?: { contextWindow?: number } }>
  }
  llm.resolveModelInfo = async (p, m) => {
    if (p === 'provider-b' && m === 'small-win') return { context: { contextWindow: 800 } }
    return { context: { contextWindow: 1000 } }
  }
  await ctx.plugin(ArgpEngine, {
    engine: 'factor',
    windowTokens: 100,
    retainTokens: 50,
    compactionThreshold: 0.9,
    compactionThresholdByModel: {
      'provider-a/big-win': 0.8,   // W=1000 ⇒ line=800
      'provider-b/small-win': 0.5, // W=800  ⇒ line=400
    },
  } as never)
  const engine = ctx.compaction as ArgpEngine
  const spy = spyCompact(engine.factor)

  // 同一会话先跑模型 A：projected=421 < 800 ⇒ 不剪
  const session = await heavyAnchoredSession('mt-switch', 420)
  engine.bindSession(session)
  bridgeRequestContext(ctx, session, 1000, 'provider-a', 'big-win')
  await emitPreStep(ctx, { session, steer: () => undefined, options: { provider: 'provider-a', model: 'big-win' } })
  assert.equal(spy.targets.length, 0, '切模型前：A 的线=800，421 不触发')

  // 中途切到模型 B（新 request/context 尚未落账）：pre-step 探测 B 的 W=800 × 0.5 = 400 ⇒ 421 ≥ 400 立即触发！
  await emitPreStep(ctx, { session, steer: () => undefined, options: { provider: 'provider-b', model: 'small-win' } })
  assert.equal(spy.targets.length, 1, '切换模型后下一次发送必须立即按新模型规则与新有效窗（800×0.5=400）触发')

  // /argp 立即反映切换后的模型与新有效窗
  const status = renderArgpStatus(
    engine as unknown as ArgpStatusHost,
    { agent: { session, options: { provider: 'provider-b', model: 'small-win' } } } as never,
    'en',
  )
  assert.ok((status.text ?? '').includes('model=provider-b/small-win, rule=exact, ratio=0.5, window=800, line=400'),
    '/argp 应反映新模型规则与新窗：' + status.text)
})

test('MT-4 volatile 实时生效 + ARGP_FACTOR_EGRESS=0 硬覆盖 + YAML 非法配置告警', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'mt4' } })
  await ctx.plugin(ArgpEngine, {
    engine: 'factor',
    windowTokens: 100,
    retainTokens: 50,
    compactionThreshold: 0,
    compactionThresholdByModel: { 'provider-a/m1': 0.9 },
  } as never)
  const engine = ctx.compaction as ArgpEngine
  const spy = spyCompact(engine.factor)

  const session = await heavyAnchoredSession('mt-volatile', 550)
  engine.bindSession(session)
  bridgeRequestContext(ctx, session, 1000, 'provider-a', 'm1')

  // 初始 0.9 ⇒ line=900 ⇒ 551 不触发
  await emitPreStep(ctx, { session, steer: () => undefined, options: { provider: 'provider-a', model: 'm1' } })
  assert.equal(spy.targets.length, 0)

  // 运行时经 Cordis 真实 Volatile 写入改为 0.5 ⇒ 免重挂，下一发 line=500 ⇒ 551 立即触发
  const writeSym = Symbol.for('cosmokit.volatile.write')
  const rawCfg = (engine as unknown as { rawConfig: { compactionThresholdByModel: Record<symbol, (v: unknown) => void> } }).rawConfig
  rawCfg.compactionThresholdByModel[writeSym]({ 'provider-a/m1': 0.5 })
  await emitPreStep(ctx, { session, steer: () => undefined, options: { provider: 'provider-a', model: 'm1' } })
  assert.equal(spy.targets.length, 1, 'volatile 修改后下一发即生效')

  // ARGP_FACTOR_EGRESS=0 硬覆盖：即使模型规则 0.5 也不触发
  process.env['ARGP_FACTOR_EGRESS'] = '0'
  const sOff = await heavyAnchoredSession('mt-env-off', 900)
  engine.bindSession(sOff)
  bridgeRequestContext(ctx, sOff, 1000, 'provider-a', 'm1')
  await emitPreStep(ctx, { session: sOff, steer: () => undefined, options: { provider: 'provider-a', model: 'm1' } })
  assert.equal(spy.targets.length, 1, 'ARGP_FACTOR_EGRESS=0 硬覆盖必须优先于按模型规则')

  // normalizeConfig 对绕过 schema 的 YAML 非法形状告警不静默
  const badWarns: string[] = []
  const fakeCtx = { logger: { warn: (m: string) => { badWarns.push(m) } }, get: () => undefined } as unknown as Context
  const fakeHost = {} as unknown as LifecycleHost
  normalizeConfig(fakeCtx, fakeHost, {
    compactionThresholdByModel: { '': 0.5, 'a/b': 2, 'ok/m': 0.6 } as never,
  })
  assert.ok(badWarns.some(w => w.includes('compactionThresholdByModel') && w.includes('非法条目')), '非法条目必须告警')

  const arrWarns: string[] = []
  const arrCtx = { logger: { warn: (m: string) => { arrWarns.push(m) } }, get: () => undefined } as unknown as Context
  normalizeConfig(arrCtx, {} as unknown as LifecycleHost, {
    compactionThresholdByModel: ['not-an-object'] as never,
  })
  assert.ok(arrWarns.some(w => w.includes('不是键值对象')), '非对象形状必须告警')
})

test('MT-5 /argp 状态卡双语展示命中规则、比例、有效窗与 line（且严格只读）', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'mt5' } })
  await ctx.plugin(ArgpEngine, {
    engine: 'factor',
    windowTokens: 100,
    retainTokens: 50,
    compactionThreshold: 0.75,
    compactionThresholdByModel: {
      'provider-a/model-x': 0.6,
      'provider-b/*': 0.5,
      'provider-a/zero': 0,
    },
  } as never)
  const engine = ctx.compaction as ArgpEngine
  const host = engine as unknown as ArgpStatusHost
  const s = await makeSession('mt-status')
  engine.bindSession(s)
  bridgeRequestContext(ctx, s, 100_000, 'provider-a', 'model-x')

  // 精确命中（en & zh）
  const enExact = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-a', model: 'model-x' } } } as never, 'en').text ?? ''
  assert.ok(enExact.includes('egress: model=provider-a/model-x, rule=exact, ratio=0.6, window=100.0k, line=60.0k'), enExact)
  const zhExact = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-a', model: 'model-x' } } } as never, 'zh').text ?? ''
  assert.ok(zhExact.includes('出口闸：model=provider-a/model-x, rule=exact, ratio=0.6, window=100.0k, line=60.0k'), zhExact)

  // 通配命中
  const enWild = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-b', model: 'foo' } } } as never, 'en').text ?? ''
  assert.ok(enWild.includes('model=provider-b/foo, rule=wildcard(provider-b/*), ratio=0.5, window=100.0k, line=50.0k'), enWild)

  // 模型项 0（occupancy 对照档）
  const enZeroOcc = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-a', model: 'zero' } } } as never, 'en').text ?? ''
  assert.ok(enZeroOcc.includes('model=provider-a/zero, rule=exact, ratio=0 (occupancy), window=100.0k, line=100.0k'), enZeroOcc)

  // 模型项 0（deliverable 缺省档，带 maxTokens）
  delete process.env['ARGP_FACTOR_EGRESS']
  const enZeroDeliv = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-a', model: 'zero', maxTokens: 10_000 } } } as never, 'en').text ?? ''
  assert.ok(enZeroDeliv.includes('ratio=0 (deliverable)'), enZeroDeliv)

  // 回退全局默认
  const enDefault = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-c', model: 'other' } } } as never, 'en').text ?? ''
  assert.ok(enDefault.includes('model=provider-c/other, rule=default, ratio=0.75, window=100.0k, line=75.0k'), enDefault)

  // ARGP_FACTOR_EGRESS=0
  process.env['ARGP_FACTOR_EGRESS'] = '0'
  const enOff = renderArgpStatus(host, { agent: { session: s, options: { provider: 'provider-a', model: 'model-x' } } } as never, 'en').text ?? ''
  assert.ok(enOff.includes('ratio=off, window=100.0k, line=off'), enOff)
})
