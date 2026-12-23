/**
 * `argp-slim-arrived` 行组件（FAC-50 二态姿势选择器的装配实体，2026-12-23）。
 *
 * bundle cordis.patch.yml 的 insert 段带本行（`name: dsh-argp/slim-arrived` 子路径，
 * 形制先例=dsh-builtin-browser 的 browser/browser-electron/tool-browser 三真行）。
 * 语义=**注册级开关**：
 *  - 行在（出厂缺省）= **方案C**：落地剪武装——统一宿主形 8192/4096/1024、
 *    一视同仁落地照剪（唯一保留闸=召回族例外）；
 *  - profile 层 `- id: argp-slim-arrived` + `disabled: true` = **方案B**：apply 不
 *    执行 ⇒ 旗标恒 false ⇒ 落地剪整体退场，瘦身全部回归 compact 阶段（宿主原生
 *    时机）；wall/组剪/prose/出口闸不受影响。
 * env `ARGP_FACTOR_SLIM=off` 是更上游的总闸（对照臂全剪关），层级 env > 行 > 缺省。
 *
 * 缝形=叶子旗标（factor/slim-arrived-arm.ts），不走 DI 注入——不赌引擎组件的
 * cordis 命名，行与引擎的唯一耦合是那枚 boot 期一次性旗标。
 * 本行是子路径行（client 扫描按裸包名行解析 `dsh.client`，1.10.1 教训；子路径行
 * 「permanently not a client row」，客户端半零扰动）。行无 config：只带开关
 * 不带参数（阈值面固化在 constants，「老键宽容告警」退役纪律不倒退）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { armSlimArrived } from './factor/slim-arrived-arm.ts'

/** cordis 组件名 = 行 id（loader diagnostics 与 composition 树同名）。 */
export const name = 'argp-slim-arrived'

/** 挂载即武装（幂等、永不抛——日志失败不得破挂载）。 */
export function apply(ctx: Context): void {
  armSlimArrived()
  try {
    const log = (ctx as unknown as { logger?: (s: string) => { info?: (m: string) => void } }).logger?.('argp-slim/arrived')
    log?.info?.('[argp-slim/arrived] 落地剪行挂载（on=方案C 统一宿主形一视同仁；profile 行 disabled=方案B 落地退场）')
  } catch { /* 日志面失败不破装配 */ }
}
