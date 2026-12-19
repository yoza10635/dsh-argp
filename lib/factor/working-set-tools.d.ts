export declare const WORKING_SET_TOOL_NAMES: readonly string[];
/**
 * 工作集族识别谓词（单维度分类出口）：tool ∈ 名册 ∧ ¬日志形 read。
 * R 贴标的 tool 字段 = issuer tool/call 注册名（与 isRecallTool 同源口径）；
 * `files` = RTags.files，日志形例外的 fail-closed 判定在 slim-logpath.ts
 * （files 空 ⇒ 非日志形，保守保真）。
 */
export declare function isWorkingSetTool(toolName: string, files: readonly string[]): boolean;
