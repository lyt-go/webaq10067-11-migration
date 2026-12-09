/**
 * 发布轮次 × 性能报告复核清单的联动用例。
 * 数据层在无 window 环境下走内存态，可直接在 node 里跑完整流转。
 * 运行：npm run test:release
 */
import assert from 'node:assert/strict'

import { createEntry, listEntries, resetModule, runAction } from '@/api/local-service'
import { listRows } from '@/data/local-store'

function reportByReg(reg: string) {
  const row = listRows('report').find((item) => item['登记编号'] === reg)
  assert.ok(row, `应存在报告 ${reg}`)
  return row
}

function releaseByRound(round: string) {
  const row = listRows('release').find((item) => item['发布轮次'] === round)
  assert.ok(row, `应存在发布轮次 ${round}`)
  return row
}

// 环境复位到种子数据
resetModule('report')
resetModule('release')

// ── 1. 旧性能报告里的发布证据保留 ─────────────────────────────
const legacy = reportByReg('REPO-0003')
assert.equal(legacy['发布轮次'], 'release-a')
assert.ok(String(legacy['复核清单']).includes('/atlas/release-a/index.html'), '旧报告应带着旧发布入口')
assert.ok(String(legacy['复核清单']).includes('assets/profile-Dx3Mn7Pz.js'), '旧报告应带着旧剖面分片证据')

// ── 2. 新版构建（Vite 6）登记为 release-b 并发布上线 ──────────
const relB = createEntry('release', {
  发布轮次: 'release-b',
  构建版本: '1.4.0',
  发布前缀: '/atlas/release-b/',
  入口地址: '/atlas/release-b/index.html',
  资产清单: 'assets/app-NEW1.js,assets/desk-NEW2.js,assets/profile-NEW3.js',
  发布时刻: '2026-12-09',
  登记编号: 'RELE-0002',
  负责人: 'wangwu',
  生效版本: '1.4.0',
  附注: 'Vite 6 构建',
})
assert.ok(relB.ok, relB.message)

// 正在核对的新版报告：钉住 release-b，先提交确认
const repB = createEntry('report', {
  报告标题: '新版图册性能复核',
  覆盖版本: '1.4.0',
  生成时刻: '2026-12-09',
  发布轮次: 'release-b',
  复核清单: '',
  登记编号: 'REPO-0005',
  负责人: 'lisi',
  生效版本: '1.4.0',
  附注: '',
})
assert.ok(repB.ok, repB.message)
runAction('report', Number(reportByReg('REPO-0005').id), '提交确认')

// 发布上线 → 构建结果同步到钉住本轮的报告复核清单
const publish = runAction('release', Number(releaseByRound('release-b').id), '发布上线')
assert.ok(publish.ok, publish.message)
assert.ok(publish.message.includes('已同步1份'), `应只同步1份报告：${publish.message}`)

const repBSynced = reportByReg('REPO-0005')
assert.ok(String(repBSynced['复核清单']).includes('/atlas/release-b/index.html'), '新报告复核清单应定位 release-b 入口')
assert.ok(String(repBSynced['复核清单']).includes('assets/profile-NEW3.js'), '新报告复核清单应带 release-b 剖面分片')
assert.equal(releaseByRound('release-b').status, '已发布')
assert.equal(releaseByRound('release-b').pending, false, '已发布应算办结')

// ── 3. 新版可访问后，旧报告仍定位它原来使用的发布资产 ──────────
const legacyAfterNew = reportByReg('REPO-0003')
assert.ok(String(legacyAfterNew['复核清单']).includes('/atlas/release-a/index.html'), '旧报告不得被新版同名入口替换')
assert.ok(!String(legacyAfterNew['复核清单']).includes('release-b'), '旧报告不得混入新版轮次')

// ── 4. 回滚 release-b：轮次证据保留，报告不被改挂 ─────────────
const rollback = runAction('release', Number(releaseByRound('release-b').id), '回滚发布')
assert.ok(rollback.ok, rollback.message)
const relBRolled = releaseByRound('release-b')
assert.equal(relBRolled.status, '已回滚')
assert.equal(relBRolled.abnormal, true, '回滚属负向动作')
assert.equal(relBRolled['入口地址'], '/atlas/release-b/index.html', '回滚不删入口证据')
assert.ok(String(relBRolled['资产清单']).includes('assets/profile-NEW3.js'), '回滚不删资产证据')

// 按旧报告查看剖面：旧报告仍指向 release-a 的入口与资产
const legacyFinal = reportByReg('REPO-0003')
assert.ok(String(legacyFinal['复核清单']).includes('/atlas/release-a/index.html'))
assert.ok(String(legacyFinal['复核清单']).includes('assets/profile-Dx3Mn7Pz.js'))

// 正在核对的新版报告不因回滚被登记到旧版本
const repBFinal = reportByReg('REPO-0005')
assert.equal(repBFinal['发布轮次'], 'release-b')
assert.ok(String(repBFinal['复核清单']).includes('release-b'), '新报告复核清单仍钉在 release-b')
assert.ok(!String(repBFinal['复核清单']).includes('release-a'), '新报告不得被改挂到旧轮次')

// ── 5. 登记防线：新版报告不能挂到旧轮次 ───────────────────────
const mismatched = createEntry('report', {
  报告标题: '错配轮次的报告',
  覆盖版本: '1.4.0',
  生成时刻: '2026-12-09',
  发布轮次: 'release-a',
  复核清单: '',
  登记编号: 'REPO-0006',
  负责人: 'lisi',
  生效版本: '1.4.0',
  附注: '',
})
assert.equal(mismatched.ok, false, '覆盖版本与轮次构建版本不一致应阻断')
assert.ok(mismatched.message.includes('不一致'), mismatched.message)

// ── 6. 轮次唯一：同一轮次只保留一行证据 ───────────────────────
const dupRound = createEntry('release', {
  发布轮次: 'release-a',
  构建版本: '1.3.0',
  发布前缀: '/atlas/release-a/',
  入口地址: '/atlas/release-a/index.html',
  资产清单: 'assets/index-Bk5R2mVp.js',
  发布时刻: '2025-12-02',
  登记编号: 'RELE-0003',
  负责人: 'wangwu',
  生效版本: '1.3.0',
  附注: '',
})
assert.equal(dupRound.ok, false)
assert.ok(dupRound.message.includes('已登记'), dupRound.message)

// ── 7. 入口必须位于发布前缀之下 ───────────────────────────────
const badEntry = createEntry('release', {
  发布轮次: 'release-c',
  构建版本: '1.4.0',
  发布前缀: '/atlas/release-c/',
  入口地址: '/index.html',
  资产清单: 'assets/app-X.js',
  发布时刻: '2026-12-09',
  登记编号: 'RELE-0004',
  负责人: 'wangwu',
  生效版本: '1.4.0',
  附注: '',
})
assert.equal(badEntry.ok, false)
assert.ok(badEntry.message.includes('发布前缀'), badEntry.message)

// ── 8. 列表与复核清单计数 ─────────────────────────────────────
const releasePage = listEntries('release')
assert.equal(releasePage.total, 2, 'release-a 与 release-b 两轮')
const syncedCount = listRows('report').filter((row) => String(row['复核清单'] || '').trim()).length
assert.equal(syncedCount, 3, 'REPO-0003/0004 旧证据 + REPO-0005 新同步')

console.log('发布轮次 × 复核清单联动用例全部通过（8 组断言）')
