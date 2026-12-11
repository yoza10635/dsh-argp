/**
 * canonical 单点（design-2.0 §1.3 P0 不变量）：贴标侧与查询侧**必须共用**本模块，
 * 两侧各写一份 normalize 是本方案最可能的静默死法（变异测试钉死于 test/tag-canonical.test.ts）。
 *
 * 纯函数、零依赖（含零 fs——事件时 cwd 由调用方作为参数注入，缺失即 rel: 标记，
 * 绝不拿调用方当前 cwd 凑）。
 */
import type { LabelReject } from './types.ts';
/** null = 允许；非 null = 拒收原因。拒收者留索引、不进 prompt（fail-closed）。 */
export declare function labelAllowed(label: string): LabelReject | null;
export interface CanonicalPath {
    key: string;
    /** 相对路径且无事件时 cwd 可绑（canonical 冲突审计计数对象；保守不合并）。 */
    unboundRel: boolean;
}
/** 剥离尾部行号引用（`a.ts:12:3` → `a.ts`）——document 键按文件粒度归并。 */
export declare function stripLineRef(raw: string): string;
/**
 * 规则（P0 实测形态）：
 *  反斜杠归一 → `./` 剥离 → 行号剥离 → msys/盘符归形 → 尾/双斜杠归并；
 *  unix 绝对路径与 `~/` 保留大小写，盘符键小写合并。
 *  相对路径：只绑**事件在场 cwd**（参数注入，同一归形管道）；
 *  无 cwd → `rel:` 前缀 + unboundRel（保守不合并）。
 *  `..` 不折叠（已知洞登记，C1-2 批 2026-12-11）：词法折叠跨 symlink 不健全——
 *  `a/b` 若为链接目录，`a/b/..` 解析到链接目标之父而非 `a`，折叠即**误并**（贴标与
 *  查询跨真实目录撞键），与 doctrine「rename/symlink/cwd 缺失宁留（不误并）」反向。
 *  代价如实登记：`a/b/../c` 与 `a/c` 不合并（漏配向的保守分叉，行为锁
 *  test/tag-canonical.test.ts 钉死不折叠形）；折叠唯一健全路径是 realpath，
 *  违反本模块零 fs 纯函数契约（fs 语义归调用方注入），开折叠须另批裁定。
 */
export declare function canonicalPath(raw: string, cwd?: string): CanonicalPath | null;
