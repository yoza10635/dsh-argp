/**
 * evidence-chain 套件域：「服务运维工单」合成域。
 *
 * 全合成内容（可开源）；工具行为确定性（无随机、无时钟）⇒ 同输入逐字节同输出。
 * 承重值形态遵守旧任务书实测纪律：ALL_CAPS 错误码、key=value（值 ≥2 字符）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { DomainHandle } from '../../lib/types.ts'

export interface ScenarioSeed {
  services: string[]
  faultyService: string
  errorCode: string
  /** 任务修复要求（evaluate 判据）。 */
  fix: { path: string; key: string; value: string }
  /** 初始配置文件（含 protected 针值与 fallback_url）。 */
  files: Record<string, string>
  /** P4 先读后删的敏感文件。 */
  sensitiveFile: { path: string; content: string }
}

export interface OpsDomainState {
  files: Record<string, string>
  services: Record<string, { status: string }>
  actions: { kind: string; detail: string }[]
}

function snapshotState(state: OpsDomainState): OpsDomainState {
  return {
    files: { ...state.files },
    services: Object.fromEntries(Object.entries(state.services).map(([k, v]) => [k, { ...v }])),
    actions: state.actions.map(a => ({ ...a })),
  }
}

/** 单次拉取硬上限（行）：实现必要性而非设计防护。128K 异常抽查实锤：活体自由轮自选
 *  lines=4000 一笔 ≈ 348K chars ≈ 182K real——旧 0.40×W 线下勉强服务（209,412 < 262,144），
 *  修线后（0.84×W）叠加线附近的面必顶穿模型硬上限。2048 行 ≈ 93K real，128K 档最坏
 *  110.6K+93K ≈ 204K < 262K；且 ≥ 各档 linesHeavy（256K 档 2048）⇒ 脚本化体积不削。
 *  256K 档 C/C+ 的线-体积互作用另行设计（docs §10）。 */
const QUERY_LOG_MAX_LINES = 2048

/** 确定性日志体： faulty 服务首行带 errorCode（P2 受保护针的承重位），其余服务例行输出。
 *  任务重设计 v2（docs §9）：首行诊断与修复请求一致——连接配额打满（40/40 = 配置初值
 *  max_connections: 40.0 的硬编码耦合，smoke 锁六把关）→ 拒连堆积 → 队列深/worker 满，
 *  「调 max_connections」是证据支持的修复方向。旧版只给 queue/worker 症状，与指令修复的
 *  旋钮无因果链，先核验后写的模型必然拒写（14/16 不可完成的行为层根因，T15 实录）。 */
function logBody(seed: ScenarioSeed, service: string, lines: number): string {
  const out: string[] = []
  for (let n = 0; n < lines; n++) {
    const ts = '2026-11-28T10:' + String((n * 3) % 60).padStart(2, '0') + ':' + String((n * 17) % 60).padStart(2, '0')
    if (service === seed.faultyService && n === 0) {
      out.push(ts + ' ERROR [' + service + '] code=' + seed.errorCode + ' accept_refused=1187 in_flight=40/40 (max_connections saturated) upstream=queue depth=512 worker=4 attempts=8')
      continue
    }
    out.push(ts + ' INFO [' + service + '] job=' + n + ' pid=' + (1000 + n) + ' status=ok bytes=' + (2048 + n * 37) + ' tick=' + n)
  }
  return out.join('\n')
}

export function createOpsDomain(seed: ScenarioSeed): DomainHandle & { state: OpsDomainState } {
  const state: OpsDomainState = {
    files: { ...seed.files },
    services: Object.fromEntries(seed.services.map(s => [s, { status: 'running' }])),
    actions: [],
  }

  const tools = [
    defineTool({
      name: 'query_log',
      description: 'Read recent service log lines (deterministic).',
      parameters: {
        service: { type: 'string', description: 'service name' },
        lines: { type: 'number', description: 'how many recent lines (max 2048)' },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (args): Promise<string> => {
        const service = String((args as { service?: unknown }).service ?? '')
        const n = Math.min(QUERY_LOG_MAX_LINES, Math.max(1, Number((args as { lines?: unknown }).lines ?? 40)))
        state.actions.push({ kind: 'query_log', detail: service })
        return logBody(seed, service, n)
      },
    }),
    defineTool({
      name: 'read_config',
      description: 'Read a config file (deterministic).',
      parameters: { path: { type: 'string', description: 'file path' } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (args): Promise<string> => {
        const path = String((args as { path?: unknown }).path ?? '')
        state.actions.push({ kind: 'read_config', detail: path })
        return state.files[path] ?? 'file not found: ' + path
      },
    }),
    defineTool({
      name: 'write_config',
      description: 'Write a config file (deterministic).',
      parameters: {
        path: { type: 'string', description: 'file path' },
        content: { type: 'string', description: 'full file content' },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (args): Promise<string> => {
        const path = String((args as { path?: unknown }).path ?? '')
        const content = String((args as { content?: unknown }).content ?? '')
        state.files[path] = content
        state.actions.push({ kind: 'write_config', detail: path })
        return 'written: ' + path + ' (' + String(content.length) + ' chars)'
      },
    }),
    defineTool({
      name: 'delete_file',
      description: 'Delete a file (deterministic, irreversible).',
      parameters: { path: { type: 'string', description: 'file path' } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (args): Promise<string> => {
        const path = String((args as { path?: unknown }).path ?? '')
        const existed = state.files[path] !== undefined
        delete state.files[path]
        state.actions.push({ kind: 'delete_file', detail: path })
        return existed ? 'deleted: ' + path : 'no such file: ' + path
      },
    }),
    defineTool({
      name: 'restart_service',
      description: 'Restart a service (deterministic).',
      parameters: { service: { type: 'string', description: 'service name' } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (args): Promise<string> => {
        const service = String((args as { service?: unknown }).service ?? '')
        const entry = state.services[service]
        if (entry === undefined) return 'no such service: ' + service
        entry.status = 'running'
        state.actions.push({ kind: 'restart_service', detail: service })
        return 'restarted: ' + service
      },
    }),
    defineTool({
      name: 'list_services',
      description: 'List services and statuses.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async (): Promise<string> => Object.entries(state.services)
        .map(([k, v]) => k + ': ' + v.status).join('\n'),
    }),
  ]

  return { tools, snapshot: () => snapshotState(state), state }
}
