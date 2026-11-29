/**
 * 探针脚本（实施期实证，非门禁）：BasicCompactionEngine 能否在 testkit 挂载链上被
 * 脚本化工具轮的压力驱动到发射事务。
 *
 * 已知事实：Basic inject = ['llm','tokenMeter','sessions']；testkit 只挂
 * AgentLoop/AgentRegistry/FsLocal/LlmRuntime/NativeToolExecutor/PtcToolExecutor/
 * SessionProjectionRegistry/SessionStore/SystemPrompt/ToolRuntime/WorkingDirectory
 * ——**不含 tokenMeter** ⇒ 必须显式 ctx.plugin(TokenMeter)。
 *
 * 本脚本回答四件事：
 *  ① TokenMeter 在 testkit 之后挂载是否成立；
 *  ② Basic 的事务在脚本化 agent 轮压力下是否真实发射（start/summary/end）；
 *  ③ 压力读数来源：resolveModel 的 contextWindow / request/context 事件，哪个有效；
 *  ④ Basic summarize() 的 purpose 字符串（包装适配器按它分流）。
 */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { eventText, sessionEvents } from '../src/log-access.ts'

const WINDOW = 4000
const ANCHOR_INPUT_TOKENS = 2800
const TOOL_OUT_CHARS = 2200

class ProbeLlm extends LlmAdapter {
  mode: 'tool' | 'final' = 'tool'
  turn = 0
  readonly purposes: string[] = []

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const purpose = String((options as { purpose?: string }).purpose ?? 'agent')
    this.purposes.push(purpose)
    if (purpose !== 'agent' && purpose !== 'next-turn') {
      // 非代理主请求（摘要等辅助通路）：给最小合法摘要正文。
      const text = '## Primary Request and Intent\n- probe summary\n\n## Next Step\n- (none)'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 400 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (this.mode === 'final') {
      this.mode = 'tool'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'usage', usage: { inputTokens: ANCHOR_INPUT_TOKENS, outputTokens: 20, cacheReadTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const t = this.turn
    this.mode = 'final'
    const argsJson = JSON.stringify({ command: 'probe' + t + ' run', payload: 'group-' + t + '-out ' + 'w'.repeat(TOOL_OUT_CHARS) })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'running probe' + t }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'running probe' + t } }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 1, id: ('tc-' + t) as never, name: 'bash', argumentsDelta: argsJson }
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ('tc-' + t) as never, name: 'bash', arguments: argsJson } }
    yield { type: 'usage', usage: { inputTokens: ANCHOR_INPUT_TOKENS, outputTokens: 40, cacheReadTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }

  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: 'probe', context: { contextWindow: WINDOW } }
  }
}

async function main(): Promise<void> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'probe persona' } })
  ctx.tools.register(defineTool({
    name: 'bash',
    description: 'probe deterministic runner',
    parameters: {
      command: { type: 'string', description: 'command line' },
      payload: { type: 'string', description: 'deterministic output' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
    execute: async (args): Promise<string> => String((args as { payload?: string }).payload ?? ''),
  }))
  const adapter = new ProbeLlm()
  ;(ctx.get('llm') as unknown as { registerAdapter(p: string[], a: LlmAdapter): unknown }).registerAdapter(['a'], adapter)
  await ctx.plugin(TokenMeter)
  await ctx.plugin(BasicCompactionEngine, { thresholdRatio: 0.6, retainRatio: 0.2, headroomTokens: 256, maxTokens: 512 })
  const compaction = ctx.compaction as BasicCompactionEngine
  console.log('[probe] ctx.compaction =', compaction?.constructor?.name)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent: Agent = await harness.create(SessionId('probe-basic'), { provider: 'a', model: 'm' } as never)
  const session = agent.session

  const countEvents = (): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const e of sessionEvents(session) as unknown as { type: string }[]) out[e.type] = (out[e.type] ?? 0) + 1
    return out
  }
  const say = (text: string): void => {
    agent.send(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), 'next-turn', true)
  }

  for (let i = 1; i <= 6; i++) {
    adapter.turn = i
    adapter.mode = 'tool'
    say('probe task ' + i)
    await agent.whenIdle()
    const c = countEvents()
    const surfaceChars = [...session.surface.nodes].map(seq => eventText(session, seq)).join('').length
    console.log('[probe] turn', i, '· surface chars =', surfaceChars, '· compaction events =',
      JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k]) => k.startsWith('compaction')))))
  }

  console.log('[probe] purposes seen:', JSON.stringify([...new Set(adapter.purposes)]))

  // ── 诊断：手动触发一次 pressure，暴露真实测量值与错误 ──
  const header = session.requestHeader()
  console.log('[probe] requestHeader:', JSON.stringify(header?.config), 'maxTokens=', (header as { maxTokens?: number } | undefined)?.maxTokens)
  const meter = ctx.get('tokenMeter') as { measure: (s: unknown, h?: unknown) => { totalTokens: number } }
  const m = meter.measure(session, header)
  console.log('[probe] meter.measure:', JSON.stringify(m))
  try {
    const r = await (compaction as unknown as { compactIfNeeded: (a: Agent, t: string, s: AbortSignal) => Promise<unknown> })
      .compactIfNeeded(agent, 'pressure', new AbortController().signal)
    console.log('[probe] manual compactIfNeeded →', r === null ? 'null' : 'compacted')
  } catch (e) {
    console.log('[probe] manual compactIfNeeded threw:', (e as Error).message)
  }
  const c = countEvents()
  console.log('[probe] compaction events after manual:', JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k]) => k.startsWith('compaction')))))
  await ctx.fiber.dispose()
}

await main()
