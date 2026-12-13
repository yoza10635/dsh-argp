/**
 * wire 层 `argp` 字面零漂移负锁（B2-1 随批，CFG-23 L1 改名的对冲面）。
 *
 * L1 内部命名从 Engine 化（类名/新拆文件去 argp 前缀）**不得**外溢到 wire：
 *   L2 env `ARGP_*` 键名册、L3 事件名 `plugin:argp/` 与 `'argp-'` compactionId 活判别式、
 *   L4 命令名/状态版本。改名手术改的是组合根内部口径，这些是用户可感契约——
 *   本锁把三面的字面名册钉死，漂移必须先过名册更新（漂移即红，红对名册）。
 *   WL1 compactionId 出身前缀判别式（生成缝行为锁，审计 P2「锁行为不锁实现」）；
 *   WL2 env 键字面名册；WL3 类名双名同值。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isForeignCompactionId } from '../src/preset-guard.ts'
import { newArgpCompactionId } from '../src/prune-tx.ts'
import { THINKING_HIDE_EVENT } from '../src/thinking-hide.ts'
import { Engine, ArgpEngine } from '../src/argp-engine.ts'
import * as pkg from '../src/index.ts'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

function srcTexts(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const f of readdirSync(SRC)) {
    const p = path.join(SRC, f)
    if (statSync(p).isDirectory()) {
      for (const g of readdirSync(p)) {
        if (g.endsWith('.ts')) out.push([f + '/' + g, readFileSync(path.join(p, g), 'utf8')])
      }
    } else if (f.endsWith('.ts')) out.push([f, readFileSync(p, 'utf8')])
  }
  return out
}

test('WL1 compactionId 出身前缀判别式零漂移：argp- 自家、无串外来、非串不判（生成缝行为锁）', () => {
  // 活判别式语义锁（preset-guard v2 级②的证据面）：
  assert.equal(isForeignCompactionId('argp-graph-9b2c…'), false)
  assert.equal(isForeignCompactionId('argp-x'), false)
  assert.equal(isForeignCompactionId('cordis-summary-1'), true)
  assert.equal(isForeignCompactionId(''), false, '空串不构成证据')
  assert.equal(isForeignCompactionId(undefined), false)
  assert.equal(isForeignCompactionId(42), false)
  // 生成面行为锁（审计 P2「锁实现而非行为」修复：旧形 includes 锁 prune-tx/preset-guard
  // 源码字面——每次内部重命名收一枚固定过路费）。生成缝 newArgpCompactionId 是
  // prune-tx/slim-emit 共用的单一事实源：wire 前缀漂出 ⇒ 老会话档案的外来判定全体翻面
  // ⇒ 前缀断言即红；randomUUID 唯一性=两笔事务不共 id；判别式行为=自家产物全体判自家。
  // 前缀不可改纪律（历史 wire 兼容，勿随 2.1.0 类名重构）载于生成缝 docblock。
  const ids = Array.from({ length: 64 }, () => newArgpCompactionId())
  assert.ok(ids.every(id => id.startsWith('argp-graph-')), "生成面前缀恒为 'argp-graph-'（历史 wire 前缀）")
  assert.equal(new Set(ids).size, 64, 'randomUUID 唯一性（撞车⇒两笔事务共一 id，收益归因翻错）')
  assert.ok(ids.every(id => isForeignCompactionId(id) === false), '自家生成必须判自家（判别式行为面）')
})

test('WL2 env 键 ARGP_* 字面名册零漂移（L2 配置面：改名不外溢）', () => {
  const found = new Set<string>()
  for (const [, text] of srcTexts()) {
    for (const m of text.matchAll(/ARGP_[A-Z0-9_]+/g)) found.add(m[0])
  }
  // 名册 buckets：①活读 env 键（env-flags/env-world/factor-engine 消费）；②退役臂 env 名
  // （告警宽容读与历史文案引用——C1 退役批后 DISPATCH/DISPATCH_LOG 即此类：解析器已删，
  // token 在 src 只存在于退役注文案，照 CLIP/QSCORE/TIER 先例继续在册）；
  // ③前缀拼接片段与常量标识符（非 env 键，如实入册）。
  // env 面冻结税（治理 §B 流程纪律）：新增/退役一枚 ⇒ 名册更新必须随决策行同批。
  assert.deepEqual([...found].sort(), [
    'ARGP_COMMAND_DESCRIPTION', 'ARGP_COMMAND_NAME', 'ARGP_COMPACTION_ID_PREFIX',
    'ARGP_FACTOR_', 'ARGP_FACTOR_CLIP', 'ARGP_FACTOR_DISPATCH', 'ARGP_FACTOR_DISPATCH_LOG',
    'ARGP_FACTOR_EGRESS', 'ARGP_FACTOR_PRESSURE', 'ARGP_FACTOR_QSCORE', 'ARGP_FACTOR_SHADOW',
    'ARGP_FACTOR_SHADOW_LOG', 'ARGP_FACTOR_SLIM', 'ARGP_FACTOR_TIER',
    'ARGP_PERATOM_', 'ARGP_PERATOM_A2_DEBUG', 'ARGP_PERATOM_A2_DEBUG_FULL',
    'ARGP_PRESET_GUARD', 'ARGP_STATUS_VERSION',
  ])
})

test('WL3 L1 改名双名同值：Engine=ArgpEngine=ArgpGraphEngine=default（包出口面）', () => {
  assert.equal(ArgpEngine, Engine, '旧名别名必须同值（值+类型同绑）')
  assert.equal(pkg.Engine, Engine)
  assert.equal(pkg.ArgpEngine, Engine)
  assert.equal(pkg.ArgpGraphEngine, Engine, '2.1.0 graph 退役别名链不得断（宽容读先例）')
  assert.equal(pkg.default, Engine)
  assert.equal(ArgpEngine.Config, Engine.Config, 'static Config 随名迁移无损（宿主 settings 扫描面）')
  assert.deepEqual(Engine.inject, ['tools'])
  assert.equal(THINKING_HIDE_EVENT, 'plugin:argp/thinking-hide', 'L3 事件名零漂移（log marker 类型名）')
})
