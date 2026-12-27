// prerelease-check.mjs — 发布前置闸门 + tag 创建（P0.2 release 加固）
//
// 用法:
//   node scripts/prerelease-check.mjs            # 只检查：脏树 + 目标 tag 状态（release 流程第一步）
//   node scripts/prerelease-check.mjs --tag     # 检查通过后创建 annotated tag v<version>（幂等）
//   node scripts/prerelease-check.mjs --push    # publish 后单推：先 main 后 v<version>（逐 ref 显式推送）
//   node scripts/prerelease-check.mjs --push-main # 只推 main（推送闸前置：让远端 HEAD 长出 check runs）
//   node scripts/prerelease-check.mjs --wait-checks # 轮询远端推送检查面，4 枚全绿才放行 tag/publish
//
// 为什么用 spawnSync 而不是 shell:
//   旧 release 脚本 `git tag v$(node -p …)` 在 Windows cmd 下 $(…) 不展开（已实际踩坑），
//   且 `npm publish && git tag && git push` 三段 && 非原子：npm publish 先成功且不可重发，
//   随后 git tag 因 tag 已存在报 fatal、&& 链中断 ⇒ "npm 已发布但 tag/push 未完成"的半发布死局。
//   本脚本全部 git 调用走 spawnSync（直接 argv，不经 shell），version 用 fs 直读 package.json，
//   Windows cmd / Git Bash / Linux 行为完全一致，彻底避免 shell 展开问题。
//
// release 流程（package.json 的 "release"）:
//   prerelease:check → live → --push-main → --wait-checks → --tag → npm publish → --push
//   （单推形制：`git push origin main` 之后 `git push origin refs/tags/v<version>`——
//   绝不 `--tags` 全量推，历史遗留 tag 不得顺带出厂）
//   --wait-checks 是**完整推送检查面**闸（4 枚：check / matrix ubuntu / matrix windows /
//   preset-drift）：任一红、或缺一，即拒绝走到 tag/publish。2.7.0 的教训——只盯 CI 工作流、
//   漏掉独立 workflow 的 Preset drift，把 0.3 形 preset 快照发给了已切 0.4 的宿主。
//   把不可逆的 npm publish 放到可逆的 tag 之后:
//     - tag 不存在        → 创建 annotated tag（指向当前 HEAD）
//     - tag 已存在且指向 HEAD → 幂等跳过创建（上次 publish 失败的重跑场景，本次直接补完发布）
//     - tag 已存在但指向旧提交 → 拒绝（残留 tag，先删或 bump version）
//     - publish 之后唯一可能失败的是 push，可原样重跑，不再产生死局
//   脏树拒绝发布：npm publish 打包工作树、tag 指向 HEAD，脏树时二者分叉。
//
// 退出码: 0 = 通过 / tag 创建（或幂等跳过）成功；1 = 脏树 / 残留 tag / git 失败
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const wantTag = process.argv.includes('--tag')

function git(args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (r.error) {
    console.error(`[prerelease] 无法执行 git ${args.join(' ')}: ${r.error.message}`)
    process.exit(1)
  }
  return {
    status: r.status === null ? -1 : r.status,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
  }
}

function fail(msg) {
  console.error(`[prerelease] ${msg}`)
  process.exit(1)
}

// ── 1) 脏树检查：npm publish 打包工作树，tag 指向 HEAD，脏树时二者分叉 ──
const status = git(['status', '--porcelain'])
if (status.status !== 0) fail(`git status 失败: ${status.stderr}`)
if (status.stdout.length > 0) {
  console.error('[prerelease] 工作树不干净，拒绝发布（npm publish 打包工作树，tag 指向 HEAD，二者会分叉）:')
  for (const line of status.stdout.split('\n').filter(Boolean)) console.error('   ' + line)
  console.error('   → 先提交或暂存全部变更（含未跟踪文件），再运行 npm run release')
  process.exit(1)
}

// ── 2) version：fs 直读 package.json，不依赖 shell 的 $(node -p …) 展开 ──
let version
try {
  version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
} catch (e) {
  fail(`读取 package.json 的 version 失败: ${e.message}`)
}
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) {
  fail(`package.json 的 version 非法: ${String(version)}`)
}
// ── 2.5) /argp 状态命令展示的版本号必须跟随 package.json ──
// 1.10.0 起 `/argp` 会把 ARGP_STATUS_VERSION 打在状态首行；忘记同步 ⇒ 用户
// 看到的是上一个版本号，而这个漂移在任何测试里都不会红（测试断言用的是常量本身）。
const commandSrc = readFileSync(join(root, 'src/argp-command.ts'), 'utf8')
const versionConst = /export const ARGP_STATUS_VERSION = '([^']+)'/.exec(commandSrc)
if (versionConst === null) fail('src/argp-command.ts 未声明 ARGP_STATUS_VERSION')
if (versionConst[1] !== version) {
  fail(`版本号漂移: src/argp-command.ts 的 ARGP_STATUS_VERSION=${versionConst[1]} ≠ package.json 的 ${version}（/argp 会展示错误版本号，请同步该常量）`)
}

// ── 2.6) CHANGELOG 必须有本版本段 ──
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
if (!changelog.includes(`## [${version}]`) && !changelog.includes(`## ${version}`)) {
  fail(`CHANGELOG.md 缺少 ${version} 版本段（发版即文档，先补 CHANGELOG 再发布）`)
}

// ── 2.7) engines.dsh 与 dsh peer 线必须双向等价 ──
// 宿主 ≥0.2.1-rc.1 起 engines.dsh 单独决定 boot 准入、peerDependencies 整个被忽略。
// 两条声明一旦分叉：赢的是 engines.dsh，peer 变成误导文档（用户照 peer 判断兼容性会判错）。
// 注意 caret 展开细节：^0.2.0-rc.1 = ">=0.2.0-rc.1 <0.3.0-0"，engines.dsh 必须写
// <0.3.0-0 而非 <0.3.0，否则 0.3.0-alpha.1 这类 next-major 预发布两线答案不一致。
{
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const enginesDsh = pkg.engines?.dsh
  if (typeof enginesDsh !== 'string' || enginesDsh.trim() === '') {
    fail('package.json 缺 engines.dsh 声明（宿主 ≥0.2.1-rc.1 的官方兼容性契约，缺失时回落 peer 判定且市场页无法渲染兼容标签）')
  }
  let semver
  try {
    semver = (await import('semver')).default
  } catch {
    fail('无法加载 semver（等价锁依赖本仓 node_modules 的 semver，先 npm install）')
  }
  const dshPeers = Object.entries(pkg.peerDependencies ?? {}).filter(
    (n) => n[0] === '@deepseek-ai/dsh' || n[0].startsWith('@deepseek-ai/dsh-'),
  )
  for (const [peerName, peerRange] of dshPeers) {
    let equivalent = false
    try {
      equivalent =
        semver.subset(peerRange, enginesDsh, { includePrerelease: true }) &&
        semver.subset(enginesDsh, peerRange, { includePrerelease: true })
    } catch (e) {
      fail(`semver.subset 解析失败（${peerName}: "${peerRange}" vs engines.dsh: "${enginesDsh}"）: ${e.message}`)
    }
    if (!equivalent) {
      fail(`兼容性声明分叉: ${peerName}="${peerRange}" 与 engines.dsh="${enginesDsh}" 不等价（新宿主上 engines.dsh 单独决定准入，peer 会成误导文档；改到两线互相 subset 或同步放宽）`)
    }
  }
}

// ── 2.8) cordis.patch.yml 组件行 name 必须是裸包名（1.10.1 客户端半截肢回归锁）──
// 浏览器 loader 的 resolveMeta→locatePkgJson 用 exactPackageSpecifier(rowName) 定位
// 客户端半；该函数对任何含 '/' 的子路径返回 undefined（源码注释：subpath rows
// "permanently not a client row"）。1.10.1 曾把行 name 改成 dsh-argp/engine 做双层
// 元数据，直接导致设置页 ARGP tab + 聊天 cites 过滤器整体消失，且 readPluginMeta
// 重验（只验显示元数据）测不出来。此处锁死：insert 行 name 必须逐字符等于包名。
{
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const patchText = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  // 只匹配我们自己那行 insert（`- id: dsh-argp` 后的第一个 name:）；
  // 补丁内 preset override 段的宿主行（含 @scope/pkg/subpath、cordis:group）不受此契约约束。
  const rowMatch = /- id:\s*dsh-argp\s*\n\s*name:\s*(\S+)/m.exec(patchText)
  if (rowMatch === null) {
    fail('cordis.patch.yml 里找不到 `- id: dsh-argp` + `name:` 组件行（格式变了？回归锁需同步更新）')
  } else if (rowMatch[1] !== pkg.name) {
    fail(
      `cordis.patch.yml 组件行 name="${rowMatch[1]}" 不等于裸包名 "${pkg.name}"：` +
        '子路径行会被浏览器 loader 判为"永不是客户端行"，client half（设置卡片+cites 过滤器）静默消失',
    )
  }
}

// ── 2.9) cordis.patch.yml 的提示词模板变量必须在宿主注册集内 ──
// 0.2.1 起宿主把工作目录从「提示词变量」改成 working-directory 服务注入的
// 非插值 context（system-prompt README：custom persona templates must not
// depend on a built-in {{cwd}} variable）；组装期只剩 model-selection 注入的
// provider/model 两个变量，写任何其它名字会在**任何模型请求之前**抛错，
// 表现为"本轮运行失败"。1.10.1 前我们照抄了宿主旧 preset 的
// `suffix: Your working directory is ...` 子句，0.2.1 上每轮必炸。锁死白名单。
{
  const REGISTERED_PROMPT_VARIABLES = ['model', 'provider']
  const patchText = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const used = [...patchText.matchAll(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g)].map((m) => m[1])
  for (const name of new Set(used)) {
    if (!REGISTERED_PROMPT_VARIABLES.includes(name)) {
      fail(
        `cordis.patch.yml 引用了未注册的提示词变量 {{${name}}}（宿主只注册 ` +
          `${REGISTERED_PROMPT_VARIABLES.join('/')}）：组装期插值会直接抛错，本轮运行失败`,
      )
    }
  }
}

const tag = `v${version}`

// ── 3) 目标 tag 状态 ──
const head = git(['rev-parse', 'HEAD'])
if (head.status !== 0) fail(`git rev-parse HEAD 失败: ${head.stderr}`)
const verify = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`])
const tagExists = verify.status === 0
let tagCommit = null
if (tagExists) {
  const peel = git(['rev-parse', `refs/tags/${tag}^{commit}`])
  if (peel.status !== 0) fail(`解析 tag ${tag} 指向的 commit 失败: ${peel.stderr}`)
  tagCommit = peel.stdout
}

if (tagExists && tagCommit !== head.stdout) {
  // 残留 tag：指向的 commit 不是当前 HEAD
  console.error(`[prerelease] 目标 tag ${tag} 已存在，但指向 ${tagCommit}，而当前 HEAD 是 ${head.stdout}（残留 tag）:`)
  console.error(`   - 若 ${version} 尚未 npm publish：删除残留 tag 后重试 → git tag -d ${tag} && npm run release`)
  console.error(`     （若该 tag 已推送到远端，还需 → git push origin :refs/tags/${tag}）`)
  console.error(`   - 若 ${version} 已 npm publish：不要删 tag 重发（npm 不可重发同版本），bump package.json 的 version 后重新走 release`)
  process.exit(1)
}

if (wantTag) {
  if (tagExists) {
    console.log(`[prerelease] tag ${tag} 已存在且指向 HEAD，幂等跳过创建（若该版本已发布，npm publish 会被 npm 拒绝；若是上次 publish 失败残留，本次将补完发布）`)
  } else {
    const r = git(['tag', '-a', tag, '-m', `release: ${tag}`])
    if (r.status !== 0) fail(`创建 tag ${tag} 失败: ${r.stderr}`)
    console.log(`[prerelease] 已创建 annotated tag ${tag} → ${head.stdout}`)
  }
} else if (tagExists) {
  console.log(`[prerelease] 注意: tag ${tag} 已存在且指向 HEAD（该版本可能已发布过，或为上次 publish 失败残留；release 流程会幂等处理）`)
} else {
  console.log(`[prerelease] ok: 工作树干净，tag ${tag} 尚未创建，可以发布`)
}

// ── 4) --push：publish 后单推（R 批三 S9：替换 `git push origin main --tags`）──
// 绝不 `--tags` 全量推——历史遗留/试验 tag 不得顺带出厂；逐 ref 显式推：
// 先主线（可重跑幂等），再本版本 tag（--tag 段已验其存在且指向 HEAD，缺则拒推）。
if (process.argv.includes('--push')) {
  if (!tagExists) fail(`--push 要求 tag ${tag} 已存在（先跑 --tag 段；发布流程天然满足）`)
  const pushMain = git(['push', 'origin', 'main'])
  if (pushMain.status !== 0) fail(`git push origin main 失败: ${pushMain.stderr}`)
  const pushTag = git(['push', 'origin', `refs/tags/${tag}`])
  if (pushTag.status !== 0) fail(`git push origin refs/tags/${tag} 失败: ${pushTag.stderr}`)
  console.log(`[prerelease] 单推完成: origin/main（或已同步）+ origin/${tag}`)
}

// ── 5) --push-main：推送闸前置——先把 main 推到 origin ──
// --wait-checks 查的是**远端 HEAD** 的 check runs；本地 HEAD 没推上去就什么都查不到。
// 先推 main（幂等：远端已同步时 git 返回 Everything up-to-date），再进闸。
if (process.argv.includes('--push-main')) {
  const pushMain = git(['push', 'origin', 'main'])
  if (pushMain.status !== 0) fail(`git push origin main 失败: ${pushMain.stderr}`)
  console.log('[prerelease] main 已同步到 origin（推送闸前置完成）')
}

// ── 6) --wait-checks：完整推送检查面（4 枚）全绿才放行 tag/publish ──
// 为什么机械化成闸：2.7.0 发布时人只盯了 CI 工作流（check + 两枚 matrix），漏掉独立
// workflow 的 Preset drift——那正是当时唯一红的一枚，而它拦的恰是「preset 快照对
// 0.4.0-rc.1 漂移」这种发出去才会咬人的缺陷。检查面从此不靠人记：
//   必含 = check / preset-drift / matrix(ubuntu-latest…) / matrix(windows-latest…)
//   任一枚 completed 且结论为坏 ⇒ 立即判红（不等超时）
//   必含项缺席 ⇒ 继续等（远端刚推、runs 尚未注册是瞬态），直到超时判红
//   额外出现的 check run（矩阵加格、新 workflow）同在「任一坏」面上，不会静默漏网
const REQUIRED_CHECKS = [
  { kind: 'exact', name: 'check' },
  { kind: 'exact', name: 'preset-drift' },
  { kind: 'prefix', name: 'matrix (ubuntu-latest' },
  { kind: 'prefix', name: 'matrix (windows-latest' },
]
const BAD_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'])
const GREEN_CONCLUSIONS = new Set(['success', 'skipped', 'neutral'])

function parseGitHubRepo(remoteUrl) {
  // 三种形都要认：https://github.com/o/r.git、git@github.com:o/r.git、
  // ssh://git@ssh.github.com:443/o/r.git（本机 HTTPS push 被干扰时的 443 备用端口，
  // 见 CONTRIBUTING「换设备后重建凭证」——带 :port 的形此前不认，闸会误判「无 GitHub 远端」）
  const m = /github\.com(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\s*$/.exec((remoteUrl ?? '').trim())
  return m ? { owner: m[1], repo: m[2] } : null
}

async function fetchCheckRuns(owner, repo, sha) {
  const url = `https://api.github.com/repos/${owner}/${repo}/commits/${sha}/check-runs?per_page=100`
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-argp-prerelease-check' }
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  if (res.status === 403 || res.status === 429) {
    throw new Error(`GitHub API 限流（${res.status}）：设 GH_TOKEN/GITHUB_TOKEN 或调大 ARGP_CHECK_POLL_MS`)
  }
  if (!res.ok) throw new Error(`GitHub API ${res.status} ${res.statusText} ← ${url}`)
  const body = await res.json()
  return Array.isArray(body.check_runs) ? body.check_runs : []
}

const isGreen = (r) => r.status === 'completed' && GREEN_CONCLUSIONS.has(r.conclusion)

if (process.argv.includes('--wait-checks')) {
  const remote = git(['remote', 'get-url', 'origin'])
  if (remote.status !== 0) fail(`git remote get-url origin 失败: ${remote.stderr}`)
  const parsed = parseGitHubRepo(remote.stdout)
  if (parsed === null) fail(`无法从 origin URL 解析 owner/repo（${remote.stdout}）——推送闸需要 GitHub 远端`)
  const sha = head.stdout
  const pollMs = Math.max(5_000, Number(process.env.ARGP_CHECK_POLL_MS ?? 60_000))
  const timeoutMs = Math.max(60_000, Number(process.env.ARGP_CHECK_TIMEOUT_MS ?? 45 * 60_000))
  const startedAt = Date.now()
  console.log(`[prerelease] 推送检查面 @ ${parsed.owner}/${parsed.repo}@${sha.slice(0, 7)}（轮询 ${Math.round(pollMs / 1000)}s，超时 ${Math.round(timeoutMs / 60000)}min）`)
  let lastLine = ''
  let netErrors = 0
  for (;;) {
    let runs
    try {
      runs = await fetchCheckRuns(parsed.owner, parsed.repo, sha)
      netErrors = 0
    } catch (e) {
      // 网络抖动（本机 api.github.com 间歇 connect timeout）不直接判死：连续 5 次才认，
      // 单次失败等下一轮——否则一次连接抖动就能打断一整条其余全绿的发布链。
      netErrors += 1
      if (netErrors >= 5) fail(`推送检查查询连续 ${netErrors} 次失败: ${e.message}`)
      console.warn(`[prerelease] 推送检查查询失败（${netErrors}/5）: ${e.message}`)
      if (Date.now() - startedAt > timeoutMs) fail('等待推送检查超时（查询持续失败）')
      await new Promise((resolve) => setTimeout(resolve, pollMs))
      continue
    }
    const line = runs.map((r) => `${r.name}=${r.status}${r.conclusion ? '/' + r.conclusion : ''}`).join(' | ')
    if (line !== lastLine) {
      console.log(`[prerelease] ${line || '(远端尚无 check runs)'}`)
      lastLine = line
    }
    const bad = runs.find((r) => r.status === 'completed' && BAD_CONCLUSIONS.has(r.conclusion))
    if (bad) fail(`推送检查判红: ${bad.name} = ${bad.conclusion}（${bad.html_url}）`)
    const matched = REQUIRED_CHECKS.map((req) => ({
      req,
      runs: runs.filter((r) => (req.kind === 'exact' ? r.name === req.name : r.name.startsWith(req.name))),
    }))
    const missing = matched.filter((m) => m.runs.length === 0).map((m) => m.req.name)
    const notGreen = runs.filter((r) => !isGreen(r))
    if (runs.length > 0 && missing.length === 0 && notGreen.length === 0) {
      console.log(`[prerelease] 推送检查面全绿（${runs.length} 枚）：${runs.map((r) => r.name).join('、')}`)
      break
    }
    if (Date.now() - startedAt > timeoutMs) {
      const detail = [
        missing.length > 0 ? `缺 ${missing.join('、')}` : '',
        notGreen.length > 0 ? `未绿 ${notGreen.map((r) => `${r.name}=${r.status}${r.conclusion ? '/' + r.conclusion : ''}`).join('、')}` : '',
      ].filter(Boolean).join('；')
      fail(`等待推送检查超时（${Math.round(timeoutMs / 60000)}min）：${detail || '无 check runs'}`)
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
