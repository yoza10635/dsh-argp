/**
 * 日志形 read 路径闸（叶子模块，零依赖）——工作集族**操作数保真豁免**的路径例外，
 * 单维度分类：由 working-set-tools.ts `isWorkingSetTool` 在分类层消费，下游通道零例外。
 *
 * 判据依据（用户裁定 2026-12-19）：保真豁免的前提是「结果是下一步动作的操作数」，
 * 而日志文件（终端输出、构建/测试/部署日志、进度/轮询/重试、监控事件流）的使用姿势
 * 是 tail/grep——模型不会去编辑日志，中段留存价值≈零。命中本闸的 read 分类即落册
 * 档案族：落地即剪；墙候选闸不收，漏网形归组剪整组处置（漏形方向=保守侧）；
 * 双栖可召回，找回成本有界=一枚 recall 重读，非丢数据。
 *
 * 判据形制（真语料 281 会话实测钉形，runs/content-shape-probe/probe5.mjs）：
 *  - **扩展名锚定** `.(log|out|err)$`（大小写不敏感）；
 *  - **目录段全限定四形** `/log/` `/logs/` `\log\` `\logs\`（两侧同分隔符）——裸形与
 *    混合斜杠（`/log\` 类）皆排除：裸形实锤误咬 `catalog\`，混合形真语料零命中而弃；
 *  - 只认 read 工具：write/edit 目标是 .log 时仍是操作数（有人在编辑日志文件），
 *    grep/glob 的保真走指针语义不属本闸；
 *  - files 空（args 不可解析/canonical 缺失）⇒ false，保守保真（fail-closed）。
 * 语料量：read 全量 6494 枚中命中 32（0.5%），≥2800 真剪面 22 枚/213KB——门常关、
 * 开必巨枚。内容形判据（骨架簇/去重率）另案归档（FAC-48），本闸刻意不碰内容。
 */

/** 日志类扩展名（锚定串尾；大小写不敏感）。 */
const LOG_EXT_RE = /\.(?:log|out|err)$/i
/** 日志目录段（全限定四形：两侧同分隔符；防 changelog\/catalog\ 误咬，混合斜杠形实测零命中弃）。 */
const LOG_DIR_RE = /(?:\/logs?\/|\\logs?\\)/i

/**
 * 日志形 read 识别谓词：tool='read' ∧ canonical document 键过扩展名∨目录段闸。
 * `files` = RTags.files（行号引用已剥离的 canonical 键，`rel:` 前缀形态同样可判）。
 */
export function isLogPathRead(tool: string, files: readonly string[]): boolean {
  if (tool !== 'read') return false
  for (const f of files) {
    if (LOG_EXT_RE.test(f) || LOG_DIR_RE.test(f)) return true
  }
  return false
}
