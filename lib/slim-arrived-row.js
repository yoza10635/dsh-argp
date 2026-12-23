import { armSlimArrived } from "./factor/slim-arrived-arm.js";
/** cordis 组件名 = 行 id（loader diagnostics 与 composition 树同名）。 */
export const name = 'argp-slim-arrived';
/** 挂载即武装（幂等、永不抛——日志失败不得破挂载）。 */
export function apply(ctx) {
    armSlimArrived();
    try {
        const log = ctx.logger?.('argp-slim/arrived');
        log?.info?.('[argp-slim/arrived] 落地剪行挂载（on=方案C 统一宿主形一视同仁；profile 行 disabled=方案B 落地退场）');
    }
    catch { /* 日志面失败不破装配 */ }
}
