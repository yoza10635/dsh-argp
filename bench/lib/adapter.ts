/**
 * bench 适配器：脚本化调用队列 + （可选）真端点委托。
 *
 * 分流规则：
 *  - purpose === 'agent'：队列非空 ⇒ 按序消费脚本化字节（臂间逐字节同前缀的来源）；
 *    队列耗尽 ⇒ 有真端点则委托（活体自由段），无端点则 throw（runner 计划 bug，不静默）。
 *  - purpose !== 'agent'（压缩摘要等辅助通路）：有真端点委托真模型（C/C+/D 的摘要都走这）；
 *    否则发最小合法检查点（smoke 只测机制不测摘要质量）。
 *
 * 活体委托形抄 integration-live 的 LiveHttpLlm：OpenAI 兼容 /chat/completions、
 * `serializeWireMessages`、developer→system（本机 Qwen 模板只认 system 打头）、
 * usage 拆「未命中/命中」两列。声明窗恒为压力剖面窗——四臂同一声明窗的来源。
 */
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm/brand'
import { serializeWireMessages } from '../../src/llm/llm-adapter.ts'
import { estimateTokens } from './token-estimate.ts'
import type { ScriptedCall } from './types.ts'

export interface BenchLlmCall {
  purpose: string
  kind: 'scripted' | 'live'
  ms: number
  prompt: number
  cached: number
  completion: number
  /** 思考体量观测（2026-11-30，仅 live）：端点独立思考通道的体量——不存内容只存体量。
   *  出处 = ev-4 s1 空正文步核实：finish=stop 而 content:[]，端点双通道探针实锤
   *  reasoning_content/reasoning_tokens 独立于可见正文（docs §10 已知边界「思考黑洞」）。
   *  黑洞步 = live agent 调用且 reasoningChars>0 而可见正文与 tool_calls 全空；
   *  completion 含思考 token（端点按输出价计费），故成本账本本就不失真，此列补的是
   *  行为可辨性——空正文步从「疑似卡死」一眼分为「思考耗尽自愿停」。
   *  旧批次记录无此字段（undefined），与 0（真无思考）不可混读，跨批比较以本批为准。 */
  reasoningChars?: number
  reasoningTokens?: number
}

export interface LiveEndpoint {
  base: string
  model: string
  temperature: number
  /** 推理档位：'' = 不发送 reasoning_effort（'off' 语义走 thinkingKwargs）；其余原样透传。 */
  reasoningEffort: string
  /** 端点侧模板参数直通（如 Qwen 系的 {"enable_thinking":false}），逐字并入 payload。 */
  thinkingKwargs?: Record<string, unknown>
  /** 忠实窗口仿真（用户 400 语义 2026-11-28，BENCH_ENFORCE_WINDOW=1 开启）：prompt 超
   *  声明窗的请求不发出，直接按端点 400 形抛错——生产语义下端点按声明窗服务，Basic
   *  无先剪后发闸的过窗暴露面（摘要失败/step 死）如实显性化。缺省关 = 端点以物理上限
   *  吸收 + 报告过窗列披露（§8-13/§10 两口径并存的裁决未定前，两语义都可跑可比）。
   *  预估口径 = 消息内容（套件实测密度）+ tools schema JSON——不含 JSON 转义开销，
   *  边界 ±2% 级误差；实测过窗请求超线 4-12%，不受估计余量影响。 */
  enforceWindow?: boolean
}

const SCRIPTED_CHECKPOINT = '## Primary Request and Intent\n- bench scripted checkpoint\n\n## Pending Jobs\n- (none)\n\n## Current Work\n- scripted\n\n## Next Step\n- (none)'

/** 端点预检（2026-11-28，代理 1234 /v1/models 声明的 reasoning_efforts）。llm 服务的
 *  resolveCallWithInfo 对 reasoningEffort 做能力校验——resolveModel 不声明 reasoning
 *  元数据时，effort≠'' 一律 UNSUPPORTED_REASONING_EFFORT（agent-loop 只容忍 NO_ADAPTER，
 *  step 在 buildRequest 之前静默死掉：无 request/header、无消息入账、无适配器调用）。
 *  不设 defaultEffort：'off' 语义（不发 reasoning_effort）不得被适配器默认值暗中改写。 */
const REASONING_EFFORTS = [
  { id: 'none', name: 'none' },
  { id: 'minimal', name: 'minimal' },
  { id: 'low', name: 'low' },
  { id: 'medium', name: 'medium' },
  { id: 'xhigh', name: 'xhigh' },
] as const

/** dsh ToolSchema（flat：name/description/parameters）→ OpenAI wire tools。
 *  不下发 tools 的后果（16K 活体校准实锤）：模型全程零真工具调用，检索意图以
 *  `<tool_call>` XML 文本写在 assistant 正文里——检索通道与域工具结构性失活。 */
function wireTools(options: GenerateOptions): unknown[] | undefined {
  const tools = (options as { tools?: unknown }).tools
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map(t => {
    const schema = t as Record<string, unknown>
    return {
      type: 'function',
      function: { name: schema['name'], description: schema['description'], parameters: schema['parameters'] },
    }
  })
}

export class BenchLlm extends LlmAdapter {
  /** 当前轮的脚本化调用（driveTurn 逐轮注入）。**不得用跨轮 FIFO**：活体轮（探针/自由）
   *  会把下一轮 prefix 的脚本字节偷走——探针答案变成下一轮的脚本收尾文本，且
   *  served==planned 核对此失明（16K 撞墙设计首跑实锤：四臂 P1 答案逐字节相同）。 */
  private pending: readonly ScriptedCall[] = []
  private readonly live: LiveEndpoint | null
  private readonly windowTokens: number
  private readonly plannedCount: number
  readonly calls: BenchLlmCall[] = []
  private agentCalls = 0

  constructor(scripted: readonly ScriptedCall[], live: LiveEndpoint | null, windowTokens: number) {
    super()
    this.pending = []
    this.live = live
    this.windowTokens = windowTokens
    this.plannedCount = scripted.length
  }

  /** 注入当前驱动轮的脚本化调用（活体轮传空数组 ⇒ 该轮委托真端点）。 */
  setPendingTurn(calls: readonly ScriptedCall[]): void {
    this.pending = calls
  }

  /** 计划脚本化调用总长（活体模式 runner 用它核对前缀恰好耗尽）。 */
  get plannedScripted(): number {
    return this.plannedCount
  }
  get servedScripted(): number {
    return this.agentCalls
  }

  /** 脚本化 usage 的真实感口径：按当前装配体估算 prompt tokens（随历史增长）。
   *  估算系数经端点受控标定（token-estimate.ts：套件混合 0.6506 tok/char，除数 1.5371）——
   *  旧 chars/3.5 把真实压力低估 ~2×，128K 档 D 的 anchored 测量与端点真实 usage
   *  脱节（摘要/agent 请求顶到模型硬上限）。真模型的 usage 本来就随 prompt 涨，这里照做。 */
  private estimatePromptTokens(options: GenerateOptions): number {
    const messages = (options as { messages?: Message[] }).messages ?? []
    let tokens = 0
    for (const m of messages) {
      const content = (m as { content?: unknown }).content
      if (typeof content === 'string') tokens += estimateTokens(content)
      else if (Array.isArray(content)) {
        for (const b of content as Record<string, unknown>[]) {
          if (typeof b?.['text'] === 'string') tokens += estimateTokens(b['text'])
          else if (b?.['type'] === 'tool-call') tokens += estimateTokens(String(b['arguments'] ?? ''))
          else if (b?.['type'] === 'tool-result') {
            const inner = b['content']
            if (Array.isArray(inner)) for (const t of inner as Record<string, unknown>[]) {
              if (typeof t?.['text'] === 'string') tokens += estimateTokens(t['text'])
            }
          }
        }
      }
    }
    return Math.max(200, tokens)
  }

  private async *serveScripted(call: ScriptedCall, options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.agentCalls += 1
    this.calls.push({ purpose: 'agent', kind: 'scripted', ms: 0, prompt: 0, cached: 0, completion: 0 })
    if (call.kind === 'final') {
      const text = call.text ?? 'bench scripted final'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      if (text !== '') yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield {
        type: 'usage',
        usage: { inputTokens: call.inputTokens ?? this.estimatePromptTokens(options), outputTokens: call.outputTokens ?? 20, cacheReadTokens: 0 },
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const argsJson = JSON.stringify(call.toolArgs ?? {})
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: call.text ?? 'running ' + String(call.toolName) }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: call.text ?? 'running ' + String(call.toolName) } }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 1, id: ('tc-' + this.agentCalls) as never, name: String(call.toolName), argumentsDelta: argsJson }
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ('tc-' + this.agentCalls) as never, name: String(call.toolName), arguments: argsJson } }
    yield {
      type: 'usage',
      usage: { inputTokens: call.inputTokens ?? this.estimatePromptTokens(options), outputTokens: call.outputTokens ?? 40, cacheReadTokens: 0 },
    }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }

  private async *serveLive(options: GenerateOptions, purpose: string): AsyncIterable<StreamChunk> {
    const live = this.live
    if (live === null) {
      throw new Error('bench-adapter: scripted queue exhausted and no live endpoint configured (mode=smoke 意味着任务计划漏排了脚本化调用)')
    }
    // 本机端点（Qwen 模板）只认 role:'system' 打头；生产 vLLM build 用 'developer'。
    const wire = serializeWireMessages(options.messages as readonly Message[])
      .map(m => (m['role'] === 'developer' ? { ...m, role: 'system' } : m))
    const started = Date.now()
    const tools = wireTools(options)
    // 忠实窗口仿真：发请求前按套件实测密度预估 prompt（消息内容 + tools schema），
    // 超声明窗即 400——与端点拒超限同形（HTTP 400 + error body），摘要事务记 compaction
    // error、agent step 静默死，与生产语义一致。
    if (live.enforceWindow === true) {
      const estPrompt = this.estimatePromptTokens(options)
        + (tools !== undefined ? estimateTokens(JSON.stringify(tools)) : 0)
      if (estPrompt > this.windowTokens) {
        throw new Error('bench live llm HTTP 400 (window enforcement): estimated prompt '
          + String(estPrompt) + ' > declared window ' + String(this.windowTokens)
          + ' (purpose=' + purpose + ')')
      }
    }
    const payload: Record<string, unknown> = {
      model: live.model,
      messages: wire,
      temperature: live.temperature,
      ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(live.reasoningEffort !== '' ? { reasoning_effort: live.reasoningEffort } : {}),
      ...(live.thinkingKwargs ?? {}),
      stream: false,
    }
    // 单调用硬超时：卡死的端点让 run 记失败而非挂死整个批次（128K prefill 实测 ~45s，
    // 600s 上限留足慢速余量）。
    const signals: AbortSignal[] = [AbortSignal.timeout(600_000)]
    const upstream = (options as { signal?: AbortSignal }).signal
    if (upstream !== undefined) signals.push(upstream)
    const res = await fetch(live.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.any(signals),
    })
    const body = await res.json() as {
      choices?: { message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[]
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } }
    }
    if (!res.ok) throw new Error('bench live llm HTTP ' + res.status + ': ' + JSON.stringify(body).slice(0, 500))
    const message = body.choices?.[0]?.message
    const text = message?.content ?? ''
    // tool_calls 回灌（端点预检实锤：代理对工具请求回 content:null + tool_calls——只产
    // text 块会让活体工具循环结构性失活，C+/D 的检索通道与域工具全部哑火）。
    const wireCalls = message?.tool_calls ?? []
    const prompt = body.usage?.prompt_tokens ?? 0
    const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0
    const completion = body.usage?.completion_tokens ?? 0
    // 思考体量（观测面，不进任何口径列）：正文之外端点还回 reasoning_content 通道，
    // 黑洞步在此留体量证据；两通道命名按端点版本并存，先取 OpenAI 兼容形再取变体形。
    const reasoningText = message?.reasoning_content ?? message?.reasoning ?? ''
    const reasoningTokens = body.usage?.completion_tokens_details?.reasoning_tokens
    this.calls.push({
      purpose, kind: 'live', ms: Date.now() - started, prompt, cached, completion,
      ...(reasoningText !== '' ? { reasoningChars: reasoningText.length } : {}),
      ...(reasoningTokens !== undefined && reasoningTokens > 0 ? { reasoningTokens } : {}),
    })
    let index = 0
    if (text !== '') {
      yield { type: 'block-start', index, blockType: 'text' }
      yield { type: 'text-delta', index, text }
      yield { type: 'block-end', index, block: { type: 'text', text } }
      index += 1
    }
    for (const call of wireCalls) {
      const name = String(call.function?.name ?? '')
      const args = String(call.function?.arguments ?? '{}')
      const id = String(call.id ?? 'tc-live-' + String(index)) as never
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } }
      index += 1
    }
    if (body.usage !== undefined) {
      // dsh-llm 契约：inputTokens 是未命中部分，命中单列（两者互斥）。
      yield { type: 'usage', usage: { inputTokens: Math.max(0, prompt - cached), outputTokens: completion, cacheReadTokens: cached } }
    }
    yield { type: 'finish', reason: { kind: wireCalls.length > 0 ? 'tool-calls' : 'stop' } }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const purpose = String((options as { purpose?: string }).purpose ?? 'agent')
    if (purpose !== 'agent') {
      if (this.live !== null) {
        yield* this.serveLive(options, purpose)
        return
      }
      // smoke：辅助通路给最小合法检查点（本层不测摘要质量，只测它不炸链）。
      // outputTokens 按真实摘要输出预算公式取值——压缩比仪表的分母不能是假值
      // （旧 50 tok 假分母把 smoke 比率污染成 900:1 量级的 artifact）。
      this.calls.push({ purpose, kind: 'scripted', ms: 0, prompt: 0, cached: 0, completion: 0 })
      const budgetOut = Math.max(1024, Math.min(20480, Math.round(0.2 * this.windowTokens - 512)))
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: SCRIPTED_CHECKPOINT }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: SCRIPTED_CHECKPOINT } }
      yield { type: 'usage', usage: { inputTokens: 500, outputTokens: budgetOut, cacheReadTokens: 400 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const next = this.pending[0]
    if (next !== undefined) {
      this.pending = this.pending.slice(1)
      yield* this.serveScripted(next, options)
      return
    }
    yield* this.serveLive(options, purpose)
  }

  override async resolveModel(provider: string, model: string) {
    return {
      provider,
      id: model,
      name: 'bench',
      context: { contextWindow: this.windowTokens },
      reasoning: { efforts: REASONING_EFFORTS.map(e => ({ id: ReasoningEffortId(e.id), name: e.name })) },
    }
  }
}
