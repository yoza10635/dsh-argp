/**
 * spike/33 —— image-prune 设计稿 C2 定向实验（审阅裁定 2026-12-24）。
 *
 * 问题：组剪 attachment 硬保护旗（engine.ts:705）的取证是**面驱动**还是**日志驱动**？
 * 若日志驱动，图剪（surface replace：image→路径桩）后原事件仍带图块，hard 照旧卡位，
 * 组剪永不接管该原子文字面——设计稿 C2「零改码自动让位」证伪。
 *
 * 实验（三拍）：
 *   ① 处理组基线：旧轮含 image 块 tool/result ⇒ compactIfNeeded 预期 null（硬保在场）；
 *   ② 对照组：同料无 image ⇒ compactIfNeeded 预期**非 null**（证明夹具本身可剪，
 *      基线之 null 归因于附件而非夹具）；
 *   ③ 处理组复刻图剪：对含图 R 原位 replace（图→桩文本，形 = slim 发射段
 *      surfaceOp replace + sourceEventSeqs）⇒ 重放 compactIfNeeded：
 *        非 null ⇒ 旗翻、组剪接管 ⇒ C2 成立；
 *        仍 null ⇒ 日志驱动 ⇒ C2 死，事实门须拆面/日志两线。
 * 附带输出：tagRsFromLog 事实面（原 seq 与克隆 seq 的 hasAttachment）、shadowed 集、
 * 终态面文本（桩行/原文/墓碑的在场形况——顺带回答「克隆吃不吃事实」）。
 */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { mkSession } from '../test/helpers/mk-session.ts'
import { ArgpEngine } from '../src/argp-engine.ts'
import { eventText, resolveRootSeqs, sessionEvents } from '../src/log-access.ts'
import { sessionCwdFromEvents, tagRsFromLog } from '../src/factor/factor-atoms.ts'

type Ev = { seq: number; type: string; data?: Record<string, unknown> }
interface FactorInternals {
  bindSession(s: Session): void
  factor: { compactIfNeeded(s: Session, n: number): unknown; shadowedSeqs(s: Session): Set<number> }
}

async function boot(): Promise<FactorInternals> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'c2 spike' } })
  await ctx.plugin(ArgpEngine, { engine: 'factor', windowTokens: 100, retainTokens: 50 } as never)
  return ctx.compaction as unknown as FactorInternals
}

function toolResult(callId: string, turn: number, text: string, extra: readonly unknown[] = []): unknown {
  return {
    turn, step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text }, ...extra], isError: false }],
      source: { kind: 'tool', callId }, id: 'm_' + callId,
    },
  }
}

/** 老轮（含图或不含）+ 焦点轮：同料双会话只差 image 块一枚。 */
async function buildSession(id: string, withImage: boolean): Promise<Session> {
  const session = await mkSession(id)
  session.append('system/message', { content: 'persona' } as never, { surfaceOp: 'append' })
  session.append('user/message', {
    ...createUserMessage({ content: [{ type: 'text', text: '任务 ' .repeat(300) }], source: { kind: 'user' } }), turn: 1,
  } as never, { surfaceOp: 'append' })
  session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing read' },
        { type: 'tool-call', id: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/img.ts' }) } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/img.ts' }) } as never)
  session.append('tool/result', toolResult('c1', 1, 'IMG R payload '.repeat(600),
    withImage ? [{ type: 'image' } as never] : []) as never, { surfaceOp: 'append' })
  // 焦点轮（turn 2）：不该被剪的一方
  session.append('assistant/message', {
    stream: [], turn: 2, step: 1,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'focus' },
        { type: 'tool-call', id: 'c2', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/focus.ts' }) } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 2, callId: 'c2', name: 'read', arguments: JSON.stringify({ file_path: 'C:/Proj/focus.ts' }) } as never)
  session.append('tool/result', toolResult('c2', 2, 'FOCUS CONTENT') as never, { surfaceOp: 'append' })
  return session
}

const surfaceOf = (s: Session): Ev[] => {
  const evs = sessionEvents(s) as unknown as Ev[]
  return [...s.surface.nodes].map(n => evs[n as number] as Ev)
}

async function main(): Promise<void> {
  // ── ② 对照组：无图，夹具必须可剪 ─────────────────────────────────
  const ctrl = await boot()
  const sCtrl = await buildSession('c2-ctrl', false)
  ctrl.bindSession(sCtrl)
  const rCtrl = ctrl.factor.compactIfNeeded(sCtrl, 100_000)
  console.log('[对照] 无图基线 compactIfNeeded ⇒', rCtrl === null ? 'null —— 夹具不可剪，实验作废！' : '出剪 ⇒ 夹具可剪（基线之 null 归因附件）')

  // ── ① 处理组基线：含图必须 null ──────────────────────────────────
  const f = await boot()
  const s = await buildSession('c2-img', true)
  f.bindSession(s)
  const r0 = f.factor.compactIfNeeded(s, 100_000)
  console.log('[基线] 含图 compactIfNeeded ⇒', r0 === null ? 'null ⇒ 硬保在场（预期）' : '出剪 —— 硬保没拦住，前提不成立！')
  if (rCtrl !== null && r0 !== null) return
  if (rCtrl === null) return

  // ── ③ 复刻图剪：含图 R 原位 replace（图→路径桩文本） ─────────────
  const rSeq = surfaceOf(s).find(e => e.type === 'tool/result')?.seq
  if (rSeq === undefined) { console.log('找不到 tool/result seq'); return }
  const STUB = 'IMG R payload [image pruned by dsh-argp, view it again with read_image("C:/x/01c8.png") rather than rerun the tool call]'
  s.append('tool/result', {
    turn: 1, step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: 'c1', content: [{ type: 'text', text: STUB }], isError: false }],
      source: { kind: 'tool', callId: 'c1' }, id: 'm_c1',
    },
  } as never, { surfaceOp: { op: 'replace', startSeq: rSeq as never, endSeq: rSeq as never }, sourceEventSeqs: [rSeq as never] } as never)

  const evs = sessionEvents(s) as unknown as Ev[]
  const cwd = sessionCwdFromEvents(evs as never) ?? ''
  const tags = tagRsFromLog(evs as never, cwd, (seq: number) => resolveRootSeqs(evs as never, seq))
  const shadowed = f.factor.shadowedSeqs(s)
  console.log('[事实] shadowed =', JSON.stringify([...shadowed]))
  console.log('[事实] 面 R 节点 =', surfaceOf(s).filter(e => e.type === 'tool/result').map(e => e.seq).join(','))
  for (const [seq, v] of tags) {
    console.log(`[事实] seq=${seq} tool=${v.tool} hasAttachment=${v.hasAttachment} chars=${v.tags.sizeChars} shadowed=${shadowed.has(seq)}`)
  }

  const r1 = f.factor.compactIfNeeded(s, 100_000)
  console.log('[判决] replace 后重放 compactIfNeeded ⇒', r1 === null
    ? '仍 null ⇒ 日志驱动，C2 证伪（事实门须拆面/日志两线）'
    : '出剪 ⇒ 旗翻、组剪接管，C2 成立')
  console.log('[终态面]')
  for (const e of surfaceOf(s)) console.log(`  ${e.seq}:${e.type}: ${String(eventText(s, e.seq)).slice(0, 70).replaceAll('\n', ' ')}`)
}

main().catch(e => { console.error(e); process.exit(1) })
