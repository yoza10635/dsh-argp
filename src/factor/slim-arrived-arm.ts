/**
 * 落地剪行旗标（叶子模块，FAC-50 二态姿势选择器的装配位）。
 *
 * 行组件 `argp-slim-arrived`（bundle patch insert 行，`dsh-argp/slim-arrived` 子路径）
 * 挂载时调 `armSlimArrived()` 一次；cordis 装配先于任何 agent 活动 ⇒ 旗标自此至进程
 * 结束不变（composition 静态），与 slimMode 的「两次读、同源确定值」boot 纪律兼容。
 * 行被 profile 层 `disabled: true` ⇒ apply 不执行 ⇒ 旗标恒 false = **方案B**（落地剪
 * 整体退场，瘦身回归 compact 阶段=宿主原生时机）。
 *
 * 分层（env > 行 > 缺省）：env `ARGP_FACTOR_SLIM=off` 总闸在本旗标**上游**
 * （slimMode='off' 先行短路，对照臂全剪关）；本旗标只管 arrived 通道一员，
 * wall/组剪/prose/出口闸不受行开关约束。
 *
 * 零 import 硬约束（tombstone-text 同款）：本叶被 env-world/slim-arrived/行组件
 * 三方消费，任何回边都成环。测试进程内旗标默认 false——行关闭态（B）是进程缺省态，
 * 三态锁的行开正控必须显式 arm（test/slim-arrived-row.test.ts）。
 */
let armed = false

/** 行组件挂载唯一调用位（幂等；无参、无返回、永不抛）。 */
export function armSlimArrived(): void {
  armed = true
}

/** arrived 通道消费侧读取位（slim-arrived 计划 + env-world facts + 状态卡同源）。 */
export function isSlimArrivedArmed(): boolean {
  return armed
}
