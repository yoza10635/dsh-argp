/** 出口闸诊断：bootFlow 挂 D 臂（smoke 全脚本化），逐轮打印引擎内部闸状态。
 *  用法：node --import ./scripts/ts-import-rewrite-loader.mjs bench/diag-gate.ts [windowTokens] */
import { bootFlow } from './lib/runner.ts'
import { deriveProfile } from './lib/types.ts'
import { buildEvidenceChainTasks } from './suites/evidence-chain/tasks.ts'
import { sessionEvents } from '../src/log-access.ts'

const W = Number(process.argv[2] ?? '131072')
const profile = deriveProfile(W, 8192, 1500)
const task = buildEvidenceChainTasks(1, 20261128, profile.windowTokens)[0]!
const flow = await bootFlow(task, 'D', 'diag-gate', { mode: 'smoke', profile })

const engine = flow.ctx.get('compaction') as unknown as {
  stateOf?: (s: unknown) => { lastRealPromptTokens: number; lastRealAnchorSeq: number; resolvedWindowTokens?: number }
  declaredContextWindows?: WeakMap<object, number>
  records?: unknown[]
}
const session = flow.agent.session
console.log('[diag-gate] profile line=' + String(profile.egressLineTokens) + ' threshold=' + String(profile.engineCompactionThreshold) + ' (line 单位=真实 token，§8-13①)')

for (const turn of task.turns) {
  await flow.driveTurn(turn)
  const st = engine.stateOf?.(session)
  const declared = engine.declaredContextWindows?.get(session as object)
  const recs = (engine.records ?? []) as { trigger?: string; kind?: string; seq?: number; shadowedTokenCount?: number }[]
  const events = sessionEvents(session)
  let tx = 0
  for (const e of events) if (e.type === 'compaction/end' && e.data?.error === undefined) tx++
  console.log('[diag-gate] turn done: anchor=' + String(st?.lastRealPromptTokens ?? '?') + '@' + String(st?.lastRealAnchorSeq ?? '?')
    + ' declared=' + String(declared ?? '?')
    + ' tx=' + String(tx)
    + ' lastRec=' + (recs.length > 0 ? JSON.stringify(recs[recs.length - 1]).slice(0, 160) : 'none'))
}
await flow.ctx.fiber.dispose()
