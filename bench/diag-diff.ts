/** 标定诊断 2：S4 重放分叉点定位 + S2 grep 通道直查。 */
import { runOne, bootFlow } from './lib/runner.ts'
import { deriveProfile } from './lib/types.ts'
import { buildEvidenceChainTasks } from './suites/evidence-chain/tasks.ts'
import { sessionEvents } from '../src/log-access.ts'

interface EventLike {
  type: string
  data?: Record<string, unknown>
}

const TASK = buildEvidenceChainTasks(1, 20261128)[0]!
const OPTS = { mode: 'smoke' as const, profile: deriveProfile(10000, 1024, 1200) }
const strip = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === 'id' || k === 'compactionId' || k === 'time') ? undefined : x))

// ── S4：两遍 D 的首个分叉 ──
{
  const a = strip((await runOne(TASK, 'D', 1, OPTS)).events)
  const b = strip((await runOne(TASK, 'D', 1, OPTS)).events)
  const sa = JSON.stringify(a)
  const sb = JSON.stringify(b)
  let i = 0
  while (i < Math.min(sa.length, sb.length) && sa[i] === sb[i]) i++
  console.log('[diff] len', sa.length, sb.length, 'first diff @', i)
  console.log('[diff] A …' + sa.slice(Math.max(0, i - 100), i + 200))
  console.log('[diff] B …' + sb.slice(Math.max(0, i - 100), i + 200))
}

// ── S2：C+ 的 grep 直查 ──
{
  const flow = await bootFlow(TASK, 'C+', 'diag-cplus', OPTS)
  try {
    const errorCode = TASK.needles.protectedTools[0]!.value
    for (const turn of TASK.turns.filter(t => t.kind === 'prefix')) await flow.driveTurn(turn)
    const events = sessionEvents(flow.session) as unknown as EventLike[]
    const holders = []
    for (let seq = 0; seq < events.length; seq++) {
      const e = events[seq] as EventLike
      if (e.type === 'tool/result') {
        const msg = (e.data as Record<string, unknown> | undefined)?.['message'] as Record<string, unknown> | undefined
        const content = msg?.['content'] as Record<string, unknown>[] | undefined
        const text = Array.isArray(content) ? content.map(t => String(t?.['text'] ?? '')).join('') : ''
        if (text.includes(errorCode)) holders.push(seq)
      }
    }
    console.log('[grep] errorCode 持有事件 seq:', JSON.stringify(holders), '· 总事件数', String(events.length))
    console.log('[grep] compaction/summary 数:', String(events.filter(e => e.type === 'compaction/summary').length))
    // 直接调工具执行体（绕 execTool 的批量形适配，先看逻辑本身）
    const surfaceText = [...flow.session.surface.nodes].map(seq => {
      const e = events[seq] as EventLike
      if (e === undefined) return ''
      const msg = (e.data as Record<string, unknown> | undefined)?.['message'] as Record<string, unknown> | undefined
      const content = (e.data as Record<string, unknown> | undefined)?.['content'] ?? msg?.['content']
      return Array.isArray(content) ? (content as Record<string, unknown>[]).map(t => String(t?.['text'] ?? '')).join('') : ''
    }).join('\n')
    console.log('[grep] surface 含 errorCode:', String(surfaceText.includes(errorCode)))
    // 直接调 grep 工具执行体（绕 execTool 适配层，先验逻辑本身）
    const { makeLogGrepTool } = await import('./lib/arms.ts')
    const tool = makeLogGrepTool(() => flow.session, 4000) as unknown as { execute: (args: Record<string, unknown>) => Promise<string> }
    const out = await tool.execute({ keyword: errorCode })
    console.log('[grep] direct execute len=', String(out.length), '· 含 errorCode:', String(out.includes(errorCode)))
    console.log('[grep] direct output head:', out.slice(0, 200))
  } finally {
    await flow.ctx.fiber.dispose()
  }
}
process.exit(0)
