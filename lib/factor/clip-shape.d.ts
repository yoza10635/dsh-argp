/** 工具族（几何模板的键；与 tag-extract 族集同源，禁另立名册）。 */
export type ClipFamily = 'command' | 'read' | 'grep' | 'write' | 'other';
export declare function clipFamilyOf(tool: string): ClipFamily;
export interface ClipShape {
    head: number;
    tail: number;
}
/**
 * 头尾预算（**字符**，工具族模板，确定性——G1 spike 按工具族分列的形态读数直接
 * 转译）：命令输出报错/终态在尾 ⇒ 尾重；读文件签名/头部结构 ⇒ 头重；grep 命中
 * 序在前 ⇒ 头重；写回执与未知族对称。
 */
export declare const CLIP_SHAPE: Readonly<Record<ClipFamily, ClipShape>>;
/** 首行 + 省略分隔线的预留（字符）：夹剪收益账用，防 releasedChars 虚报。 */
export declare const CLIP_OVERHEAD_CHARS = 160;
/** 低于此节省量不值得动文本（夹剪时代的下限，slim 沿用同一收益门槛）。 */
export declare const CLIP_MIN_SAVING_CHARS = 2000;
