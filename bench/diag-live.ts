/** 活体链路诊断：bootFlow 挂 B 臂 + live 端点，驱动前 2 轮，观察 stream 调用与事件形。
 *  用法：node --import ./scripts/ts-import-rewrite-loader.mjs bench/diag-live.ts [reasoningEffort|''] */
import { bootFlow } from './lib/runner.ts'
import { deriveProfile } from './lib/types.ts'
import { buildEvidenceChainTasks } from './suites/evidence-chain/tasks.ts'
import { sessionEvents } from '../src/log-access.ts'

const effortArg = process.argv[2] ?? 'low'
const profile = deriveProfile(16000, 8192, 1500)
const task = buildEvidenceChainTasks(1, 20261128, profile.windowTokens)[0]!
const live = { base: 'http://127.0.0.1:1234/v1', model: 'Qwen3.8-Flash-Next', temperature: 0, reasoningEffort: effortArg }
console.log('[diag] effort=' + JSON.stringify(effortArg))

const flow = await bootFlow(task, 'B', 'diag-live', { mode: 'live', profile, live })
const proto = flow.adapter as unknown as { stream: (o: unknown) => AsyncIterable<unknown> }
const orig = proto.stream.bind(flow.adapter)
// 注意必须 async 生成器：同步生成器没有 Symbol.asyncIterator，for-await 直接报
// dispatch(...)[Symbol.asyncIterator] is not a function——这是诊断桩自身的坑。
;(flow.adapter as unknown as Record<string, unknown>)['stream'] = async function* patched(options: unknown) {
  console.log('[diag] stream() purpose=' + JSON.stringify((options as { purpose?: string }).purpose))
  yield* orig(options)
}

for (const turn of task.turns.slice(0, 2)) {
  try {
    const answer = await flow.driveTurn(turn)
    console.log('[diag] turn done answerLen=' + String(answer.length) + ' head=' + JSON.stringify(answer.slice(0, 80)))
  } catch (error) {
    console.log('[diag] turn THREW: ' + (error as Error).message)
  }
  const events = sessionEvents(flow.session)
  console.log('[diag] events=' + String(events.length) + ' tailTypes=' + JSON.stringify(events.slice(-8).map(e => e.type)))
  console.log('[diag] adapterCalls=' + JSON.stringify(flow.adapter.calls))
  for (const e of events) {
    if (e.type === 'assistant/attempt') console.log('[diag] attempt data=' + JSON.stringify(e.data).slice(0, 600))
    if (e.type === 'turn/end') console.log('[diag] turnEnd data=' + JSON.stringify(e.data).slice(0, 400))
    if (e.type === 'step/end') console.log('[diag] stepEnd data=' + JSON.stringify(e.data).slice(0, 400))
  }
}
await flow.ctx.fiber.dispose()
