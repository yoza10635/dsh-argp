/** 组合规范模型键：`provider/model`；缺少 provider 时退化为裸 `model`；缺模型返回 undefined。 */
export function formatModelKey(provider, model) {
    const m = typeof model === 'string' ? model.trim() : '';
    if (m === '')
        return undefined;
    const p = typeof provider === 'string' ? provider.trim() : '';
    return p !== '' ? p + '/' + m : m;
}
/** 把 `provider/model` 或裸 `model` 字符串拆回 `ModelRef`。 */
export function parseModelKey(key) {
    const trimmed = typeof key === 'string' ? key.trim() : '';
    if (trimmed === '')
        return {};
    const slash = trimmed.indexOf('/');
    if (slash > 0 && slash < trimmed.length - 1) {
        return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
    }
    return { model: trimmed };
}
/** 校验并清洗单个 0–1 阈值；非法值降级为 0。 */
export function sanitizeThresholdValue(raw) {
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0;
}
/** 校验并清洗 `compactionThresholdByModel` 映射；非法形状/越界条目静默跳过。 */
export function sanitizeThresholdByModel(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        return {};
    const clean = {};
    for (const [k, v] of Object.entries(raw)) {
        const key = k.trim();
        if (key === '')
            continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)
            continue;
        clean[key] = v;
    }
    return clean;
}
/**
 * 线性双指针通配匹配（无正则、无回溯爆炸）：
 *  - `*` 匹配任意 0 或多个字符（含 `/`）；
 *  - `?` 匹配任意单个字符；
 *  - 其余字符（含 `.`、`:`、`+` 等模型名常见符号）按字面匹配；
 *  - 调用方应传入已 `toLowerCase()` 的归一化字符串。
 */
export function matchGlob(pattern, target) {
    let pi = 0;
    let ti = 0;
    let starIdx = -1;
    let matchIdx = 0;
    while (ti < target.length) {
        if (pi < pattern.length && (pattern[pi] === '?' || pattern[pi] === target[ti])) {
            pi += 1;
            ti += 1;
        }
        else if (pi < pattern.length && pattern[pi] === '*') {
            starIdx = pi;
            matchIdx = ti;
            pi += 1;
        }
        else if (starIdx !== -1) {
            pi = starIdx + 1;
            matchIdx += 1;
            ti = matchIdx;
        }
        else {
            return false;
        }
    }
    while (pi < pattern.length && pattern[pi] === '*')
        pi += 1;
    return pi === pattern.length;
}
function isBetterCandidate(a, b) {
    if (a.tier !== b.tier)
        return a.tier > b.tier;
    if (a.prefixLen !== b.prefixLen)
        return a.prefixLen > b.prefixLen;
    if (a.literalLen !== b.literalLen)
        return a.literalLen > b.literalLen;
    if (a.starCount !== b.starCount)
        return a.starCount < b.starCount;
    if (a.qCount !== b.qCount)
        return a.qCount < b.qCount;
    return a.normPattern < b.normPattern;
}
function countPatternStats(normPattern) {
    let prefixLen = normPattern.length;
    let literalLen = 0;
    let starCount = 0;
    let qCount = 0;
    for (let i = 0; i < normPattern.length; i += 1) {
        const ch = normPattern[i];
        if (ch === '*') {
            if (prefixLen === normPattern.length)
                prefixLen = i;
            starCount += 1;
        }
        else if (ch === '?') {
            if (prefixLen === normPattern.length)
                prefixLen = i;
            qCount += 1;
        }
        else {
            literalLen += 1;
        }
    }
    return { prefixLen, literalLen, starCount, qCount };
}
/**
 * 按当前请求模型解析压缩触发阈值。
 *
 * - `byModel` 为空或未命中任何规则 ⇒ 回退 `globalThreshold`（`matchKind='default'`）；
 * - 命中某条规则时返回该规则值（含 `0`——不回退全局值）。
 */
export function resolveModelThreshold(ref, globalThreshold, byModel) {
    const provider = typeof ref.provider === 'string' ? ref.provider.trim() : '';
    const model = typeof ref.model === 'string' ? ref.model.trim() : '';
    const modelKey = formatModelKey(provider, model);
    const fallback = sanitizeThresholdValue(globalThreshold);
    if (modelKey === undefined || byModel === undefined || byModel === null) {
        return { threshold: fallback, matchKind: 'default', matchedPattern: null, modelKey };
    }
    const normFullKey = modelKey.toLowerCase();
    const normModel = model.toLowerCase();
    const hasProvider = provider !== '';
    let best = null;
    for (const [rawKey, rawVal] of Object.entries(byModel)) {
        const pattern = rawKey.trim();
        if (pattern === '')
            continue;
        if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > 1)
            continue;
        const normPattern = pattern.toLowerCase().replace(/\*+/g, '*');
        const hasSlash = normPattern.includes('/');
        const hasWild = normPattern.includes('*') || normPattern.includes('?');
        let tier = 0;
        let matchKind = 'wildcard';
        if (hasSlash) {
            if (!normFullKey.includes('/'))
                continue;
            if (!hasWild) {
                if (normPattern !== normFullKey)
                    continue;
                tier = 6;
                matchKind = 'exact';
            }
            else {
                if (!matchGlob(normPattern, normFullKey))
                    continue;
                const slash = normPattern.indexOf('/');
                const pPart = normPattern.slice(0, slash);
                const mPart = normPattern.slice(slash + 1);
                const pHasWild = pPart.includes('*') || pPart.includes('?');
                if (!pHasWild && mPart !== '*') {
                    tier = 5;
                }
                else if (pPart === '*' && mPart === '*') {
                    tier = 1;
                }
                else {
                    tier = 2;
                }
                matchKind = 'wildcard';
            }
        }
        else {
            if (!hasWild) {
                if (normPattern !== normModel)
                    continue;
                tier = 4;
                matchKind = hasProvider ? 'exact-model' : 'exact';
            }
            else {
                if (!matchGlob(normPattern, normModel))
                    continue;
                tier = normPattern === '*' ? 1 : 3;
                matchKind = 'wildcard';
            }
        }
        const stats = countPatternStats(normPattern);
        const candidate = {
            tier,
            ...stats,
            normPattern,
            pattern,
            matchKind,
            threshold: rawVal,
        };
        if (best === null || isBetterCandidate(candidate, best)) {
            best = candidate;
        }
    }
    if (best === null) {
        return { threshold: fallback, matchKind: 'default', matchedPattern: null, modelKey };
    }
    return {
        threshold: best.threshold,
        matchKind: best.matchKind,
        matchedPattern: best.pattern,
        modelKey,
    };
}
/** 格式化 `/argp` 与日志中的规则标签（如 `exact` / `exact(model-x)` / `wildcard(provider-b/*)` / `default`）。 */
export function formatThresholdRule(r) {
    if (r.matchKind === 'exact')
        return 'exact';
    if (r.matchKind === 'exact-model')
        return r.matchedPattern !== null ? 'exact(' + r.matchedPattern + ')' : 'exact';
    if (r.matchKind === 'wildcard')
        return r.matchedPattern !== null ? 'wildcard(' + r.matchedPattern + ')' : 'wildcard';
    return 'default';
}
