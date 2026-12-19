/**
 * 工作集族工具名单（叶子模块）——**落地层豁免 + 墙时机夹剪**的唯一事实源，
 * **单维度分类**出口：路径例外收编在分类层（本谓词即最终族判定），下游通道
 * （arrived/墙/组剪）只消费一个族值，使用点不再挂例外条款。
 *
 * 判据不是工具名本身而是「结果的下一手用途」：
 *  - **工作集族**（本名册 ∧ ¬日志形 read）：结果内容是下一步动作的操作数（read
 *    读出后要 edit 精确匹配、grep 命中列表是下一步读哪的选择依据、write/edit
 *    回执虽小但语义同族）⇒ 落地层不瘦（pre-step 即落即桩会让模型**从未见过**
 *    自己刚请求的内容），截断时机推到压缩触发（墙），由 slimWall 就地夹剪头尾、
 *    可召回。**路径例外**（2026-12-19，已收编进本谓词）：日志形 read
 *    （slim-logpath.ts 闸：.log/.out/.err ∨ 全限定 log(s) 段）的使用姿势是
 *    tail/grep 非操作数 ⇒ 分类即落册档案族——落地即剪；墙候选闸不收，
 *    漏网形归组剪整组处置（漏形方向=保守侧，与本名册入口保守纪律同向）。
 *  - **召回族**（recall-tools.ts）：反递归硬闸，落地与墙两侧都不得再瘦。
 *  - **档案族**（其余一切，含 pwsh/bash 命令输出、web_fetch、job_output、
 *    域日志工具、日志形 read）：落地层照瘦（表面连续控高），压缩时整枚剪离场。
 *
 * 名册只收**生产宿主**工具名：bench 合成域工具（read_config 等）不入册——若 bench 侧
 * 需要跑瘦身形态的 P2/P3 任务，由 harness 侧把域工具别名映射进 read 族（预留，不在
 * src 落测试专用名）。新工具缺省入档案族，被观测为操作数再入册（方向保守）。
 */
import { isLogPathRead } from './slim-logpath.ts'

export const WORKING_SET_TOOL_NAMES: readonly string[] = ['read', 'write', 'edit', 'grep', 'glob']

/**
 * 工作集族识别谓词（单维度分类出口）：tool ∈ 名册 ∧ ¬日志形 read。
 * R 贴标的 tool 字段 = issuer tool/call 注册名（与 isRecallTool 同源口径）；
 * `files` = RTags.files，日志形例外的 fail-closed 判定在 slim-logpath.ts
 * （files 空 ⇒ 非日志形，保守保真）。
 */
export function isWorkingSetTool(toolName: string, files: readonly string[]): boolean {
  if (!WORKING_SET_TOOL_NAMES.includes(toolName)) return false
  return !isLogPathRead(toolName, files)
}
