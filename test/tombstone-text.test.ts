/**
 * S10 墓碑文法判据锁批（R 批三，2026-12-09；TXN-32 语法判据补锁）。
 *
 * 病灶（R 批三 C 组实锤）：TXN-32「墓碑归并文法」的锁是 ④号锁——它锁的是**归并结果的
 * 文本等值**（consolidateTombstones 的聚合占位串），判据函数 `isMergeableTombstoneText`
 * 本身零直接锁：文法三态（可并正例 / 冒号族工具占位符不可并 / 前缀相邻串防误判）此前
 * 只在 prose 消费侧（planProseEviction ③）经一枚正例间接经过，负例面裸奔。改动
 * tombstone-text.ts 的三个判据分支（前缀邻接字符类、冒号族排除、seq= 家族串）任一一处
 * 翻面，既有 505 锁面全绿——本批把判据本身钉死。
 *
 * 锁台账（TT；对齐 mutate.mjs EV-TT1/2）：
 *  TT1 可并正例：空格族 + recall_pruned ⇒ true（trimStart 不干扰）。
 *  TT2 冒号族负例：'[elided:…]' 工具占位符即便含 recall_pruned 也不可并（EV-TT2 判红位）。
 *  TT3 前缀相邻防误判：'[elidedFoo…' 与恰 8 字符前缀不算墓碑（EV-TT1 判红位）。
 *  TT4 isFactorTombstoneText 双路：' seq=' 家族 + 尾句齐备才 true；冒号族/尾句缺位假。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMergeableTombstoneText, isFactorTombstoneText } from '../src/tombstone-text.ts'

test('TT1 可并文法正例：空格族墓碑带 recall_pruned ⇒ 可并（trimStart 变体照常）', () => {
  assert.equal(isMergeableTombstoneText('[elided seq=9; recall_pruned(9) for detail]'), true)
  assert.equal(isMergeableTombstoneText('[elided seq=3..7; recall_pruned(read) 原文在 append-only 日志]'), true)
  assert.equal(isMergeableTombstoneText('  \n [elided seq=9; recall_pruned(9)]'), true,
    '前导空白变体（宿主注入面常有缩进）不得漂出文法')
})

test('TT2 冒号族负例：[elided:…] 工具占位符不可并，recall_pruned 不豁免（EV-TT2 判红位）', () => {
  assert.equal(isMergeableTombstoneText('[elided:read seq=9; recall_pruned(read)]'), false,
    '冒号族=工具输出原位占位符——被并入摘要段即破坏头尾原位语义')
  assert.equal(isMergeableTombstoneText('[elided:tool-read seq=9..12]'), false)
})

test('TT3 前缀相邻防误判：[elidedFoo… 与恰前缀串不算墓碑（EV-TT1 判红位）', () => {
  assert.equal(isMergeableTombstoneText('[elidedFoo seq=9; recall_pruned(9)]'), false,
    '第 9 字符非空格/冒号 ⇒ 前缀邻接串必须拒（用户正文可含 [elided 字样）')
  assert.equal(isMergeableTombstoneText('[elided]'), false, '恰 8 字符前缀（charAt 为空串）不算')
  assert.equal(isMergeableTombstoneText('[elided'), false, '裸前缀不算')
  assert.equal(isMergeableTombstoneText('普通正文提到 recall_pruned(9) 与 [elided seq= 不算墓碑'), false,
    '前缀不在串首 ⇒ 非墓碑，recall_pruned 字样不得反向拉起')
})

test('TT4 isFactorTombstoneText 双路：seq= 家族 + append-only 尾句齐备才真', () => {
  assert.equal(isFactorTombstoneText('[elided seq=3..5; recall_pruned(read) 原文在 append-only 日志]'), true)
  assert.equal(isFactorTombstoneText(' [elided seq=3] 原文在 append-only 日志]'), true, '前导空格 + 短形照常')
  assert.equal(isFactorTombstoneText('[elided:read seq=3] 原文在 append-only 日志]'), false,
    '冒号族不属于 seq= 家族')
  assert.equal(isFactorTombstoneText('[elided seq=3; 无尾句变体'), false, '尾句缺位不算')
  assert.equal(isFactorTombstoneText('[elidedFoo seq=3] 原文在 append-only 日志]'), false, '邻接串防误判同判据')
})
