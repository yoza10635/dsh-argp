/**
 * image 块文本投影（image-prune 设计稿 v5 §11.3／五轮 P1-②，c3 批）。
 *
 * 挂点=**包装层**（search/recall 的取文拼装处），底层 `rawEventText`/
 * `proseTextFromBlocks` 不动不变——二者并非纯展示侧（atomize 的 prose-keep 引文源、
 * prune-tx 落盘报告 token 字段、recall outline 长度账都吃它们，投影入之=发射/估算/
 * 报告全变）。取文六处（search :172/:242/:356 + recall :212/:282/:301）必须收口到
 * 同源单点：只包其一 = offset/长度与内容撕裂。
 *
 * 三条纪律：
 *  - **中性格式**：活体原子未被剪，「pruned by dsh-argp」归因半句=假归因——投影行
 *    无归因语；与 c4 桩（buildImageStub）共享的只有本文件的 helper 组（路径解析 +
 *    name 清洗 + WxH 格式化），归因语只属桩；
 *  - **递归嵌套**：rawEventText 平扫一层 inner text，工具图的 image 块恰在
 *    tool-result.content 嵌套层——不递归根本投不出（收集遍历与 factor-atoms
 *    hasImageBlocks 同域同递归形，判据单源不复定义语义）；
 *  - **无路径兜底**：`resolveImageAttachmentAccess` 的 imageHostPath 基类默认
 *    undefined（非本地执行世界路径不可达，官方 offload 先例）——拿不到路径出无路径
 *    诚实文案，绝不编造路径；斜杠由 resolver 侧统一（官方 fs.processPathFromHostPath
 *    产出 + 本文件转正斜杠），name 剥引号/换行防破行。
 *
 * 行臂（image-prune-arm）不在本文件读——臂闸在调用方取文单点（行关=函数根本不被
 * 调用 ⇒ 字节零漂移由构造成立）；本文件对 (text,event,resolver) 纯函数。
 */
import { resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'

/** name 段清洗上限（c4 桩与投影行共用 helper 组的共享常数；设计稿 v4 三勘）。 */
export const IMAGE_NAME_MAX_CHARS = 40

/** ctx.get('attachments') 服务的最小面（缺席=null，兜底走无路径形）。 */
export interface AttachmentHostPaths {
  imageHostPath: (ref: Record<string, unknown>) => string | undefined
}

/** 单枚 image ref → 执行世界只读路径（拿不到=undefined；实现者须自兜异常）。 */
export type ImagePathResolver = (ref: Record<string, unknown>) => string | undefined

/**
 * 官方同款 resolver 装配（dsh-llm content.ts 同式）：attachments 服务缺席、
 * hostPath 不可达、fs 映射缺席三形皆回 undefined。resolveImageAttachmentAccess
 * 对畸形 ref 会 throw——本装配吞成 undefined（召回展示面绝不因单枚坏引用炸整行）。
 */
export function imagePathResolver(
  attachments: AttachmentHostPaths | null | undefined,
  mapHostPath: (hostPath: string) => string | undefined,
): ImagePathResolver {
  if (attachments === null || attachments === undefined) return () => undefined
  return ref => {
    try {
      const access = resolveImageAttachmentAccess(
        attachments as never,
        hp => mapHostPath(hp),
        ref as never,
      )
      return access?.readonlyPath
    } catch {
      return undefined
    }
  }
}

/** 正斜杠统一（Node 可读、JSON 转义不易错；去盘符**否**——v3 勘正分开两事）。 */
export function toForwardSlashes(p: string): string {
  return p.replaceAll('\\', '/')
}

/**
 * 路径可表示性闸（review #4）：`read_image(file_path="…")` 引号形内出现 `"` 或控制符
 * 即退无路径兜底（与长路径退兜底同纪律——绝不编造/半截路径、绝不吐破形调用串）。
 * 正斜杠统一后回传；正常路径逐字不变（仅病态形触发）。
 */
export function safeImagePath(path: string): string | undefined {
  const slashed = toForwardSlashes(path)
  if (slashed === '' || /["\r\n\t\x00-\x1f]/.test(slashed)) return undefined
  return slashed
}

/**
 * name 清洗（防破行 + 定长）：剥引号/反斜杠/控制符与换行、连续空白压单空格、
 * 首尾去空、截断 {@link IMAGE_NAME_MAX_CHARS}。空/缺席 → null（调用侧走兜底名）。
 */
export function sanitizeImageName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/["'\\]/g, '').replace(/[\r\n\t\x00-\x1f]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  if (cleaned === '') return null
  return cleaned.length > IMAGE_NAME_MAX_CHARS ? cleaned.slice(0, IMAGE_NAME_MAX_CHARS) : cleaned
}

/** WxH 段（'800x600'）；宽或高非正数 → null（段整体省略，不产假维度）。 */
export function formatImageDims(ref: Record<string, unknown>): string | null {
  const w = ref.width
  const h = ref.height
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return Math.trunc(w) + 'x' + Math.trunc(h)
}

/** 收集事件 data 内的 image 块（含 tool-result 嵌套 content；遍历序=展示序）。 */
export function collectImageBlocks(data: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const scan = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return
    for (const b of blocks) {
      if (b === null || typeof b !== 'object') continue
      const o = b as Record<string, unknown>
      if (o.type === 'image') out.push(o)
      scan(o.content)
    }
  }
  const d = data as { content?: unknown; message?: { content?: unknown } } | undefined
  scan(d?.content)
  scan(d?.message?.content)
  return out
}

/**
 * 单枚 image 块的中性投影行：
 *   `[image "<name>" <W>x<H>, <mediaType> — read_image(file_path="<path>")]`
 * 无路径兜底：`… — no read-only path is available for this item]`。
 * name 兜底 = attachmentId 原文清洗（官方 quoted 同款退路）；mediaType/维度缺席段省略。
 */
export function imageProjectionLine(block: Record<string, unknown>, resolvePaths: ImagePathResolver): string {
  const ref = (block.attachment !== null && typeof block.attachment === 'object'
    ? block.attachment
    : {}) as Record<string, unknown>
  const name = sanitizeImageName(ref.name)
    ?? sanitizeImageName(ref.attachmentId)
    ?? 'image'
  const dims = formatImageDims(ref)
  const media = typeof ref.mediaType === 'string' && ref.mediaType !== '' ? ref.mediaType : null
  let path: string | undefined
  try {
    path = resolvePaths(ref)
  } catch {
    path = undefined
  }
  const desc = '"' + name + '"' + (dims !== null ? ' ' + dims : '') + (media !== null ? ', ' + media : '')
  const safePath = path !== undefined ? safeImagePath(path) : undefined
  return '[image ' + desc + (safePath !== undefined
    ? ' — read_image(file_path="' + safePath + '")'
    : ' — no read-only path is available for this item') + ']'
}

/**
 * 取文包装层本体（纯函数）：无 image 块 ⇒ **逐字返回原 text**（零漂移由构造成立）；
 * 有 ⇒ 原文后逐枚附投影行（遍历序，`\n` 连接）。`event` 收事件 **data**（与
 * hasImageBlocks/hasAttachmentBlocks 同域）；resolvePaths=null ⇒ 全走无路径兜底。
 */
export function withImageProjection(text: string, data: unknown, resolvePaths: ImagePathResolver | null): string {
  const blocks = collectImageBlocks(data)
  if (blocks.length === 0) return text
  const lines = blocks.map(b => imageProjectionLine(b, resolvePaths ?? (() => undefined)))
  return text + (text === '' ? '' : '\n') + lines.join('\n')
}

// ── 剪枝桩（image-prune 设计稿 v5 §4，c4 批）──────────────────────────────────
// buildImageStub 单点：tool 剪桩与 D1 浓缩输入桩**同一函数**产出（§5 后闸的逐字
// 比对消费本函数）；§11.3 投影行**不复用**本函数——只共享本文件 helper 组
// （name 清洗/WxH/路径解析）。归因语「pruned by dsh-argp」只属桩（投影行=中性）。
// 冒号锁豁免口径：桩内路径段以引号包裹（file_path="…"），固定文案段无裸冒号。

/** 桩整行预算（设计稿 §4：整行 ≤320；固定文案段除路径/name/WxH ≤140）。 */
export const IMAGE_STUB_MAX_CHARS = 320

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
export function buildImageStub(block: Record<string, unknown>, resolvePaths: ImagePathResolver): string {
  const ref = (block.attachment !== null && typeof block.attachment === 'object'
    ? block.attachment
    : {}) as Record<string, unknown>
  const name = sanitizeImageName(ref.name)
    ?? sanitizeImageName(ref.attachmentId)
    ?? 'image'
  const dims = formatImageDims(ref)
  const desc = ' "' + name + '"' + (dims !== null ? ' (' + dims + ')' : '')
  let path: string | undefined
  try {
    path = resolvePaths(ref)
  } catch {
    path = undefined
  }
  const safePath = path !== undefined ? safeImagePath(path) : undefined
  if (safePath !== undefined) {
    const line = '[image pruned by dsh-argp, view it again with read_image(file_path="'
      + safePath + '") rather than rerun the tool call,' + desc + ']'
    if (line.length <= IMAGE_STUB_MAX_CHARS) return line
  }
  return '[image pruned by dsh-argp, no read-only path is available for it — do not rerun the tool call,' + desc + ']'
}

// ── C 臂：零命中标签提示的确定性分词两步匹配（设计稿 §11.4 C／五轮 P1-②③）────
// 规则写死不自由发挥：按空白+常见标点切分（路径字符 [A-Za-z0-9._:/\\+-] 保全，
// 否则 document: 值段永无全等之日）；token 转小写；长度 <2 丢弃（对齐
// KEYWORD_MIN_CHARS）；两步=①整关键词(trim+lower)与全键全等 ②否则 token 匹配全键
// 或**值段**（键按首个 ':' 切值段——facet 名不对 token 暴露，免 attachment 假阳性
// 与 attachment:image 本体被拆碎的假阴性）。全等无词干化无 fuzzy。

/** 分词（C 臂单源）：切分=「保留集之外的一切」。保留集 `[A-Za-z0-9._:/\\+-]`
 *  （路径/URL 字符）——若切 `/` 则 document: 值段（`c:/proj/a.png`）永无 token 全等
 *  之日，②步值段匹配形同虚设；空白与常见标点（含 CJK 标点）为界。 */
export function tokenizeLabelProbe(keyword: string): string[] {
  const out = new Set<string>()
  for (const piece of keyword.toLowerCase().split(/[^a-z0-9._:/\\+\-]+/)) {
    const t = piece.replace(/^[.\-:_]+/, '').replace(/[.\-:_]+$/, '')
    if (t.length >= 2) out.add(t)
  }
  return [...out]
}

/**
 * 两步匹配（keys=账本词表枚举；返回命中键，输入序稳定）：①整关键词全等；
 * ②token vs 全键或值段。①命中即短路（全词优先）。
 */
export function matchLabelTokens(keys: readonly string[], keyword: string): string[] {
  const kw = keyword.trim().toLowerCase()
  if (kw !== '') {
    const whole = keys.filter(k => k.toLowerCase() === kw)
    if (whole.length > 0) return whole
  }
  const tokens = tokenizeLabelProbe(keyword)
  if (tokens.length === 0) return []
  const hit: string[] = []
  for (const k of keys) {
    const kl = k.toLowerCase()
    const colon = kl.indexOf(':')
    const valueSeg = colon >= 0 ? kl.slice(colon + 1) : kl
    for (const t of tokens) {
      if (t === kl || t === valueSeg) { hit.push(k); break }
    }
  }
  return hit
}
