#!/usr/bin/env node
/**
 * 发布复核脚本：把 dist 挂到发布前缀下，以禁用缓存的请求头抓取工作台与图册，
 * 核对：
 *   1. 产物脚本/样式全部带发布前缀且可访问；
 *   2. 工作台深链（如 /atlas/release-a/profile）能回到应用入口；
 *   3. 图册进入/返回链接为相对链接，不跳站点根；
 *   4. 图册剖面分片不在首载请求里，只在模拟首次点击「查看沿线剖面」后才请求；
 *   5. 路由基座随前缀构建（深链兼容）。
 * 结果写入 dist/release-verification.json，并打印可登记到「发布轮次」模块的构建结果。
 *
 * 说明：本脚本在 HTTP 层模拟禁用缓存的浏览器（每个请求都带 no-cache 头并真实传输），
 * 不执行页面 JS；懒加载结论依据产物中的静态引用关系与分片可达性得出。
 *
 * 用法：node scripts/verify-release.mjs [--dist dist] [--base /atlas/release-a/] [--out dist/release-verification.json]
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
function argValue(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.resolve(root, argValue('dist', 'dist'))
const manifestPath = path.join(distDir, 'release-manifest.json')
if (!existsSync(manifestPath)) {
  console.error(`缺少 ${manifestPath}，请先执行 npm run build`)
  process.exit(1)
}
const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'))
const base = argValue('base', manifest.base || '/')
const outFile = path.resolve(root, argValue('out', path.join('dist', 'release-verification.json')))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const requests = []
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  let pathname = decodeURIComponent(url.pathname)
  requests.push({ url: pathname, cacheControl: req.headers['cache-control'] ?? null })
  if (!pathname.startsWith(base)) {
    res.writeHead(404).end('outside base')
    return
  }
  let rel = pathname.slice(base.length)
  if (rel === '' || rel.endsWith('/')) rel += 'index.html'
  let filePath = path.join(distDir, rel)
  if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
    // 深链回退：前缀下的非资产路径回退到应用入口，模拟发布环境的 SPA fallback
    if (!path.extname(rel)) {
      filePath = path.join(distDir, 'index.html')
    } else {
      res.writeHead(404).end('not found')
      return
    }
  }
  const body = await readFile(filePath)
  res.writeHead(200, {
    'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
    // 服务端按发布惯例对带哈希资产长缓存、对入口不缓存；复核请求侧始终禁用缓存
    'cache-control': filePath.includes(`${path.sep}assets${path.sep}`) ? 'max-age=31536000, immutable' : 'no-cache',
  })
  res.end(body)
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const NO_CACHE_HEADERS = { 'cache-control': 'no-cache', pragma: 'no-cache' }
async function fetchNoCache(urlPath) {
  const res = await fetch(`${origin}${urlPath}`, { headers: NO_CACHE_HEADERS })
  const text = await res.text()
  return { status: res.status, text, url: urlPath }
}

function collectStaticRefs(html) {
  const refs = []
  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) refs.push(match[1])
  for (const match of html.matchAll(/<link[^>]+href="([^"]+)"/g)) refs.push(match[1])
  return refs
}

function resolveRef(pagePath, ref) {
  return new URL(ref, `${origin}${pagePath}`).pathname
}

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok, detail })
}

try {
  // ── 工作台首载 ──────────────────────────────────────────────
  const workbench = await fetchNoCache(base)
  check('工作台入口可访问', workbench.status === 200, `GET ${base} → ${workbench.status}`)
  const workbenchRefs = collectStaticRefs(workbench.text).map((ref) => resolveRef(base, ref))
  for (const ref of workbenchRefs) {
    const res = await fetchNoCache(ref)
    check(`工作台静态请求带前缀且成功 ${ref}`, res.status === 200 && ref.startsWith(base), `GET ${ref} → ${res.status}`)
  }

  // ── 深链 ────────────────────────────────────────────────────
  const deepLink = await fetchNoCache(`${base}profile`)
  check(
    '工作台深链回退到应用入口',
    deepLink.status === 200 && deepLink.text.includes('id="app"'),
    `GET ${base}profile → ${deepLink.status}`,
  )

  // ── 路由基座随前缀 ──────────────────────────────────────────
  const appEntry = manifest.entries.app
  const appChunk = appEntry ? await fetchNoCache(`${base}${appEntry}`) : { status: 0, text: '' }
  check(
    '路由基座包含发布前缀（深链兼容）',
    appChunk.status === 200 && appChunk.text.includes(base.slice(0, -1) || '/'),
    appEntry ? `${appEntry} 中检索 ${base}` : '未找到 app 入口',
  )

  // ── 图册首载 ────────────────────────────────────────────────
  const atlasPath = `${base}desk.html`
  const atlas = await fetchNoCache(atlasPath)
  check('图册入口可访问', atlas.status === 200, `GET ${atlasPath} → ${atlas.status}`)
  const atlasRefs = collectStaticRefs(atlas.text).map((ref) => resolveRef(atlasPath, ref))
  for (const ref of atlasRefs) {
    const res = await fetchNoCache(ref)
    check(`图册静态请求带前缀且成功 ${ref}`, res.status === 200 && ref.startsWith(base), `GET ${ref} → ${res.status}`)
  }

  // ── 图册剖面懒加载：首载不得包含剖面分片 ─────────────────────
  const deskEntry = manifest.entries.desk
  const profileChunks = manifest.lazyChunks
    .filter((item) => item.parent === deskEntry)
    .map((item) => `${base}${item.file}`)
  const atlasInitialSet = new Set([atlasPath, ...atlasRefs])
  for (const chunkPath of profileChunks) {
    check(
      `剖面分片不在图册首载请求中 ${chunkPath}`,
      !atlasInitialSet.has(chunkPath),
      `首载请求：${[...atlasInitialSet].join(', ')}`,
    )
  }

  // ── 模拟首次点击「查看沿线剖面」：此时才请求剖面分片 ──────────
  const deskChunk = deskEntry ? await fetchNoCache(`${base}${deskEntry}`) : { status: 0, text: '' }
  for (const chunkPath of profileChunks) {
    const fileName = chunkPath.slice(base.length)
    const baseName = fileName.split('/').pop()
    check(
      `图册入口分片内保留剖面分片引用 ${fileName}`,
      // Vite 产物中动态导入为相对分片 URL（如 ./profile-XXXX.js），按文件名核对
      deskChunk.status === 200 && deskChunk.text.includes(baseName),
      '动态导入目标在点击时可解析',
    )
    const afterClick = await fetchNoCache(chunkPath)
    check(
      `首次点击后剖面分片可访问 ${chunkPath}`,
      afterClick.status === 200,
      `GET ${chunkPath} → ${afterClick.status}`,
    )
  }

  // ── 进入/返回链接不跳站点根 ─────────────────────────────────
  const rootHrefs = (html) =>
    [...html.matchAll(/href="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((href) => href.startsWith('/') && !href.startsWith(base))
  check(
    '工作台图册入口链接不跳站点根',
    rootHrefs(workbench.text).length === 0 && workbench.text.includes('href="./desk.html"'),
    `根级href：${rootHrefs(workbench.text).join(', ') || '无'}`,
  )
  check(
    '图册返回链接不跳站点根',
    rootHrefs(atlas.text).length === 0 && atlas.text.includes('href="./index.html"'),
    `根级href：${rootHrefs(atlas.text).join(', ') || '无'}`,
  )

  // ── 发布清单本身可访问（报告复核清单的证据来源） ──────────────
  const manifestReq = await fetchNoCache(`${base}release-manifest.json`)
  check('发布清单随产物可访问', manifestReq.status === 200, `GET ${base}release-manifest.json → ${manifestReq.status}`)
} finally {
  server.close()
}

const ok = checks.every((item) => item.ok)
const assetList = manifest.assets.map((item) => item.file).join(',')
const result = {
  ok,
  base,
  buildVersion: manifest.buildVersion,
  viteVersion: manifest.viteVersion,
  builtAt: manifest.builtAt,
  checkedAt: new Date().toISOString(),
  method: 'HTTP级复核：全部请求带 no-cache 头模拟禁用缓存的浏览器；懒加载依据产物静态引用关系与分片可达性判定',
  checks,
  requests,
  releaseRegistration: {
    发布轮次: '按发布轮次命名，如 release-b',
    构建版本: manifest.buildVersion,
    发布前缀: base,
    入口地址: `${base}index.html`,
    资产清单: assetList,
    发布时刻: manifest.builtAt.slice(0, 10),
  },
}
const { writeFile, mkdir } = await import('node:fs/promises')
await mkdir(path.dirname(outFile), { recursive: true })
await writeFile(outFile, `${JSON.stringify(result, null, 2)}\n`)

for (const item of checks) {
  console.log(`${item.ok ? '✓' : '✗'} ${item.name}${item.ok ? '' : ` —— ${item.detail}`}`)
}
console.log(`\n复核结论：${ok ? '全部通过' : '存在未通过项'}（${checks.filter((c) => c.ok).length}/${checks.length}）`)
console.log(`复核记录已写入 ${outFile}`)
console.log('\n可登记到「发布轮次」模块的构建结果（登记后执行发布上线即同步到报告复核清单）：')
console.log(JSON.stringify(result.releaseRegistration, null, 2))
process.exit(ok ? 0 : 1)
