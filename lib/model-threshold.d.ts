import type { CompactionThresholdByModel } from './argp-types.js';
/** 请求或会话上的模型路由标识。 */
export interface ModelRef {
    provider?: string;
    model?: string;
}
/** 规则命中类型。 */
export type ThresholdMatchKind = 'exact' | 'exact-model' | 'wildcard' | 'default';
/** 按模型解析出的压缩触发阈值结果。 */
export interface ModelThresholdResolution {
    /** 生效阈值（0–1）；0 表示走默认出口线（可兑现线/占用率线）。 */
    threshold: number;
    /** 命中档位。 */
    matchKind: ThresholdMatchKind;
    /** 命中的配置键原文；回退全局默认时为 null。 */
    matchedPattern: string | null;
    /** 目标模型的规范标识（`provider/model` 或裸 `model`）；未知时为 undefined。 */
    modelKey: string | undefined;
}
/** 组合规范模型键：`provider/model`；缺少 provider 时退化为裸 `model`；缺模型返回 undefined。 */
export declare function formatModelKey(provider?: string, model?: string): string | undefined;
/** 把 `provider/model` 或裸 `model` 字符串拆回 `ModelRef`。 */
export declare function parseModelKey(key: string | undefined): ModelRef;
/** 校验并清洗单个 0–1 阈值；非法值降级为 0。 */
export declare function sanitizeThresholdValue(raw: unknown): number;
/** 校验并清洗 `compactionThresholdByModel` 映射；非法形状/越界条目静默跳过。 */
export declare function sanitizeThresholdByModel(raw: unknown): CompactionThresholdByModel;
/**
 * 线性双指针通配匹配（无正则、无回溯爆炸）：
 *  - `*` 匹配任意 0 或多个字符（含 `/`）；
 *  - `?` 匹配任意单个字符；
 *  - 其余字符（含 `.`、`:`、`+` 等模型名常见符号）按字面匹配；
 *  - 调用方应传入已 `toLowerCase()` 的归一化字符串。
 */
export declare function matchGlob(pattern: string, target: string): boolean;
/**
 * 按当前请求模型解析压缩触发阈值。
 *
 * - `byModel` 为空或未命中任何规则 ⇒ 回退 `globalThreshold`（`matchKind='default'`）；
 * - 命中某条规则时返回该规则值（含 `0`——不回退全局值）。
 */
export declare function resolveModelThreshold(ref: ModelRef, globalThreshold: number, byModel?: CompactionThresholdByModel | null): ModelThresholdResolution;
/** 格式化 `/argp` 与日志中的规则标签（如 `exact` / `exact(model-x)` / `wildcard(provider-b/*)` / `default`）。 */
export declare function formatThresholdRule(r: Pick<ModelThresholdResolution, 'matchKind' | 'matchedPattern'>): string;
