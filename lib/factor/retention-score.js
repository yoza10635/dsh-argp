/**
 * 排序规约（design-2.0 §2.3——复现算法，替代"因子清单"）：
 *
 *   第一层 硬保护 = 绝不入剪枝区间（引擎给判据位，本模块 AND 消费）；
 *   第二层起 字典序（先剪者在前）：
 *     ①可再生证明 → ②staleness 覆盖证明 → ③非焦点 → ④freshness 旧者先
 *     → ⑤size 大者先 → tie: rootSeq 升序。
 *   缺失值一律取保守档（未知 → 按不可再生/未覆盖/焦点处理）。
 *   降级链：释放仍不达目标 → 少剪 + shortfall 上报；**永不放宽判据、
 *   永不拉硬保护成员入区**。
 *
 * I-DIR 落点：释放向判据（regenerable/superseded 的"放行"）在本模块内做
 * **二次核验**——引擎注入 true 也不足以放行，还必须工具族=read 类且有 document
 * 键；注入方说谎/误标时被工具族防线拦下。保护向（hard 各位）可宽。
 */
import { READ_TOOLS } from "./tag-extract.js";
export function computeScore(i) {
    const hard = i.hard ?? {};
    const isHard = Object.values(hard).some(v => v === true);
    // 释放向二次核验：read 类 + 有 document 键是不可绕过的下限。
    const readish = READ_TOOLS.has(i.tags.tool);
    const regenerable = i.regenerable === true && readish && i.tags.files.length > 0 ? 0 : 1;
    const superseded = i.superseded === true && readish ? 0 : 1;
    // 布尔通道（undefined=保守按焦点=1；三值带通道随 T-3 臂退役 2026-11-30）。
    const focal = i.focal === false ? 0 : 1;
    return {
        hard: isHard ? 1 : 0,
        regenerable,
        superseded,
        focal,
        freshness: Math.max(0, i.currentTurn - i.turn),
        size: i.tags.sizeChars,
    };
}
// §D 量化排序臂（ARGP_FACTOR_QSCORE，`PruneOrderMode`/`QSCORE_TAX_CHARS`/`keepProb`/
// `qPriority`）已随臂退役 2026-11-30——三域 A/B 裁决（2026-11-25，32K）判负：工具域
// 中性、**焦点域硬回退**（「中龄大枚先剪」驱逐反复重读的大文件，read 24/36 vs 36/36、
// 压缩 9 vs 6），缺省维持字典序 ⇒ 对照档案无在用批 ⇒ 删净。裁决台账与建模注记
// （ratio 退化证伪、绝对净代价非退化形式）git 历史可考；量化增量的正解在判据侧
// （§B/§C F/地板/transcript 判据），不在排序侧——本模块自此只有 §2.3 字典序一条路。
/** 字典序比较（§2.3 序）：负 = a 先剪。硬保护位绝不入区、证明/焦点桶门在最前，
 *  ④轮龄旧者先、⑤size 大者先、tie rootSeq 升序（缺失值保守档由 computeScore 给）。 */
export function compareForPrune(a, b) {
    return a.score.hard - b.score.hard
        || a.score.regenerable - b.score.regenerable
        || a.score.superseded - b.score.superseded
        || a.score.focal - b.score.focal
        || b.score.freshness - a.score.freshness
        || b.score.size - a.score.size
        || a.rootSeq - b.rootSeq;
}
/**
 * 排序 + 目标释放量选择。targetReleaseChars 是**下界**（retain 目标：释放不足
 * 则爆窗），按序取到累计 ≥ 目标即止（含首个越界项——不回头少剪）。
 * 全取仍不可达 ⇒ 如实给 shortfallChars（§2.3 降级链：少剪 + 告警），
 * 目标量选择段里硬保护成员**任何压力下都不入 pruneOrder**（soft 集天然不含 hard）。
 *
 * `forcedFirstSeqs`（P6-③ 裁定 3）：强制先行段——中断轮半截 A + 孤儿工具对等协议残渣，
 * 无视目标量下次压缩必驱逐（"驱逐时机=下次压缩"）。与 soft 求交去重（同一 seq 不两段入账）。
 * 协议通道可携带硬保护成员（注释纠偏批 2026-12-11，上句「任何压力下」限目标量选择段）：半截 A 的已应答 R 即便带 attachment/focal/sticky
 * 位亦随行同去——留孤儿 R = provider 400 同级形态，协议正确性 > 内容保护（与裁定 2 召回摘 hard 同形）；此类枚同现 pruneOrder 与 hardProtected，以前者为驱逐真相。
 *
 * （C10 夹剪三态归位已随臂退役（2026-11-30）——原位瘦身（in-place-slim，缺省开）在
 * 落地时机覆盖同一收益面；git 历史可考。）
 */
export function planPrune(entries, opts = {}) {
    const sizeBySeq = new Map();
    const hard = [];
    const soft = [];
    for (const e of entries) {
        sizeBySeq.set(e.rootSeq, e.score.size);
        if (e.score.hard === 1)
            hard.push(e.rootSeq);
        else
            soft.push(e);
    }
    soft.sort(compareForPrune);
    const target = opts.targetReleaseChars ?? Infinity;
    const forced = opts.forcedFirstSeqs ?? [];
    const forcedSet = new Set(forced);
    const taken = [];
    let takenChars = 0;
    for (const seq of forced) {
        taken.push(seq);
        takenChars += sizeBySeq.get(seq) ?? 0;
    }
    for (const e of soft) {
        if (forcedSet.has(e.rootSeq))
            continue;
        taken.push(e.rootSeq);
        takenChars += e.score.size;
        if (takenChars >= target)
            break;
    }
    return {
        pruneOrder: taken,
        hardProtected: hard.sort((a, b) => a - b),
        shortfallChars: Math.max(0, target - takenChars),
        releasedChars: takenChars,
    };
}
