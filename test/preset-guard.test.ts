/**
 * preset-guard 纯函数锁（冲突自检的判定面；引擎让位面在 logic-locks L12）：
 *   G1 打包锁：随包 cordis.patch.yml 必须解析出 standard/cordis/ptc 覆盖集
 *      （打包面或行形一旦漂形，advisory 面全体失明——此处必须先红）；
 *   G2 advisory 判定矩阵：裸 id 与 `preset-` 前缀等价、covered/uncovered 两翼；
 *   G3 出身判定：非 `argp-` 前缀 compactionId = 外来事务实证，`argp-` 自家与
 *      非字符串形态不判外来（让位闩的唯一证据面，判错方向 = 误伤或漏让位）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseCoveredPresetIds, isUncoveredPreset, isForeignCompactionId } from '../src/preset-guard.ts'

test('G1 打包锁：随包 cordis.patch.yml 解析出 override 覆盖集（含三个 shipped preset）', () => {
  const text = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const ids = parseCoveredPresetIds(text)
  assert.ok(ids.size > 0, 'override 行为空 ⇒ 引擎侧 fail-open，advisory 面失明')
  for (const preset of ['standard', 'cordis', 'ptc']) {
    assert.ok(ids.has(preset), '覆盖集必须含 shipped preset "' + preset + '"')
  }
})

test('G1b 纯函数形态：只认带 `preset-` 前缀的 id 行（缩进不敏感），无前缀行不误入', () => {
  // 缩进不敏感是刻意的：GENERATED override 行在顶格，而 shipped `- insert:` 包装里
  // 同一行形带 4 缩进（generate-preset-overrides.ts）；插件 id（compaction-basic 等）
  // 永不带 `preset-` 前缀，无前缀行（some-other/nested-thing）绝不计入覆盖集。
  const fixture = [
    'plugins:',
    '  - id: some-other',
    '- id: preset-alpha',
    '  config:',
    '    - id: nested-thing',
    '    - id: preset-beta',
  ].join('\n')
  assert.deepEqual([...parseCoveredPresetIds(fixture)].sort(), ['alpha', 'beta'])
})

test('G2 advisory 判定：covered 两形态（裸 id / preset- 前缀）均不提示，uncovered 提示', () => {
  const covered = parseCoveredPresetIds('- id: preset-standard\n- id: preset-ptc\n')
  assert.equal(isUncoveredPreset('standard', covered), false, '裸 id 命中')
  assert.equal(isUncoveredPreset('preset-standard', covered), false, '行 id 形态命中')
  assert.equal(isUncoveredPreset('quantum', covered), true, '自定义/第三方/新增 id ⇒ advisory 候选')
  assert.equal(isUncoveredPreset('preset-quantum', covered), true, '带前缀的 uncovered 同样 advisory')
})

test('G3 出身判定：非 argp- 前缀 compactionId = 外来实证，自家前缀与非字符串不判外来', () => {
  assert.equal(isForeignCompactionId('550e8400-e29b-41d4-a716-446655440000'), true,
    '宿主 compaction-basic 裸 UUID = 外来（实证方向）')
  assert.equal(isForeignCompactionId('some-third-party-engine-tx'), true,
    '第三方引擎的任意 id 同样不带 argp- 前缀')
  assert.equal(isForeignCompactionId('argp-graph-7d1f...'), false, '本包 prune-tx 自家 id')
  assert.equal(isForeignCompactionId('argp-anything'), false, 'argp- 前缀族整体视为自家')
  assert.equal(isForeignCompactionId(undefined), false, '非字符串不构成证据（不误闩）')
  assert.equal(isForeignCompactionId(''), false, '空串不构成证据')
})
