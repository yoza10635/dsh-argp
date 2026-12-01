/**
 * Preset 冲突自检（双引擎并写的观察-让位闸）。
 *
 * 背景：0.1.7 起本插件对**随宿主分发**的 preset 的净化 = 包内 `cordis.patch.yml`
 * 的按 id modify override 行（patch 组合层 last-write-wins，整体替换 config；机制
 * 与限制见 preset-cleaner.ts docblock）。override 是**快照**，只命中生成时认识的
 * preset id；用户**自定义 preset**、**其他插件贡献的 preset**、宿主新增 id 都不被
 * 任何 override 行命中——其 config 保持原样，若带 stock compaction 行
 * （compaction-basic / tool-result-pruner）与 compaction 组 isolate 块，宿主原生
 * 压缩与 ARGP 同写一张 surface（双引擎交替发事务、各撕一遍前缀缓存）。
 *
 * 判定分两级，各对应一个可证事实（用户裁定 2026-12-01：要解决的是自定义/第三方
 * preset 场景，不能让位误伤它们）：
 *
 *  1. **advisory（不让位）**：会话实际 preset id 不在 override 覆盖集。这只证明
 *     "净化不保证在位"，不证明"stock 行在位"——自定义 preset 完全可以不带任何
 *     原生压缩组件，那种会话 ARGP 是唯一引擎，让位反而是误伤。故只每会话一次
 *     提示核对（preset 配置里有没有这两行 / compaction 组 isolate 块）。
 *  2. **让位（观察实证）**：本会话日志出现**非 ARGP 压缩事务**。事务出身携带在
 *     compactionId 上：本包一律 `argp-` 前缀（prune-tx.ts `argp-graph-*`），宿主
 *     compaction-basic 用裸 UUID，第三方引擎同样不会带 `argp-` 前缀——出身判定
 *     不依赖 preset 来源与 id，是运行时唯一可证的并写事实。观察到即整会话闩上：
 *     出口闸/浓缩闸二/压力逃生口/落地瘦身/手动 compactNow 由调用点直查，
 *     overflow 恢复经 compactIfNeeded 内的同一谓词传递覆盖。召回三件套与 /argp
 *     只读面**保留**——已有事务的会话不得因让位失去找回（存档原文搁浅＝可逆
 *     遗忘被回退动作自己毁掉）。
 *
 * 观察点两处：构造期 `session/event` 活事件流（热路径，首发即闩）+ bindSession
 * 日志扫描（冷 resume 一次性）。告警 = 手动处理指引（核对 preset 配置 / 生成
 * 脚本重跑），本模块不自动改写任何配置。
 *
 * 防误伤纪律：
 *  - 无 preset 信息（undefined/null，如 headless/CLI）不参与 advisory；
 *  - skipPresets 命中的会话走静默 skip 既有路径，advisory 不再重复提示
 *    （让位闩与 skip 同效，不另告警）；
 *  - override 行不可读或为空 ⇒ advisory 面不可用，fail-open 保持现状 + 一次
 *    显式 warn（宁可将并写风险显式化，不可把全部署静默缴械）；**让位闩不受
 *    影响**——它只依赖事务出身，与覆盖集无关；
 *  - compactionId 非字符串（读形异常）不判外来。
 * @module dsh-argp/preset-guard
 */

/** override 行的行 id 前缀（`- id: preset-<id>`，见 generate-preset-overrides.ts）。 */
const PRESET_ROW_PREFIX = 'preset-'

/** 本包 compactionId 的出身前缀（prune-tx.ts 用 `argp-graph-`；公共约束是 `argp-`）。 */
const ARGP_COMPACTION_ID_PREFIX = 'argp-'

/**
 * 从 cordis.patch.yml 文本解析被 override 覆盖的 preset id 集（去 `preset-` 前缀）。
 * 纯函数；GENERATED 段与非 GENERATED 段一视同仁——只有 override 行携带 `preset-`
 * 前缀，其他 patch 行不会误入。
 * @param patchText - cordis.patch.yml 全文。
 * @returns 被覆盖的裸 preset id 集合。
 */
export function parseCoveredPresetIds(patchText: string): Set<string> {
  const out = new Set<string>()
  for (const line of patchText.split('\n')) {
    const match = /^\s*- id: preset-(\S+)\s*$/.exec(line)
    if (match !== null) out.add(match[1])
  }
  return out
}

/**
 * 该 preset id 是否**不**被覆盖集覆盖（advisory 候选，非冲突实证）。
 * 裸 id 与 `preset-` 前缀形态等价比较（projection 侧值形 = registry 注册 id，
 * 与行 id 的前缀关系不承诺，两头都试）。
 * @param presetId - 会话实际运行的 preset id。
 * @param covered - {@link parseCoveredPresetIds} 的产物。
 */
export function isUncoveredPreset(presetId: string, covered: ReadonlySet<string>): boolean {
  const bare = presetId.startsWith(PRESET_ROW_PREFIX)
    ? presetId.slice(PRESET_ROW_PREFIX.length)
    : presetId
  return !covered.has(bare) && !covered.has(presetId)
}

/**
 * 该 compactionId 是否出自**非 ARGP** 引擎（并写实证）。纯函数。
 * 非字符串/空串不判外来（读形异常不构成证据）。
 * @param compactionId - compaction 事件的 `data.compactionId`（原始未知形）。
 */
export function isForeignCompactionId(compactionId: unknown): boolean {
  return typeof compactionId === 'string' && compactionId.length > 0
    && !compactionId.startsWith(ARGP_COMPACTION_ID_PREFIX)
}

/**
 * 外来压缩事务告警文案（让位时，每会话一次）：实证 + 让位范围 + 手动处理指引。
 * @param compactionId - 观察到的外来事务 compactionId（证据）。
 * @param presetId - 会话当前 preset id（可缺省，指引措辞随来源分叉）。
 */
export function foreignCompactionWarning(compactionId: string, presetId?: string | null): string {
  const onPreset = presetId !== undefined && presetId !== null
    ? '（当前会话 preset "' + presetId + '"：'
      + (isLikelyShippedPreset(presetId) ? '若为随宿主分发的 preset，' : '自定义/第三方 preset，')
      + '）'
    : ''
  return '[argp-preset-guard] 本会话日志检测到非 ARGP 压缩事务（compactionId="'
    + compactionId + '"）：宿主原生或第三方压缩引擎与本插件同写一张可见历史'
    + '（交替事务、各撕一遍前缀缓存）' + onPreset + '。'
    + 'ARGP 破坏性通道已对本会话让位（出口闸/浓缩/压力逃生/落地瘦身/手动 compact/overflow 恢复）；'
    + '召回三件套与 /argp 只读面保留。'
    + ' 手动处理：核对该会话所用 preset 的配置——若带 stock compaction 行'
    + '（compaction-basic / tool-result-pruner）或 compaction 组 isolate 块，手工摘除；'
    + '若为随宿主分发的 preset，把其 id 加入 scripts/generate-preset-overrides.ts 的 PRESETS 后重跑'
    + '（node --import ./scripts/ts-import-rewrite-loader.mjs scripts/generate-preset-overrides.ts [presetsDir]）。'
}

/**
 * 未覆盖 preset 的 advisory 文案（每会话一次，**不**让位）：风险说明 + 核对指引。
 * @param presetId - 不在 override 覆盖集内的 preset id。
 */
export function uncoveredPresetAdvisory(presetId: string): string {
  return '[argp-preset-guard] 会话运行于 preset "' + presetId
    + '"：不在本包 cordis.patch.yml 的 override 覆盖集内（自定义/其他插件贡献/宿主新增 preset 的常态）。'
    + '若该 preset 配置仍带 stock compaction 行（compaction-basic / tool-result-pruner）'
    + '或 compaction 组 isolate 块，宿主原生压缩将与 ARGP 同写一张可见历史。'
    + 'ARGP 不因 preset id 让位（无原生压缩组件的 preset 上 ARGP 是唯一引擎）；'
    + '一旦观察到外来压缩事务，破坏性通道整会话让位并另行告警。'
    + ' 手动处理：核对该 preset 配置（两行不在位且 compaction 组无 isolate 块即安全）；'
    + '若属随宿主分发的 preset，把 "' + presetId + '" 加入 scripts/generate-preset-overrides.ts 的 PRESETS 后重跑生成脚本。'
}

/**
 * 「像随宿主分发的 preset」启发式：仅影响告警措辞分叉，不参与任何判定。
 * 覆盖集里的 id 是宿主 shipped 名（standard/cordis/ptc…）——调用方拿不到覆盖集
 * 时的粗启发：短、小写、无路径/命名空间形态即视为可能 shipped。
 */
function isLikelyShippedPreset(presetId: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,23}$/i.test(presetId)
}
