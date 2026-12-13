/** 标定诊断：读最新 runs.jsonl，打印每轮面的字符量、累计估算 tok、压缩事务落点。 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { foldSurface } from '@deepseek-ai/dsh-session-store'

const dir = readdirSync(join('bench', 'out')).sort().at(-1)
if (dir === undefined) throw new Error('no runs')
const file = join('bench', 'out', String(dir), 'runs.jsonl')
const lines = readFileSync(file, 'utf8').split('\n').filter(l => l.trim() !== '')

function blocksText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const b of content as Record<string, unknown>[]) {
    if (typeof b?.['text'] === 'string') out += b['text']
    else if (b?.['type'] === 'tool-result') {
      const inner = b['content']
      if (Array.isArray(inner)) for (const t of inner as Record<string, unknown>[]) {
        if (typeof t?.['text'] === 'string') out += t['text']
      }
    }
  }
  return out
}

const wantArm = process.argv[2] ?? 'D'
for (const line of lines) {
  const rec = JSON.parse(line) as { record: { runId: string; arm: string; events: Record<string, unknown>[] } }
  if (rec.record.arm !== wantArm) continue
  const events = rec.record.events
  let userTurn = 0
  console.log('== ' + rec.record.runId + ' ==')
  for (let seq = 0; seq < events.length; seq++) {
    const e = events[seq] as { type: string; data?: Record<string, unknown>; surfaceOp?: unknown }
    if (e['type'] === 'user/message' && (e['surfaceOp'] === undefined || e['surfaceOp'] === 'append')) {
      userTurn += 1
      const prefix = (events.slice(0, seq + 1) as unknown as never[])
      const nodes = foldSurface(prefix).nodes as number[]
      let chars = 0
      for (const n of nodes) {
        const ev = events[n] as { type: string; data?: Record<string, unknown> }
        if (ev === undefined) continue
        const type = String(ev['type'])
        if (type === 'user/message' || type === 'developer/message' || type === 'system/message') chars += blocksText(ev['data']?.['content']).length
        else if (type === 'assistant/message' || type === 'tool/result') {
          const msg = ev['data']?.['message'] as Record<string, unknown> | undefined
          chars += msg === undefined ? 0 : blocksText(msg['content']).length
        }
      }
      console.log('T' + String(userTurn).padStart(2) + ' boundary seq=' + String(seq) + ' surface=' + String(nodes.length) + ' nodes ' + String(chars) + ' chars ≈' + String(Math.round(chars / 3.5)) + ' tok')
    }
    if (e['type'] === 'compaction/end') console.log('  ↳ compaction/end @seq=' + String(seq) + ' (T' + String(userTurn) + ')')
    if (e['type'] === 'compaction/summary') {
      const s = (e['data'] as Record<string, unknown> | undefined)?.['summary'] as Record<string, unknown>[] | undefined
      const text = Array.isArray(s) ? s.map(b => String(b?.['text'] ?? '')).join('') : ''
      console.log('  ↳ compaction/summary @seq=' + String(seq) + ' shadowed=' + String((e['data'] as Record<string, unknown> | undefined)?.['shadowedTokenCount']) + ' tok · text[0..60]=' + JSON.stringify(text.slice(0, 60)))
    }
  }
}
