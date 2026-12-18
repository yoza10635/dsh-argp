/**
 * 工作集族工具名单（叶子模块，零依赖）——**落地层豁免 + 墙时机夹剪**的唯一事实源。
 *
 * 判据不是工具名本身而是「结果的下一手用途」：
 *  - **工作集族**（本名册）：结果内容是下一步动作的操作数（read 读出后要 edit 精确匹配、
 *    grep 命中列表是下一步读哪的选择依据、write/edit 回执虽小但语义同族）⇒
 *    落地层不瘦（pre-step 即落即桩会让模型**从未见过**自己刚请求的内容），截断时机
 *    推到压缩触发（墙），由 slimWall 就地夹剪头尾、可召回。**路径例外**（2026-12-19）：
 *    日志形 read（slim-logpath.ts 闸：.log/.out/.err ∨ log(s) 段）的使用姿势是
 *    tail/grep 非操作数 ⇒ 两通道豁免皆不享，按档案族随落地即剪。
 *  - **召回族**（recall-tools.ts）：反递归硬闸，落地与墙两侧都不得再瘦。
 *  - **档案族**（其余一切，含 pwsh/bash 命令输出、web_fetch、job_output、域日志工具）：
 *    落地层照瘦（表面连续控高），压缩时整枚剪离场。
 *
 * 名册只收**生产宿主**工具名：bench 合成域工具（read_config 等）不入册——若 bench 侧
 * 需要跑瘦身形态的 P2/P3 任务，由 harness 侧把域工具别名映射进 read 族（预留，不在
 * src 落测试专用名）。新工具缺省入档案族，被观测为操作数再入册（方向保守）。
 */
export const WORKING_SET_TOOL_NAMES: readonly string[] = ['read', 'write', 'edit', 'grep', 'glob']

/** 工作集族识别谓词：R 贴标的 tool 字段 = issuer tool/call 注册名（与 isRecallTool 同源口径）。 */
export function isWorkingSetTool(toolName: string): boolean {
  return WORKING_SET_TOOL_NAMES.includes(toolName)
}
