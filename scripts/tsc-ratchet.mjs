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
 * 剩余 2 枚与本批无关，属存量。
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = 2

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
if (unused.length > BASELINE) {
  console.error(`tsc-ratchet: unused 告警 ${unused.length} > 基线 ${BASELINE}（只许减不许增）。新增项：`)
  for (const l of unused.slice(0, 30)) console.error('  ' + l)
  process.exit(1)
}
console.log(`tsc-ratchet: unused ${unused.length} / 基线 ${BASELINE}（存量待清，新增即红）`)
