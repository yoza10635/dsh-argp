/**
 * 事件触发隐思考（2026-12-07 裁定批）：压缩事务（剪枝/摘要皆算）一旦发射，前缀必破，
 * 该事务之后的请求就把在面 assistant 消息的 thinking 一并隐掉——
 *  - **跨轮存活**：删 reasoning 块（零仿写面；2026-12-07 wire 探针组：官方带 tools 时
 *    跨轮 reasoning 整轮渲染并计费，P1−P3=1320 tok/两枚，删/桩/混合全 200）；
 *  - **开轮出槽组**：换 `[trunc·<seq>]` 桩（≈2 tok、逐枚事件 seq 唯一——反仿写：
 *    模型仿到的任何"思考样张"都是不可续写的孤枚）；
 *  - **开轮焦点槽内**：逐字保留（工作台现场；退化火苗的内容触发仍归宿主 guard）。
 *
 * 红线（wire 实锤，不得放宽）：开轮内**永不删块**——官方带 tools 时开轮每条 assistant
 * 必须携带非空 reasoning_content，缺席即 400（P3-vs-P5 隔离实锤）；空串非法（N3）。
 * 兜底：官方文档口径是跨轮 reasoning_content 也必须回传，今天实测不执法；若哪天执法，
 * request-error 臂认签名 ⇒ 会话翻桩模式重发（自愈见 argp-engine）。
 *
 * **写通道裁定（本批侦察实锤）**：宿主把「改写在世 assistant 事件」这条路双向锁死——
 * surface replace 要求 sourceEventSeqs 覆盖全部被罩节点（dsh-session
 * assertSourceEventReferences），而 assistant/message 明文禁止携带 sourceEventSeqs
 * （"embeds its source stream"）⇒ 逐枚事件 replace 形对 assistant 不可能。本批因此走
 * **marker 事件 + 消息投影**通道（宿主 dsh-compaction-image-offload 同族先例，
 * compaction 缝的官方姿势）：
 *  - `argp/thinking-hide` 是 log-only marker（无 surfaceOp，不进面、不进 UI 回执）；
 *  - 注册在 ctx.sessions 上的纯投影把 marker 时刻之前**在面**的目标 assistant 消息
 *    改写为删块/桩形态（只改模型可见投影，日志逐字不动 ⇒「原文仍在日志里」成立，
 *    找回路径与组剪同）；
 *  - 投影按事件序折叠 ⇒ 后到的 marker 覆盖先到的（Map last-wins）——400 自愈翻桩
 *    就是补一枚 stub marker；
 *  - kind='project' 使 contentGeneration +1 ⇒ deriveMessages 缓存自动重建 ⇒ marker
 *    一发，下一发请求即见新面（无需任何重试技巧）。
 *
 * 纯性纪律（投影是折叠期代码，抛异常=会话拒载）：project 对脏数据**只跳不抛**
 * （非 assistant 目标、离面 seq、形错 target 一律静默跳过）；输出深冻结；
 * 无外部状态（覆盖/去重账在计划侧从日志 marker 重建，冷 resume 同路）。
 *
 * 卸载警示（与 image-offload 同构的框架代价，进审计）：日志里躺着本插件 marker 的
 * 会话，若插件被卸载，恢复时会抛 "session message projection … restore the session
 * with its owning plugin"（宿主对投影缺失的一贯纪律）。
 */
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/surface';
declare module '@deepseek-ai/dsh-session/types' {
    interface SessionEventMap {
        /** 隐思考决定（log-only）：targets 逐枚点名当时的在面 assistant seq 与其隐法。 */
        'argp/thinking-hide': {
            targets: ThinkHideTarget[];
        };
    }
}
/** marker 事件类型名（append 与投影共用单一名源）。 */
export declare const THINKING_HIDE_EVENT = "argp/thinking-hide";
/** 隐法两态：del=删块（跨轮），stub=桩（开轮出槽 + 400 执法世界的跨轮兜底）。 */
export type ThinkHideMode = 'del' | 'stub';
export interface ThinkHideTarget {
    readonly seq: number;
    readonly mode: ThinkHideMode;
}
/**
 * 桩文本：逐枚以**被隐消息的事件 seq** 定址 ⇒ 同会话内逐枚唯一（反仿写的本体），
 * ≈2 tok。形 `[trunc·<seq>]`（2026-12-07 官方 T2 探针 200 实锤；非 `[elided` 族、
 * 非 STUB_PREFIX——与 consolidateTombstones/桩识别判据零相撞）。
 */
export declare function thinkingHideStub(seq: number): string;
/**
 * 400 自愈签名：官方文档执法句 "The `reasoning_content` in the thinking mode must be
 * passed back to the API."。判据取两段稳定子串（大小写不敏感），不锁全句——错误体
 * 前缀/引号风格属端点自由。导出为纯谓词供锁与 request-error 臂同源。
 */
export declare function isThinkingObligation400(message: string | undefined): boolean;
/**
 * 纯投影：一条 marker 事件 ⇒ 目标 seq 的改写消息表（last-wins 覆盖先前 marker）。
 * 目标已隐成同形（base 无 reasoning 而 mode='del'）⇒ 跳过（幂等）；mode='stub' 且
 * base 无 reasoning（此前被 del 过 ⇒ 400 自愈翻桩面）⇒ 头插一枚桩块补回字段。
 */
export declare const thinkingHideProjection: SessionMessageProjection<'argp/thinking-hide'>;
/** debug 行（不进 UI：本批零回执，用户契约裁定——普通摘要也不提 thinking）。 */
export declare function thinkingHideDebugLine(stats: {
    del: number;
    stub: number;
    slot: number;
    skipped: number;
    stubMode: boolean;
    markerSeq: number | null;
}): string;
