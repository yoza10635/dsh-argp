/**
 * 世界指纹（A2）：把 ARGP 的 env 逃生口收成**一份可读的实际生效值**。
 *
 * 病灶：生产行为不是 config 的纯函数，而是 `f(config, env)`——5 枚 `ARGP_FACTOR_*`
 * （C10 夹剪 `clip`、§D 量化 `qscore`、T-3 焦点分级 `tier` 已随臂退役 2026-11-30；
 * `dispatch`/`dispatch_log` 已随 C1 退役批退场 2026-12-13）加 2 枚 peratom 调试开关散在
 * factor/engine、llm-adapter 里，
 * 生效时机还不一致（`slim`/`pressure`/`shadow` 是**构造期快照**，
 * 改 env 须重挂引擎；`egress`/peratom 调试是**每请求活读**）。
 * 排障时只看 profile 判断不出当前世界。
 *
 * 本模块**不新增 env、不改名**（老启动脚本/对照臂保持有效），只把既有 resolver
 * 的派生档聚合成 `/argp` 的一行指纹：`name=value@boot|live` + 显式 env 回显。
 * 派生档走 resolver 而非原始字面 ⇒ 显示的永远是引擎真正会用的值（非法值 =
 * 缺省档，而不是把 `ARGP_FACTOR_TIER=yes` 原样印出来骗人）。
 */
import { resolveEgress, resolvePressureTriggerEnabled, resolveShadowEnabled, resolveSlimMode } from './factor/engine.ts'
import { isSlimArrivedArmed } from './factor/slim-arrived-arm.ts'
import { resolvePeratomDebugDir, resolvePresetGuardEnabled } from './env-flags.ts'

/** 生效时机：boot = 构造期快照（改 env 须重挂引擎）；live = 每个请求/调用现读。 */
export type WorldTiming = 'boot' | 'live'

export interface WorldFact {
  name: string
  value: string
  timing: WorldTiming
}

export interface WorldFingerprint {
  /** 派生后的实际取值（不是原始 env 字面）。 */
  facts: WorldFact[]
  /** 显式设置过的 ARGP_FACTOR_* / ARGP_PERATOM_*（原样回显，便于对照启动脚本）。 */
  overrides: Array<{ key: string; value: string }>
}

/**
 * @param env - 环境变量源（测试注入；生产 = process.env）。
 * @param compactionThreshold - 设置页「压缩阈值」当前值（出口闸线的另一输入；
 *   >0 时压过 env 的缺省档，见 resolveEgress）。
 */
export function describeWorld(
  env: NodeJS.ProcessEnv = process.env,
  compactionThreshold = 0,
): WorldFingerprint {
  const egress = resolveEgress(env, compactionThreshold)
  const facts: WorldFact[] = [
    // dispatch 指纹行已随 C1 退役批（2.5.0）退场：接管是唯一世界，无档可显。
    {
      name: 'egress',
      value: !egress.enabled
        ? 'off'
        : egress.lineRatio !== null
          ? 'on(' + egress.lineRatio + ')'
          : (egress.lineMode === 'occupancy' ? 'on(occupancy)' : 'on(deliverable)'),
      timing: 'live',
    },
    // tiered 指纹行已随 T-3 焦点分级臂退役 2026-11-30（决策回放零分歧，排序恒 flat）。
    { name: 'slim', value: resolveSlimMode(env), timing: 'boot' },
    // FAC-50 行闸位（boot=行装配静态事实）：on=方案C（行挂载，一视同仁统一形）；
    // off=方案B（行 disabled/未装，落地剪退场）。与 slim=env 总闸两行正交对账。
    { name: 'slimRow', value: isSlimArrivedArmed() ? 'on' : 'off', timing: 'boot' },
    // qscore 指纹行已随 §D 量化臂退役 2026-11-30（三域 A/B 判负，缺省维持字典序）。
    { name: 'pressure', value: resolvePressureTriggerEnabled(env) ? 'on' : 'off', timing: 'boot' },
    { name: 'shadow', value: resolveShadowEnabled(env) ? 'on' : 'off', timing: 'boot' },
    // preset 冲突自检（boot 快照；env 侧关 ⇒ off）。原为裸读、不进指纹——收口后可见。
    { name: 'presetGuard', value: resolvePresetGuardEnabled(env) ? 'on' : 'off', timing: 'boot' },
    // peratom 调试（live）：非空即开启（既有判据，与其它开关的 =1 形态不同，不改）。
    { name: 'peratomDebug', value: resolvePeratomDebugDir(env) !== undefined ? 'on' : 'off', timing: 'live' },
  ]
  const overrides = Object.keys(env)
    .filter(key => (key.startsWith('ARGP_FACTOR_') || key.startsWith('ARGP_PERATOM_') || key === 'ARGP_PRESET_GUARD')
      && env[key] !== undefined && env[key] !== '')
    .sort()
    .map(key => ({ key, value: String(env[key]) }))
  return { facts, overrides }
}
