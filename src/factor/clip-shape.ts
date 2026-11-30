/**
 * 工具族头尾几何模板（**位置归确定性**）——原 C10 夹剪层剪形模板。
 * 2026-11-30 C10 臂（三态保留 + 检查点夹剪文本）退役：原位瘦身（in-place-slim.ts，
 * **缺省开**）在落地时机覆盖同一收益面，且形制更稳（原位 replace 走宿主 fold 开轮
 * 门控，不占检查点文本）。本模块**存留为共享几何本体**：工具族名册 + `CLIP_SHAPE`
 * 头尾预算 + 预留/收益下限常量，`in-place-slim.ts` 的 `slimReserveChars`/
 * `slimResultText` 直接消费（桩几何 = CLIP_SHAPE 头尾 + 标记行 + CLIP_OVERHEAD_CHARS）。
 *
 * 退役件（clipText / CLIP_MARK / clipReserveChars / 三态归位 clipOrder）git 历史可考；
 * 其中 2.2.2 存档加载失败案的教训仍有效并被 slim 继承：**非 append 的 tool/result
 * replace 只在开轮内合法**（宿主 v4 fold requireTurn），轮间隙无合法表达 ⇒ 整档
 * corrupt 拒载——slim 的开轮门控（detectOpenTurn 拒发）即此教训的现役形态。
 */
import { COMMAND_TOOLS, GREP_TOOLS, READ_TOOLS, WRITE_TOOLS } from './tag-extract.ts'

/** 工具族（几何模板的键；与 tag-extract 族集同源，禁另立名册）。 */
export type ClipFamily = 'command' | 'read' | 'grep' | 'write' | 'other'

export function clipFamilyOf(tool: string): ClipFamily {
  if (COMMAND_TOOLS.has(tool)) return 'command'
  if (READ_TOOLS.has(tool)) return 'read'
  if (GREP_TOOLS.has(tool)) return 'grep'
  if (WRITE_TOOLS.has(tool)) return 'write'
  return 'other'
}

export interface ClipShape { head: number; tail: number }

/**
 * 头尾预算（**字符**，工具族模板，确定性——G1 spike 按工具族分列的形态读数直接
 * 转译）：命令输出报错/终态在尾 ⇒ 尾重；读文件签名/头部结构 ⇒ 头重；grep 命中
 * 序在前 ⇒ 头重；写回执与未知族对称。
 */
export const CLIP_SHAPE: Readonly<Record<ClipFamily, ClipShape>> = {
  command: { head: 160, tail: 640 },
  read: { head: 640, tail: 160 },
  grep: { head: 520, tail: 160 },
  write: { head: 240, tail: 240 },
  other: { head: 320, tail: 320 },
}

/** 首行 + 省略分隔线的预留（字符）：夹剪收益账用，防 releasedChars 虚报。 */
export const CLIP_OVERHEAD_CHARS = 160

/** 低于此节省量不值得动文本（夹剪时代的下限，slim 沿用同一收益门槛）。 */
export const CLIP_MIN_SAVING_CHARS = 2000
