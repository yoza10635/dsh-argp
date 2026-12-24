/**
 * `argp-image-prune` 行组件（image-prune 设计稿 §7；形制逐字循 argp-slim-arrived）。
 *
 * 语义=**注册级开关**（图片剪姿势总闸）：
 *  - 行挂载 = 开：压缩事务内焦点外旧轮 tool-result 的 image 块以只读路径桩替换
 *    （找回=search 桩 ⇒ read_image），面事实视图（surfaceTagsBySeq）同步武装，
 *    图剪后原子文字面可随组剪离场；
 *  - 行不在/`disabled: true` = 关（**灰度期出厂缺省**：bundle patch 不含本行）：
 *    附件硬保绝对、视图恒等别名、user 图仍走摘要。
 * env>行>缺省的层级在 c3 接线时落定（现行消费面只有本臂旗标）。
 *
 * 缝形=叶子旗标（factor/image-prune-arm.ts），不走 DI 注入——行与引擎的唯一耦合
 * 是 boot 期一次性旗标。子路径行永不是 client 行（1.10.1 教训），客户端半由裸
 * 包名行承载零扰动。行无 config：只带开关不带参数。
 */
import type { Context } from '@deepseek-ai/cordis'
import { armImagePrune } from './factor/image-prune-arm.ts'

/** cordis 组件名 = 行 id（loader diagnostics 与 composition 树同名）。 */
export const name = 'argp-image-prune'

/** 挂载即武装（幂等、永不抛——日志失败不得破挂载）。 */
export function apply(ctx: Context): void {
  armImagePrune()
  try {
    const log = (ctx as unknown as { logger?: (s: string) => { info?: (m: string) => void } }).logger?.('argp-image-prune')
    log?.info?.('[argp-image-prune] 图片剪行挂载（on=焦点外旧轮 tool-result 图块落地剪除+路径桩找回；行不在=附件硬保照旧）')
  } catch { /* 日志面失败不破装配 */ }
}
