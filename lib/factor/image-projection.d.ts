/** name 段清洗上限（c4 桩与投影行共用 helper 组的共享常数；设计稿 v4 三勘）。 */
export declare const IMAGE_NAME_MAX_CHARS = 40;
/** ctx.get('attachments') 服务的最小面（缺席=null，兜底走无路径形）。 */
export interface AttachmentHostPaths {
    imageHostPath: (ref: Record<string, unknown>) => string | undefined;
}
/** 单枚 image ref → 执行世界只读路径（拿不到=undefined；实现者须自兜异常）。 */
export type ImagePathResolver = (ref: Record<string, unknown>) => string | undefined;
/**
 * 官方同款 resolver 装配（dsh-llm content.ts 同式）：attachments 服务缺席、
 * hostPath 不可达、fs 映射缺席三形皆回 undefined。resolveImageAttachmentAccess
 * 对畸形 ref 会 throw——本装配吞成 undefined（召回展示面绝不因单枚坏引用炸整行）。
 */
export declare function imagePathResolver(attachments: AttachmentHostPaths | null | undefined, mapHostPath: (hostPath: string) => string | undefined): ImagePathResolver;
/** 正斜杠统一（Node 可读、JSON 转义不易错；去盘符**否**——v3 勘正分开两事）。 */
export declare function toForwardSlashes(p: string): string;
/**
 * 路径可表示性闸（review #4）：`read_image(file_path="…")` 引号形内出现 `"` 或控制符
 * 即退无路径兜底（与长路径退兜底同纪律——绝不编造/半截路径、绝不吐破形调用串）。
 * 正斜杠统一后回传；正常路径逐字不变（仅病态形触发）。
 */
export declare function safeImagePath(path: string): string | undefined;
/**
 * name 清洗（防破行 + 定长）：剥引号/反斜杠/控制符与换行、连续空白压单空格、
 * 首尾去空、截断 {@link IMAGE_NAME_MAX_CHARS}。空/缺席 → null（调用侧走兜底名）。
 */
export declare function sanitizeImageName(raw: unknown): string | null;
/** WxH 段（'800x600'）；宽或高非正数 → null（段整体省略，不产假维度）。 */
export declare function formatImageDims(ref: Record<string, unknown>): string | null;
/** 收集事件 data 内的 image 块（含 tool-result 嵌套 content；遍历序=展示序）。 */
export declare function collectImageBlocks(data: unknown): Array<Record<string, unknown>>;
/**
 * 单枚 image 块的中性投影行：
 *   `[image "<name>" <W>x<H>, <mediaType> — read_image(file_path="<path>")]`
 * 无路径兜底：`… — no read-only path is available for this item]`。
 * name 兜底 = attachmentId 原文清洗（官方 quoted 同款退路）；mediaType/维度缺席段省略。
 */
export declare function imageProjectionLine(block: Record<string, unknown>, resolvePaths: ImagePathResolver): string;
/**
 * 取文包装层本体（纯函数）：无 image 块 ⇒ **逐字返回原 text**（零漂移由构造成立）；
 * 有 ⇒ 原文后逐枚附投影行（遍历序，`\n` 连接）。`event` 收事件 **data**（与
 * hasImageBlocks/hasAttachmentBlocks 同域）；resolvePaths=null ⇒ 全走无路径兜底。
 */
export declare function withImageProjection(text: string, data: unknown, resolvePaths: ImagePathResolver | null): string;
/** 桩整行预算（设计稿 §4：整行 ≤320；固定文案段除路径/name/WxH ≤140）。 */
export declare const IMAGE_STUB_MAX_CHARS = 320;
/**
 * 单枚 image 块的剪枝桩行（原位替换 image 块的文本行）：
 *   `[image pruned by dsh-argp, view it again with read_image(file_path="P")
 *     rather than rerun the tool call, "<name>" (<WxH>)]`
 * 三条纪律：
 *  - 找回指令祈使式（issue #11 归因桩实测结论同谱：归因+公开通道+禁重跑指令）；
 *  - 路径拿不到 / 整行超 320（长路径不得截断——截半截路径=编造可得性）⇒ 无路径
 *    兜底形（诚实披露不可找回，绝不给假路径）；
 *  - name 段复用 {@link sanitizeImageName}（40 截断/防破行），WxH 段复用
 *    {@link formatImageDims}（假维度省略），斜杠经 {@link toForwardSlashes}。
 */
export declare function buildImageStub(block: Record<string, unknown>, resolvePaths: ImagePathResolver): string;
/** 分词（C 臂单源）：切分=「保留集之外的一切」。保留集 `[A-Za-z0-9._:/\\+-]`
 *  （路径/URL 字符）——若切 `/` 则 document: 值段（`c:/proj/a.png`）永无 token 全等
 *  之日，②步值段匹配形同虚设；空白与常见标点（含 CJK 标点）为界。 */
export declare function tokenizeLabelProbe(keyword: string): string[];
/**
 * 两步匹配（keys=账本词表枚举；返回命中键，输入序稳定）：①整关键词全等；
 * ②token vs 全键或值段。①命中即短路（全词优先）。
 */
export declare function matchLabelTokens(keys: readonly string[], keyword: string): string[];
