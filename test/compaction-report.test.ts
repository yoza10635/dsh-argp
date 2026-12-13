/**
 * 用户可见压缩回执文案回归锁（2026-11-27）。
 *
 * 事故背景：旧摘要形如「ARGP 墓碑归并（§11.8①）：145 墓碑 / 31 区间归并为聚合占位（约 327 tok 回收）」
 * ——§编号、墓碑、聚合占位、tok 全是开发者黑话，装插件的普通用户根本读不懂，且 327 这个数
 * 与「压缩了多少历史」无关。
 *
 * 本锁保证 UI 摘要满足：① 无内部术语（§/墓碑/surface/原子/0-LLM/sourceEventSeqs）；
 * ② 释放量估算不进 UI（2026-12-07 裁定——原「万/千」呈现批随之撤除，formatTokenCount 同删）；
 * ③ 必带「原文还在、可逐字找回」。
 *
 * 变异映射：
 *  - 有人把 §/墓碑 之类的黑话加回 compactionSummaryText ⇒ 用例 2 红；
 *  - 去掉「原文还在」这句 ⇒ 用例 3 红；
 *  - 把「约释放 X」估算从句加回任一支 ⇒ 对应精确串用例（CR-M1/M2/M4 等）红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import { compactionSummaryText, estimateSurfaceRelease, type ReportKind } from '../src/compaction-report.ts'

// 五元全档（TXN-16 勘误：injection-dedupe/in-place-slim 两枚此前不入循环面）。
const KINDS: ReportKind[] = ['tombstone-merge', 'factor-prune', 'factor-prose', 'injection-dedupe', 'in-place-slim']
const JARGON = ['§', '墓碑', 'surface', '原子', '0-LLM', 'sourceEventSeqs', 'tok ', '聚合占位', '协议组剪']

test('compactionSummaryText：五种事务均无内部术语', () => {
  for (const kind of KINDS) {
    const text = compactionSummaryText(kind, { count: 145, intervals: 31, releaseTokens: 327 })
    for (const word of JARGON) {
      assert.ok(!text.includes(word), `${kind} 文案出现内部术语「${word}」：${text}`)
    }
  }
})

test('compactionSummaryText：必带「原文还在、可找回」的安全感句', () => {
  for (const kind of KINDS) {
    const text = compactionSummaryText(kind, { count: 3, intervals: 2, releaseTokens: 12_000 })
    // in-place-slim 措辞变体=「完整内容仍在日志里」（头尾保留在原位，说「原文」反而失准）；
    // 找回承诺本体不变。
    assert.ok((text.includes('原文') || text.includes('完整内容')) && text.includes('找回'),
      `${kind} 缺少找回承诺：${text}`)
  }
})

test('estimateSurfaceRelease：CJK 内容不按 4 字/token 低估', async () => {
  const session = await mkSession('report-release')
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  const zh = '上下文压缩'.repeat(100) // 500 个汉字 ⇒ 1.7 口径 ≈ 295 tok；4 字口径只有 125
  const ev = session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: { source: { provider: 't', model: 't' }, content: [{ type: 'text', text: zh }] },
  } as never, { surfaceOp: 'append' })
  const tokens = estimateSurfaceRelease(session, [(ev as unknown as { seq: number }).seq])
  assert.ok(tokens > 250, `中文 500 字应估 >250 tok，实测 ${tokens}`)
})

// ── 手动份额回执（2026-12-07 裁定）：前导句逐字节 + 自动回执不受染指 ──────────────

test('CR-M1 手动 factor-prune 回执：份额前导 + 已剪 N/TOTAL', () => {
  const text = compactionSummaryText('factor-prune', { count: 7, intervals: 3, toolCalls: 3, toolCallsVisible: 7, releaseTokens: 4200, toolShare: 0.61 })
  assert.equal(text, '工具内容占比 61.0%（不低于 50%），已剪 3/7 次工具调用及其返回内容。原文仍在日志里，需要时可逐字找回。')
})

test('CR-M2 手动 factor-prose 回执：份额前导 + 上下文已摘要', () => {
  const text = compactionSummaryText('factor-prose', { count: 12, intervals: 1, releaseTokens: 31_000, toolShare: 0.408 })
  assert.equal(text, '工具内容占比 40.8%（低于 50%），上下文已摘要：浓缩 12 段早期对话。原文仍在日志里，需要时让模型用 search_history 按内容关键词逐字找回。')
})

test('CR-M3 比较词按原值判：49.6% 仍是「低于」、50.0% 归「不低于」（θ 边界同份额闸）', () => {
  const lead = (share: number) => compactionSummaryText('factor-prune', { count: 1, intervals: 1, toolCalls: 1, toolCallsVisible: 1, releaseTokens: 1, toolShare: share }).slice(0, 40)
  assert.ok(lead(0.496).includes('49.6%（低于 50%）'), '四舍五入成 50% 的原值不得渲染成「不低于」：' + lead(0.496))
  assert.ok(lead(0.5).includes('50.0%（不低于 50%）'), 'θ 边界 ≥ 归「不低于」（dispatch 份额闸同判据）：' + lead(0.5))
})

test('CR-M4 自动回执不带前导（前导闸门=toolShare；toolCallsVisible 单独在场不触发）', () => {
  assert.equal(
    compactionSummaryText('factor-prune', { count: 5, intervals: 2, toolCalls: 5, toolCallsVisible: 9, releaseTokens: 900 }),
    '已压缩 5 次工具调用及其返回内容。原文仍在日志里，需要时可逐字找回。',
  )
  const autoProse = compactionSummaryText('factor-prose', { count: 4, intervals: 1, releaseTokens: 800 })
  assert.ok(!autoProse.startsWith('工具内容占比'), '自动摘要句不得附会份额归因：' + autoProse)
})

// ── S8 批（R 批三，2026-12-09）：TXN-16 勘误补锁——五元 kind 中 injection-dedupe/
// in-place-slim 两枚回执精确串此前零锁（CR-M 系只覆 factor-prune/factor-prose）。

test('CR-S1 injection-dedupe 回执精确串（用户面只谈「重复的系统注入内容」，零 dedupe 黑话）', () => {
  assert.equal(
    compactionSummaryText('injection-dedupe', { count: 3, intervals: 3, releaseTokens: 900 }),
    '已清理 3 条重复的系统注入内容。原文仍在日志里，需要时可逐字找回。',
  )
})

test('CR-S2 in-place-slim 回执精确串：计数走 toolCalls 口径、缺省落 count；「头尾保留在原位」语义位不可漂', () => {
  assert.equal(
    compactionSummaryText('in-place-slim', { count: 2, intervals: 2, releaseTokens: 500 }),
    '已精简 2 条较长工具输出的中段（头尾保留在原位）。完整内容仍在日志里，需要时可逐字找回。',
  )
  assert.equal(
    compactionSummaryText('in-place-slim', { count: 2, intervals: 2, toolCalls: 5, releaseTokens: 500 }),
    '已精简 5 条较长工具输出的中段（头尾保留在原位）。完整内容仍在日志里，需要时可逐字找回。',
  )
})
