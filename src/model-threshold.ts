// 按模型分类解析压缩触发比例（Issue #10：`compactionThresholdByModel`）。
//
// 依赖方向：纯叶子模块——只做 `import type` 引用 `argp-types.ts`，运行时零依赖、无环
// （ratchet 9 友好；server 与测试均可直接复用）。
//
// 规则优先级（从高到低，确定性、与对象键遍历序无关）：
//  6. 精确 `provider/model`（`exact`），如 `provider-a/model-x`；
//  5. 精确 provider + 具体模型通配（`wildcard`），如 `provider-a/model-family-*`；
//  4. 精确裸模型名（`exact-model` / 无 provider 时 `exact`），如 `model-x`；
//  3. 具体模型家族通配（`wildcard`），如 `model-family-*`、`*-mini`；
//  2. 供应商级或含通配供应商的匹配（`wildcard`），如 `provider-b/*`、`provider-*/model-*`；
//  1. 全局通配（`wildcard`），如 `*`、`*/*`；
//  0. 未命中 ⇒ 回退全局 `compactionThreshold`（`default`）。
//
// 同级消歧（完全确定性）：
//  ① 通配符前字面前缀更长者胜；
//  ② 非通配字面字符总数更多者胜；
//  ③ 折叠后 `*` 个数更少者胜；
//  ④ `?` 个数更少者胜；
//  ⑤ 归一化模式字典序较小者胜（不依赖 JSON 键序）。
//
// 0–1 语义：规则命中且值为 `0` 时直接返回 `0`（表示该模型显式走默认出口线，
// **不回退**全局 `compactionThreshold`）；仅未配置或未命中时才回退全局值。
import type { CompactionThresholdByModel } from './argp-types.js'

/** 请求或会话上的模型路由标识。 */
export interface ModelRef {
  provider?: string
  model?: string
}

/** 规则命中类型。 */
export type ThresholdMatchKind = 'exact' | 'exact-model' | 'wildcard' | 'default'

/** 按模型解析出的压缩触发阈值结果。 */
export interface ModelThresholdResolution {
  /** 生效阈值（0–1）；0 表示走默认出口线（可兑现线/占用率线）。 */
  threshold: number
  /** 命中档位。 */
  matchKind: ThresholdMatchKind
  /** 命中的配置键原文；回退全局默认时为 null。 */
  matchedPattern: string | null
  /** 目标模型的规范标识（`provider/model` 或裸 `model`）；未知时为 undefined。 */
  modelKey: string | undefined
}

/** 组合规范模型键：`provider/model`；缺少 provider 时退化为裸 `model`；缺模型返回 undefined。 */
export function formatModelKey(provider?: string, model?: string): string | undefined {
  const m = typeof model === 'string' ? model.trim() : ''
  if (m === '') return undefined
  const p = typeof provider === 'string' ? provider.trim() : ''
  return p !== '' ? p + '/' + m : m
}

/** 把 `provider/model` 或裸 `model` 字符串拆回 `ModelRef`。 */
export function parseModelKey(key: string | undefined): ModelRef {
  const trimmed = typeof key === 'string' ? key.trim() : ''
  if (trimmed === '') return {}
  const slash = trimmed.indexOf('/')
  if (slash > 0 && slash < trimmed.length - 1) {
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
  }
  return { model: trimmed }
}

/** 校验并清洗单个 0–1 阈值；非法值降级为 0。 */
export function sanitizeThresholdValue(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0
}

/** 校验并清洗 `compactionThresholdByModel` 映射；非法形状/越界条目静默跳过。 */
export function sanitizeThresholdByModel(raw: unknown): CompactionThresholdByModel {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const clean: CompactionThresholdByModel = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (key === '') continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) continue
    clean[key] = v
  }
  return clean
}

/**
 * 线性双指针通配匹配（无正则、无回溯爆炸）：
 *  - `*` 匹配任意 0 或多个字符（含 `/`）；
 *  - `?` 匹配任意单个字符；
 *  - 其余字符（含 `.`、`:`、`+` 等模型名常见符号）按字面匹配；
 *  - 调用方应传入已 `toLowerCase()` 的归一化字符串。
 */
export function matchGlob(pattern: string, target: string): boolean {
  let pi = 0
  let ti = 0
  let starIdx = -1
  let matchIdx = 0
  while (ti < target.length) {
    if (pi < pattern.length && (pattern[pi] === '?' || pattern[pi] === target[ti])) {
      pi += 1
      ti += 1
    } else if (pi < pattern.length && pattern[pi] === '*') {
      starIdx = pi
      matchIdx = ti
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      ti = matchIdx
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') pi += 1
  return pi === pattern.length
}

interface CandidateRank {
  tier: number
  prefixLen: number
  literalLen: number
  starCount: number
  qCount: number
  normPattern: string
  pattern: string
  matchKind: ThresholdMatchKind
  threshold: number
}

function isBetterCandidate(a: CandidateRank, b: CandidateRank): boolean {
  if (a.tier !== b.tier) return a.tier > b.tier
  if (a.prefixLen !== b.prefixLen) return a.prefixLen > b.prefixLen
  if (a.literalLen !== b.literalLen) return a.literalLen > b.literalLen
  if (a.starCount !== b.starCount) return a.starCount < b.starCount
  if (a.qCount !== b.qCount) return a.qCount < b.qCount
  return a.normPattern < b.normPattern
}

function countPatternStats(normPattern: string): { prefixLen: number; literalLen: number; starCount: number; qCount: number } {
  let prefixLen = normPattern.length
  let literalLen = 0
  let starCount = 0
  let qCount = 0
  for (let i = 0; i < normPattern.length; i += 1) {
    const ch = normPattern[i]
    if (ch === '*') {
      if (prefixLen === normPattern.length) prefixLen = i
      starCount += 1
    } else if (ch === '?') {
      if (prefixLen === normPattern.length) prefixLen = i
      qCount += 1
    } else {
      literalLen += 1
    }
  }
  return { prefixLen, literalLen, starCount, qCount }
}

/**
 * 按当前请求模型解析压缩触发阈值。
 *
 * - `byModel` 为空或未命中任何规则 ⇒ 回退 `globalThreshold`（`matchKind='default'`）；
 * - 命中某条规则时返回该规则值（含 `0`——不回退全局值）。
 */
export function resolveModelThreshold(
  ref: ModelRef,
  globalThreshold: number,
  byModel?: CompactionThresholdByModel | null,
): ModelThresholdResolution {
  const provider = typeof ref.provider === 'string' ? ref.provider.trim() : ''
  const model = typeof ref.model === 'string' ? ref.model.trim() : ''
  const modelKey = formatModelKey(provider, model)
  const fallback = sanitizeThresholdValue(globalThreshold)

  if (modelKey === undefined || byModel === undefined || byModel === null) {
    return { threshold: fallback, matchKind: 'default', matchedPattern: null, modelKey }
  }

  const normFullKey = modelKey.toLowerCase()
  const normModel = model.toLowerCase()
  const hasProvider = provider !== ''

  let best: CandidateRank | null = null

  for (const [rawKey, rawVal] of Object.entries(byModel)) {
    const pattern = rawKey.trim()
    if (pattern === '') continue
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > 1) continue

    const normPattern = pattern.toLowerCase().replace(/\*+/g, '*')
    const hasSlash = normPattern.includes('/')
    const hasWild = normPattern.includes('*') || normPattern.includes('?')

    let tier = 0
    let matchKind: ThresholdMatchKind = 'wildcard'

    if (hasSlash) {
      if (!normFullKey.includes('/')) continue
      if (!hasWild) {
        if (normPattern !== normFullKey) continue
        tier = 6
        matchKind = 'exact'
      } else {
        if (!matchGlob(normPattern, normFullKey)) continue
        const slash = normPattern.indexOf('/')
        const pPart = normPattern.slice(0, slash)
        const mPart = normPattern.slice(slash + 1)
        const pHasWild = pPart.includes('*') || pPart.includes('?')
        if (!pHasWild && mPart !== '*') {
          tier = 5
        } else if (pPart === '*' && mPart === '*') {
          tier = 1
        } else {
          tier = 2
        }
        matchKind = 'wildcard'
      }
    } else {
      if (!hasWild) {
        if (normPattern !== normModel) continue
        tier = 4
        matchKind = hasProvider ? 'exact-model' : 'exact'
      } else {
        if (!matchGlob(normPattern, normModel)) continue
        tier = normPattern === '*' ? 1 : 3
        matchKind = 'wildcard'
      }
    }

    const stats = countPatternStats(normPattern)
    const candidate: CandidateRank = {
      tier,
      ...stats,
      normPattern,
      pattern,
      matchKind,
      threshold: rawVal,
    }
    if (best === null || isBetterCandidate(candidate, best)) {
      best = candidate
    }
  }

  if (best === null) {
    return { threshold: fallback, matchKind: 'default', matchedPattern: null, modelKey }
  }
  return {
    threshold: best.threshold,
    matchKind: best.matchKind,
    matchedPattern: best.pattern,
    modelKey,
  }
}

/** 格式化 `/argp` 与日志中的规则标签（如 `exact` / `exact(model-x)` / `wildcard(provider-b/*)` / `default`）。 */
export function formatThresholdRule(r: Pick<ModelThresholdResolution, 'matchKind' | 'matchedPattern'>): string {
  if (r.matchKind === 'exact') return 'exact'
  if (r.matchKind === 'exact-model') return r.matchedPattern !== null ? 'exact(' + r.matchedPattern + ')' : 'exact'
  if (r.matchKind === 'wildcard') return r.matchedPattern !== null ? 'wildcard(' + r.matchedPattern + ')' : 'wildcard'
  return 'default'
}
