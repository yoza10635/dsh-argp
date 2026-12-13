/**
 * activePresetOf 真实现读面行为锁（2.5.0 刀⑥投影读面迁移：registry.stateOf @deprecated
 * ⇒ getProjections 窄选读）。
 *
 * 既有 preset 让位锁全部只桩 internals.activePresetOf（logic-locks L6/EG-7 系）——真实现
 * 此前零锁。本锁经 prototype 直调实现（this 面只触 this.ctx.get），覆盖读面全体状态：
 * 服务缺失 / 旧形（无 getProjections，弃用面 stateOf 零触碰）/ 读抛 / key 未注册 /
 * 注册值 string·null 透传 / 停摆 meta.error fail-open / keys 窄选形与 session 透传。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Session } from '@deepseek-ai/dsh-session'
import { ArgpEngine } from '../src/argp-engine.ts'

interface Snap { values: Record<string, unknown>, meta: Record<string, { error?: boolean } | undefined> }
type Reg = {
  getProjections?: (session: Session, keys?: readonly string[]) => Snap
  stateOf?: (session: Session, key: string) => unknown
}

const SESSION = { id: 'active-preset-read-lock' } as unknown as Session

function readWith(reg: Reg | undefined): string | null | undefined {
  const engineLike = {
    ctx: { get: (name: string): unknown => (name === 'sessionProjections' ? reg : undefined) },
  } as unknown as ArgpEngine
  return ArgpEngine.prototype.activePresetOf.call(engineLike, SESSION)
}

test('activePresetOf: 读面缺失全降级——服务缺/旧形无 getProjections/读抛 ⇒ undefined', () => {
  assert.equal(readWith(undefined), undefined, '服务缺失（headless/CLI 同形：get miss）')
  // 旧形：只有 @deprecated stateOf——0.3.0-rc.1 宿主对每 key 首读打一条弃用 warn，
  // 迁移后该面一字不触（不触发宿主告警即本刀的用户可感面）。
  let deprecatedTouched = false
  const legacy: Reg = { stateOf: (): unknown => { deprecatedTouched = true; return 'should-not-be-read' } }
  assert.equal(readWith(legacy), undefined, '无 getProjections ⇒ undefined（不回退弃用面）')
  assert.equal(deprecatedTouched, false, 'deprecated stateOf 面迁移后零触碰')
  const boom: Reg = { getProjections: (): Snap => { throw new Error('fold boom') } }
  assert.equal(readWith(boom), undefined, '读抛 ⇒ fail-open（三态不变）')
})

test('activePresetOf: 三态语义冻结——未注册 ⇒ undefined、string/null 透传', () => {
  assert.equal(readWith({ getProjections: () => ({ values: {}, meta: {} }) }), undefined,
    'agentPreset key 未注册（无 web-app preset 概念）')
  assert.equal(readWith({ getProjections: () => ({ values: { agentPreset: 'web-default' }, meta: { agentPreset: { error: false } } }) }),
    'web-default', '注册值原样透传')
  assert.equal(readWith({ getProjections: () => ({ values: { agentPreset: null }, meta: { agentPreset: { error: false } } }) }),
    null, '非 preset 流程创建 ⇒ null（不让位）')
})

test('activePresetOf: 停摆 unit fail-open + keys 窄选读与 session 透传', () => {
  // transition throw 停摆：values 留前缀态——显式不作数，与服务缺失同臂（2.5.0 裁定）。
  const stopped: Reg = { getProjections: () => ({ values: { agentPreset: 'minimal' }, meta: { agentPreset: { error: true } } }) }
  assert.equal(readWith(stopped), undefined, 'meta.error ⇒ undefined（前缀态不作数，让位判定不触发）')
  const recorded: Array<{ session: unknown, keys?: readonly string[] }> = []
  const spy: Reg = {
    getProjections: (s: Session, keys?: readonly string[]): Snap => {
      recorded.push({ session: s, keys })
      return { values: { agentPreset: 'standard' }, meta: {} }
    },
  }
  const engineLike = {
    ctx: { get: (name: string): unknown => (name === 'sessionProjections' ? spy : undefined) },
  } as unknown as ArgpEngine
  assert.equal(ArgpEngine.prototype.activePresetOf.call(engineLike, SESSION), 'standard',
    'meta 无该 key 停摆记录 ⇒ 值照常透传')
  assert.equal(recorded.length, 1, '读恰一次')
  assert.equal(recorded[0]!.session, SESSION, 'session 原样透传')
  assert.deepEqual(recorded[0]!.keys, ['agentPreset'], '窄选读（不折全量 units）')
})
