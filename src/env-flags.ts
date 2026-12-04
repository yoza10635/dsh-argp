/**
 * ARGP env 逃生口的**叶子 resolver**（零 src 依赖，避免与 `env-world` / `factor/engine` 成环）。
 *
 * 存在理由：`describeWorld`（`env-world.ts`）要成为 env 的唯一真相源，消费点就必须
 * 全部经 resolver 而不是裸读 `process.env`——否则指纹显示的档位与引擎实际用的档位
 * 可能不同源。此前三处裸读（`ARGP_PRESET_GUARD` / `ARGP_PERATOM_A2_DEBUG{,_FULL}`）
 * 就是这样漏出指纹面的。
 *
 * 本模块**不新增 env、不改名、不改生效时机**（老启动脚本与对照臂保持有效），只把
 * 既有裸读判据搬成可被 `describeWorld` 复用的纯函数。
 */

/**
 * preset 冲突自检开关（构造期快照）。
 * `config.presetGuard === false` 或本 resolver 返 false ⇒ 关侧（保留旧的仅可见性告警）。
 * 缺省 true。
 */
export function resolvePresetGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ARGP_PRESET_GUARD'] !== 'off' && env['ARGP_PRESET_GUARD'] !== '0'
}

/**
 * A-2 落地期诊断的落盘目录（每请求活读；`llm-adapter` 消费）。
 * 未设/空串 ⇒ undefined（不落盘）。注意：非空即开启，与其它开关的 `=1` 形态不同——
 * 这是既有判据，**不改**（改了会让存量调试脚本静默失效）。
 */
export function resolvePeratomDebugDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = env['ARGP_PERATOM_A2_DEBUG']
  return dir !== undefined && dir !== '' ? dir : undefined
}

/**
 * 是否把**完整** wire（未经脱敏）落盘。缺省 false = 只写脱敏摘要
 * （消息数 / 每条 role+长度 / 整段 sha256）。数据责任见 SECURITY.md「已知限制」。
 */
export function resolvePeratomDebugFull(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ARGP_PERATOM_A2_DEBUG_FULL'] === '1'
}
