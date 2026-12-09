import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'release'
export const ENTITY = '发布轮次'
export const NAME = '发布轮次'
export const OPERATION_TERM = '发布上线'
export const FIELDS = ['发布轮次', '构建版本', '发布前缀', '入口地址', '资产清单', '发布时刻', '登记编号', '负责人', '生效版本', '附注']
export const REQUIRED_FIELDS = ['发布轮次', '构建版本', '发布前缀', '入口地址', '资产清单', '发布时刻']
export const STATUS_ORDER = ['草稿', '待确认', '已发布', '已回滚']
export const ACTION_RULES: Record<string, string> = { '发布上线': '已发布', '提交确认': '待确认', '回滚发布': '已回滚' }

/** 覆盖版本允许精确版本（1.3.0）或 x 通配（1.2.x），用于核对报告与轮次是否同版。 */
export function versionCoveredByBuild(covered: string, build: string): boolean {
  const c = covered.trim()
  const b = build.trim()
  if (!c || !b) return true
  if (c.endsWith('.x')) return b.startsWith(`${c.slice(0, -1)}`)
  return c === b
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const round = (values['发布轮次'] || '').trim()
  if (round && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(round)) {
    warnings.push('发布轮次只能包含字母、数字、点、下划线与连字符')
  }
  const build = (values['构建版本'] || '').trim()
  if (build && !/^\d+\.\d+\.\d+$/.test(build)) {
    warnings.push('构建版本格式应为x.y.z')
  }
  const prefix = (values['发布前缀'] || '').trim()
  if (prefix && (!prefix.startsWith('/') || !prefix.endsWith('/'))) {
    warnings.push('发布前缀应以/开头并以/结尾')
  }
  const entry = (values['入口地址'] || '').trim()
  if (entry && prefix && prefix.startsWith('/') && !entry.startsWith(prefix)) {
    warnings.push(`入口地址应位于发布前缀${prefix}之下`)
  }
  const publishedAt = (values['发布时刻'] || '').trim()
  if (publishedAt && !/\d{4}-\d{2}-\d{2}/.test(publishedAt)) {
    warnings.push('发布时刻格式应为YYYY-MM-DD')
  }
  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^RELE-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为RELE-XXXX')
  }
  const rows = listRows(MODULE)
  if (registeredId && rows.some((row) => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }
  // 一个轮次只登记一行：回滚不删行，靠状态区分，保证旧报告仍按轮次定位证据
  if (round && rows.some((row) => row['发布轮次'] === round)) {
    warnings.push(`发布轮次 ${round} 已登记，同一轮次只保留一行证据`)
  }
  return missing.length ? missing : warnings
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const build = (values['构建版本'] || '').trim()
  if (build) {
    const baselines = listRows('baseline')
    if (baselines.length && !baselines.some((row) => String(row['基线版本'] || '').includes(build))) {
      issues.push(`构建版本"${build}"在性能基线模块中未找到`)
    }
    const profiles = listRows('profile')
    if (profiles.length && !profiles.some((row) => String(row['生效版本'] || '').includes(build))) {
      issues.push(`构建版本"${build}"在剖析剖面模块中未找到`)
    }
  }
  return issues
}

export function aggregations(rows: EntryRow[]) {
  const published = rows.filter((row) => row.status === '已发布').length
  const rolledBack = rows.filter((row) => row.status === '已回滚').length
  const withEvidence = rows.filter(
    (row) => String(row['入口地址'] || '').trim() && String(row['资产清单'] || '').trim(),
  ).length
  return {
    publishedRounds: published,
    rolledBackRounds: rolledBack,
    roundsWithEvidence: withEvidence,
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}聚合快照`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
    aggregations: aggregations(rows),
  }
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  const publishedByBuild = new Map<string, string[]>()
  for (const row of rows) {
    if (row.status !== '已发布') continue
    const build = String(row['构建版本'] || '')
    const list = publishedByBuild.get(build) ?? []
    list.push(String(row['发布轮次'] || ''))
    publishedByBuild.set(build, list)
  }
  for (const [build, rounds] of publishedByBuild) {
    if (rounds.length > 1) {
      anomalies.push({ rowId: 0, message: `构建版本"${build}"在${rounds.length}个轮次（${rounds.join('、')}）中同时处于已发布` })
    }
  }
  return anomalies
}
