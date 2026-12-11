#!/usr/bin/env node
/**
 * 死代码棘轮（测试体系审计 T5，2026-11-27）。
 *
 * 病灶：`noUnusedLocals/noUnusedParameters` 在常设 tsconfig 里是关的（一开即数十处
 * 历史告警，宿主 peer 类型下还误报），于是「新写的死 import / 死参数」没有任何门禁
 * 会拦。本脚本**临时**开着这两面旗跑一遍 tsc（build 作用域 = src），只数 unused 类
 * 错误码（TS6133/TS6192/TS6196/TS6198），基线 19 ⇒ 只许减不许增：新增一枚即红。
 * 清偿存量后可下调 `BASELINE`；降到 0 时请直接开常设旗并删本脚本。
 *
 * 基线 8⇒19（B2-1，2026-12-09）：hooks 挂载面拆出 `engine-mount.ts` 后，11 枚
 * 成员（pressureTriggerEnabled/overflowRetries/overflowAgents/compactRecoveryKind/
 * requestMaxTokens/incomingTokens/condenseGate/egressGate/noteCompactionEnd/
 * recordCacheSample/factorPressure）的唯一消费方经 `EngineHooksHost` 窄宿主调用
 * （`this as unknown as Host` 抄本），类内静态读消失——与存量里的 `session`/
 * `restoreUsageAnchor`/`shadowedSeqsOf`/`budgetRecallText` 同性质：跨模块 host-cast
 * 的 tsc 盲区，运行时消费方真实存在（engine-mount/session-lifecycle/recall 面），
 * 不是死代码。
 *
 * 基线 19⇒20（B2-3，2026-12-09）：计划接线面拆出 `engine-plan.ts` 后新增 1 枚
 * `compactByDispatch`——接管事务本尊迁出，类侧臂保留=窄 host 契约
 * `CompactPlanHost.compactByDispatch` 的落点（`compactIfNeededPlan` 调用点保持原
 * `this.compactByDispatch(…)` 形，dispatch-takeover 系实例 patch 钩的语义面），
 * 类内静态读消失入盲区，运行时消费方真实存在（engine-plan.ts:134 host 调用臂）。
 * 基线 20⇒2（契约锁批，2026-12-11）：Engine/FactorEngine 上 implements 全窄宿主契约，
 * 契约面成员 private→公共提升 45 枚（Engine 40 / FactorEngine 5）——上两段记载的
 * 「跨模块 host-cast 的 tsc 盲区」族整体消散（TS6133 只报私有成员；成员改由类声明处
 * 契约对账，不再落 unused）。
 *
 * 名册化（C1-1 批，2026-12-11；外部结构审计 P2）：计数基线有**置换漏洞**——清掉一枚
 * 存量的同时新增一枚，总数不变，「unused 只减不增」形同虚设。自此按成员对账：
 * 现项 ⊆ ROSTER 放行；名册外新增即便同时有存量下降也判红（堵置换）；现项少于名册
 * 照绿但显式提示删行（减得，记账须显式——同 import-graph 白名单死条目仅 WARN 的先例）。
 * 名册键 = `文件#符号`（行号会漂，不入键）；无符号的文件级告警（TS6192/6198 整文件/
 * 整参数类）以 `文件#错误码` 兜底键。清零终局不变：名册清空后开常设旗删脚本。
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 存量名册（替代计数基线 2）。两条目**不是** host-cast 盲区族——是真实死码候选，
 * 删除动公共形（导出函数形参面 / 导出接口泛型位），摘除或启用另批裁定；入册记裁定，
 * 不是永久豁免：清一枚删一行。
 */
const ROSTER = [
  'src/atomize.ts#host',                    // atomize(host, session)：本体内读走 session 面，GraphBuildHost 注入缝暂无消费
  'src/client/argp-config-controller.ts#T', // SettingsScopeLike<T>：泛型不出现在接口体（订阅/快照/写形全定形）
]

const r = spawnSync(process.execPath, [
  path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
  '-p', path.join(ROOT, 'tsconfig.build.json'),
  '--noEmit', '--noUnusedLocals', '--noUnusedParameters',
], { cwd: ROOT, encoding: 'utf8' })

const out = (r.stdout ?? '') + (r.stderr ?? '')
// 异常退出守卫（B2-3 批实锤）：tsc 子进程崩溃（如 segfault）时输出为空，
// 下方按 unused=0 假绿过门——无输出且非正常退出一律判红，不做默放过。
if (out.trim() === '' && (r.error || r.signal !== null || r.status !== 0)) {
  console.error(`tsc-ratchet: tsc 异常退出（status=${r.status} signal=${r.signal} error=${r.error?.message ?? 'n/a'}）且零输出 ⇒ 判门禁失效`)
  process.exit(1)
}
const unused = out.split(/\r?\n/).filter(l => /error TS(6133|6192|6196|6198)/.test(l))
const other = out.split(/\r?\n/).filter(l => l.includes('error TS') && !/error TS(6133|6192|6196|6198)/.test(l))

if (other.length > 0) {
  console.error(`tsc-ratchet: build 作用域出现非 unused 类错误 ${other.length} 条（先修编译，棘轮不谈）：`)
  for (const l of other.slice(0, 10)) console.error('  ' + l)
  process.exit(1)
}
// 名册对账（C1-1）：键=文件#符号；无符号者以 文件#错误码 兜底；整行做键=不认得的形，
// 除非有人显式把整行入册否则判红（宁可误报不可漏放）。
const keyOf = l => {
  const sym = /^(\S+?)\(\d+,\d+\): error TS\d+: '([^']+)'/.exec(l)
  if (sym) return `${sym[1]}#${sym[2]}`
  const fileCode = /^(\S+?)\(\d+,\d+\): error (TS\d+)/.exec(l)
  return fileCode ? `${fileCode[1]}#${fileCode[2]}` : l
}
const keys = unused.map(keyOf)
const addedLines = unused.filter(l => !ROSTER.includes(keyOf(l)))
if (addedLines.length > 0) {
  console.error(`tsc-ratchet: 名册外新增 ${addedLines.length} 枚判红（名册对账：新增即红，存量同批下降不豁免——计数置换洞已堵）。新增项：`)
  for (const l of addedLines.slice(0, 30)) console.error('  ' + l)
  process.exit(1)
}
const stale = ROSTER.filter(k => !keys.includes(k))
console.log(`tsc-ratchet: 名册对账 OK——现项 ${keys.length}／名册 ${ROSTER.length}`
  + (stale.length > 0
    ? `｜存量已清 ${stale.length} 枚：${stale.join('，')}——请从 ROSTER 删行（仅 WARN 不判红，同白名单死条目纪律）`
    : '（存量待清，名册外新增即红）'))
