import { armImagePrune } from "./factor/image-prune-arm.js";
/** cordis 组件名 = 行 id（loader diagnostics 与 composition 树同名）。 */
export const name = 'argp-image-prune';
/** 挂载即武装（幂等、永不抛——日志失败不得破挂载）。 */
export function apply(ctx) {
    armImagePrune();
    try {
        const log = ctx.logger?.('argp-image-prune');
        log?.info?.('[argp-image-prune] 图片剪行挂载（on=焦点外旧轮 tool-result 图块落地剪除+路径桩找回；行不在=附件硬保照旧）');
    }
    catch { /* 日志面失败不破装配 */ }
}
