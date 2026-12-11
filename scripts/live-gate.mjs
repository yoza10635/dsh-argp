#!/usr/bin/env node
/**
 * 活体层发布闸（test:live 铁律脚本化，2026-12-11 发布链补闸批）。
 *
 * 铁律（audit-source-truth §7.3 第二例）：「门控掉的测试等于没有测试——活体层必须
 * 每次发布真跑（npm run test:live），跑不动要在发布记录里写明原因」。此前铁律只在
 * 文档里活着，发布链（release = prerelease:check → --tag → publish → --push）没有任何
 * 一步执行或记录它 ⇒ 断档只能靠人记性（MET-4 实锤：三批收口无活体无原因）。
 *
 * 本闸把铁律变成机制，插在 `--tag` 之前（可逆段内，tag 未建、publish 未发）：
 *   - 端点可达 ⇒ 真跑 `npm run test:live` 并以其实跑退出码过闸；失败判红不放行
 *     （失败要修不要理由——「写明原因」只豁免跑不了，不豁免跑不过）。
 *   - 端点不可达/未配置/模型列表空 ⇒ 必须给 `ARGP_LIVE_SKIP_REASON=<原因>`；
 *     闸把「SKIPPED + 原因 + 端点 + 版本」追加进发布记录 `release-post-draft.md`
 *     （发布记录的落点即「写明原因」的机械兑现），无原因判红。
 *   - 探测与 `test/integration-live.test.ts:76-87` 同形（`/models` + 4s 超时 +
 *     空列表同判不可跑），闸与测试对「可达」的定义不留两本账。
 *
 * 用法：`npm run live`（release 链自动携带；手工预检亦直接跑）。
 * 退出码：0 = 真跑通过 / 有原因的跳过已入账；1 = 真跑失败 / 不可达且无原因 / 跑不了报错。
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const DRAFT = join(root, 'release-post-draft.md')
const url = (process.env.ARGP_ITEST_LLM || 'http://127.0.0.1:1234/v1').replace(/\/+$/, '')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version

function record(line) {
  appendFileSync(DRAFT, line + '\n', 'utf8')
  console.log('[live-gate] 发布记录入账 → release-post-draft.md')
}

// ── 1) 可达性探测（与 integration-live 同形：/models + 4s 超时 + 空列表判不可跑）──
let probe = ''
try {
  const res = await fetch(url + '/models', { signal: AbortSignal.timeout(4000) })
  if (!res.ok) probe = `HTTP ${res.status}`
  else {
    const data = await res.json().catch(() => null)
    const served = Array.isArray(data?.data) ? data.data.map((m) => m?.id).filter(Boolean).join(',') : ''
    probe = served === '' ? '可达但模型列表为空' : ''
  }
} catch (e) {
  probe = `不可达：${e.message}`
}

if (probe === '') {
  // ── 2) 可达 ⇒ 真跑，实跑退出码即闸判据 ──
  console.log(`[live-gate] 端点可达（${url}），真跑 npm run test:live …`)
  const r = spawnSync('npm', ['run', 'test:live'], { cwd: root, stdio: 'inherit', shell: true })
  const verdict = r.status === 0 ? 'PASS' : `FAIL(exit=${r.status}${r.signal ? ' ' + r.signal : ''})`
  record(`- [live-gate] ${new Date().toISOString()} v${version} @${url} 真跑 ${verdict}`)
  if (r.status !== 0) {
    console.error('[live-gate] 活体真跑失败判红——失败要修不要理由（铁律的「写明原因」只豁免跑不了，不豁免跑不过）')
    process.exit(1)
  }
  console.log('[live-gate] 活体真跑通过')
  process.exit(0)
}

// ── 3) 不可达 ⇒ 无原因不放行，有原因入账后放行 ──
console.error(`[live-gate] 端点 ${url} ${probe} ⇒ 本次发布不可跑活体`)
const reason = (process.env.ARGP_LIVE_SKIP_REASON ?? '').trim()
if (reason === '') {
  console.error('[live-gate] 铁律：跑不动要在发布记录里写明原因——恢复端点后重跑，或显式给出原因：')
  console.error('  ARGP_LIVE_SKIP_REASON="<原因>" npm run live（原因会追加进 release-post-draft.md 发布记录）')
  process.exit(1)
}
record(`- [live-gate] ${new Date().toISOString()} v${version} @${url} SKIPPED（${probe}）原因：${reason}`)
console.log(`[live-gate] 有原因跳过已入账：${reason}`)
