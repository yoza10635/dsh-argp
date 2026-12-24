/**
 * 图片剪行旗标（叶子模块，image-prune 设计稿 §7 缺省先关的装配位）。
 *
 * 行组件 `argp-image-prune`（`dsh-argp/image-prune` 子路径）挂载时调
 * `armImagePrune()` 一次；cordis 装配先于任何 agent 活动 ⇒ 旗标至进程结束不变。
 * **灰度期发布形=bundle patch 不含本行**（行未挂载=关）；启用=path profile 层
 * insert 本行（bundle 侧无同名 id，无 duplicate 风险；翻批收口时 bundle insert，
 * 届时先行者的 profile insert 需撤——duplicate loader entry 教训见 patch 头注）。
 *
 * 臂管辖面（关=一切照旧字节）：
 *  - observe 面事实视图（engine.ts surfaceTagsBySeq）：关=恒等别名 ledgerTagsBySeq
 *    （含宿主 pruner 切片的混合引擎余面零漂移——切片克隆 root∉shadowed，无条件
 *    构视图会让组剪今日就吃进占位符，行关态红线）；
 *  - image-prune 剪枝步（c4）与 D1 barrier 拆族（c4）；
 *  - 找回面 B/C 标签臂与投影（c3，行关=词表无 attachment 键天然静默）。
 * 账本冷重放纯折根并集（五轮 P0-①）**不受本臂约束**——它是对现行行为的恒等修复
 * （现行全部剪枝形 shadowed 恒含根，折根并集为严格超集且新增恰仅图剪形）。
 *
 * 零 import 硬约束（slim-arrived-arm 同款）：测试进程内缺省 false=行关态，
 * 行开正控必须显式 arm。
 */
let armed = false

/** 行组件挂载唯一调用位（幂等；无参、无返回、永不抛）。 */
export function armImagePrune(): void {
  armed = true
}

/** 消费侧读取位（observe 视图构造 + c3/c4 各闸同源）。 */
export function isImagePruneArmed(): boolean {
  return armed
}
