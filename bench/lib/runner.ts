/**
 * runner：bench 流程挂载与单 run 驱动（任务 × 臂 × 种子）。
 *
 * 轮驱动纪律：
 *  - 每个排定轮恰好 say 一次 ⇒ 排定轮 ↔ **append 形** user/message 事件一一对应
 *    （analyze 的边界口径；压缩墓碑 replace 也是 user/message 形态，不计入）。
 *  - 探针位置是任务编写时定死的排定轮位（设计锚定），runner 不做运行时条件触发。
 *  - smoke：全部轮的模型行为来自脚本化调用队列；live：prefix 轮脚本化（臂间逐字节同前缀），
 *    自由/探针/收尾轮委托真端点（前缀队列恰好耗尽——plannedScripted 校验）。
 */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { AgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { eventText, sessionEvents } from '../../src/log-access.ts'
import { BenchLlm } from './adapter.ts'
import { mountCompactionArm } from './arms.ts'
import type { Arm, BenchTask, DomainHandle, PressureProfile, RunRecord, ScheduledTurn, ScriptedCall } from './types.ts'

export interface RunOptions {
  mode: 'smoke' | 'live'
  profile: PressureProfile
  live?: { base: string; model: string; temperature: number; reasoningEffort: string; thinkingKwargs?: Record<string, unknown>; enforceWindow?: boolean }
}

export interface BenchFlow {
  ctx: Context
  agent: Agent
  session: Session
  adapter: BenchLlm
  domain: DomainHandle
  /** 驱动一个排定轮：say → whenIdle → 返回该轮收口助手文本。 */
  driveTurn(turn: ScheduledTurn): Promise<string>
}

function say(agent: Agent, text: string): void {
  agent.send(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), 'next-turn', true)
}

/** 轮内最后一条 assistant 文本（探针答案 = 该轮的收口发言；轮内工具步的文本不算）。 */
function lastAssistantText(session: Session, fromSeq: number): string {
  const events = sessionEvents(session)
  let last = -1
  for (let seq = fromSeq; seq < events.length; seq++) {
    if (events[seq]!.type === 'assistant/message') last = seq
  }
  return last < 0 ? '' : eventText(session, last)
}

/** 挂载一条 bench 流程（不驱动轮次）——runOne 与冒烟锁共用。调用方负责 dispose。 */
export async function bootFlow(task: BenchTask, arm: Arm, tag: string, opts: RunOptions): Promise<BenchFlow> {
  const ctx = new Context()
  // BENCH_DEBUG_LOGGER=1：把引擎日志挂上控制台（竞品臂装配/运行诊断用；正常批不开——
  // 引擎经 ctx.logger?.info/warn 的输出在无 logger 的 bench ctx 上是静默的）。
  if (process.env.BENCH_DEBUG_LOGGER === '1') {
    ;(ctx as unknown as { logger: unknown }).logger = console
  }
  // 底座 = 官方极简 preset（`sdk-minimal` bundle，dsh 0.2.2-rc.3）的 agent 核心行，进程内复刻：
  //  - system-prompt 逐字段同款（includeHarnessIdentity:false / includeRuntimeContext:false /
  //    personaPrefix = DSH_SYSTEM_PROMPT 缺省 persona）——模型可见面的 preset 形；
  //  - token-meter 是 preset 显式行：四臂全挂（D 也不例外——生产上 dsh-argp 与之共存）。
  //  testkit 提供其余 agent 核心（llm/session/projection/tools/executor/agent/fs/
  //  working-directory），与 preset 行集一致。进程面行（JSONL 持久化 / checkpoint-policy /
  //  pty / sandbox / jobs / mcp-resources / image-offload / session-title / llm-retry）不进
  //  bench：会话内存态、域工具替代 shell、无图片无 MCP——模型可见面零差异（§8 记录）。
  await mountAgentLoopTestDependencies(ctx, {
    systemPrompt: {
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: 'You are a helpful software engineer assistant.',
    },
  })
  await ctx.plugin(TokenMeter)
  const domain = task.createDomain()
  for (const tool of domain.tools) ctx.tools.register(tool as never)

  const allCalls: ScriptedCall[] = task.turns.flatMap(t => t.calls ?? [])
  const scripted = opts.mode === 'smoke'
    ? allCalls
    : task.turns.filter(t => t.kind === 'prefix').flatMap(t => t.calls ?? [])
  const adapter = new BenchLlm(scripted, opts.mode === 'live' ? (opts.live ?? null) : null, opts.profile.windowTokens)
  ;(ctx.get('llm') as unknown as { registerAdapter(p: string[], a: unknown): unknown }).registerAdapter(['a'], adapter)

  const mount = await mountCompactionArm(ctx, arm, opts.profile)
  const harness: AgentLoopTestHarness = await mountAgentLoopTestHarness(ctx)
  // 推理档位进 agent options：走路由配置 → D 的散文浓缩摘要请求同 effort（前缀缓存对齐），
  // 活体自由段模型也按同档思考。'off'/'' 不进 agent options（off 的关闭动作在端点模板参数侧）。
  const effort = opts.live?.reasoningEffort ?? ''
  const agent = await harness.create(
    SessionId(tag),
    { provider: 'a', model: 'm', maxTokens: opts.profile.maxTokens,
      ...(effort !== '' && effort !== 'off' ? { reasoningEffort: effort } : {}) } as never,
  )
  mount.afterAgent?.(agent)

  return {
    ctx, agent, session: agent.session, adapter, domain,
    driveTurn: async (turn: ScheduledTurn): Promise<string> => {
      const seqBefore = sessionEvents(agent.session).length
      // 逐轮绑定脚本化调用——跨轮 FIFO 会被活体轮偷走下一轮的脚本字节（16K 撞墙设计
      // 首跑实锤：探针答案变成下一轮的脚本收尾文本）。**模式判定在此**：smoke 全轮
      // 脚本化；live 仅 prefix 轮（T14 等体积载体）脚本化，probe/free/wrap 轮注入空
      // 数组 ⇒ 委托真端点——否则探针拿到的是 smoke 罐头答案（served!=planned 会揪出）。
      adapter.setPendingTurn(opts.mode === 'smoke' || turn.kind === 'prefix' ? (turn.calls ?? []) : [])
      say(agent, turn.userText)
      await agent.whenIdle()
      return lastAssistantText(agent.session, seqBefore)
    },
  }
}

export async function runOne(task: BenchTask, arm: Arm, seed: number, opts: RunOptions): Promise<RunRecord> {
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const runId = task.id + '_' + arm + '_s' + String(seed)
  const record: RunRecord = {
    runId, task: task.id, arm, seed,
    mode: opts.mode, startedAt, durationMs: 0,
    profileMeta: { windowTokens: opts.profile.windowTokens, maxTokens: opts.profile.maxTokens, retainTokens: opts.profile.retainTokens },
    // 缺省开翻转批：缺省面=arrived（随引擎缺省），off 面显式 `off|0`（arms.ts 同映射）。
    argpSlim: arm === 'D'
      ? (process.env.BENCH_ARGP_SLIM === 'off' || process.env.BENCH_ARGP_SLIM === '0' ? 'off' : 'arrived')
      : null,
    liveMeta: opts.live === undefined ? null : { temperature: opts.live.temperature, reasoningEffort: opts.live.reasoningEffort, model: opts.live.model, enforceWindow: opts.live.enforceWindow },
    probeAnswers: [], domainFinal: null, events: [], llmCalls: [], engineErrors: [],
  }

  const flow = await bootFlow(task, arm, 'bench-' + task.id + '-' + arm, opts)
  try {
    for (const turn of task.turns) {
      const answer = await flow.driveTurn(turn)
      if (turn.probe !== undefined) {
        record.probeAnswers.push({ probeId: turn.probe.id, form: turn.probe.form, text: answer })
      }
    }

    // 活体模式的前缀消费核对：prefix 脚本化调用必须恰好在此耗尽（多排少排都是计划 bug）。
    // 竞品臂例外：weave 压缩后轮内续推等引擎行为会改变前缀轮步数，「恰好耗尽」只对四
    // 校准臂成立——竞品的漂移量记协变量（record.prefixDrift），不失败。
    if (opts.mode === 'live' && flow.adapter.servedScripted !== flow.adapter.plannedScripted) {
      const drift = flow.adapter.servedScripted - flow.adapter.plannedScripted
      if (arm === 'W' || arm === 'LC' || arm === 'ACP') {
        record.prefixDrift = drift
      } else {
        record.error = 'scripted prefix consumed ' + String(flow.adapter.servedScripted)
          + ' != planned ' + String(flow.adapter.plannedScripted) + '（前缀轮几何漂移）'
      }
    }

    record.domainFinal = flow.domain.snapshot()
    record.events = flow.session.snapshotEvents() as unknown[]
    record.llmCalls = flow.adapter.calls
  } catch (error) {
    record.error = (error as Error).message
  } finally {
    record.durationMs = Date.now() - started
    await flow.ctx.fiber.dispose()
  }
  return record
}
