import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Line, Role, Snapshot } from './protocol'

function file(path: string, limit = Infinity): boolean {
  try {
    const status = lstatSync(path)
    if (!status.isFile() || status.size > limit || realpathSync(path) !== path) {
      throw new Error('Lines 文件不可用或位于工作区之外。')
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function project(orca: OrcaWorkerApi) {
  const context = await orca.host.call('workspace.readContext')
  if (!context?.workspaceId) return null
  const { workspaces } = await orca.host.call('workspace.list')
  const workspace = workspaces.find((row) => row.id === context.workspaceId && row.hostId === 'local')
  if (!workspace) return null
  const root = realpathSync(workspace.path)
  const skill = join(root, '.agents', 'skills', 'lines', 'SKILL.md')
  const ready = file(skill, 32_768) && readFileSync(skill, 'utf8').includes('<!-- lines-orca -->')
  return { id: workspace.id, name: context.displayName ?? '当前工作区', ready, root }
}

function readRoles(path: string): Role[] {
  if (!file(path, 262_144)) return []
  const roles = JSON.parse(readFileSync(path, 'utf8')) as Role[]
  if (!Array.isArray(roles)) throw new Error('Role 配置格式有误。')
  return roles
}

function cleanRole(input: Role): Role {
  const field = (value: unknown, label: string, limit: number) => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
      throw new Error(`请填写${label}，最多 ${limit} 字。`)
    }
    return value.trim()
  }
  const fields = (value: unknown, label: string, limit: number) => {
    if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
      throw new Error(`请填写 1 至 8 条${label}，每行一条。`)
    }
    return [...new Set(value.map((item) => field(item, label, limit)))]
  }
  if (!input || typeof input.id !== 'string' || typeof input.enabled !== 'boolean') {
    throw new Error('Role 格式有误，请刷新后重新编辑。')
  }
  const sources = fields(input.sources, '资料路径', 200)
  if (sources.some((path) => /[\\:\x00-\x1f\x7f]/.test(path) || path.split('/').some((part) => !part || part.startsWith('.')))) {
    throw new Error('资料要填写项目内的相对路径，例如 docs/记录.md。')
  }
  return {
    id: input.id || randomUUID(),
    name: field(input.name, '名称', 48),
    duty: field(input.duty, '职责', 600),
    bot: field(input.bot, 'Orca Bot', 120),
    sources,
    standards: fields(input.standards, '交付标准', 220),
    enabled: input.enabled
  }
}

function readLines(path: string): Line[] {
  if (!file(path)) return []
  const db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
  try {
    const columns = db.prepare('PRAGMA table_info(lines)').all()
    if (!columns.length) return []
    const extra = ['goal', 'role_json', 'worker_state', 'terminal_state']
      .map((name) => columns.some((column) => column.name === name) ? name : `NULL AS ${name}`).join(', ')
    const lines = db.prepare(`
      SELECT id, state, scope, origin, bot_chat, handoff_id, question_id, answer_id, dispatch_id,
             report_id, report, error, worker_result, ${extra}
      FROM lines
      ORDER BY CASE WHEN state = 'waiting' THEN 0 ELSE 1 END, rowid DESC LIMIT 50
    `).all() as (Omit<Line, 'role' | 'evidence' | 'checks'> & { role_json: string | null; worker_result: string | null })[]
    return lines.map(({ role_json, worker_result, ...line }) => {
      const role: Role | null = role_json ? JSON.parse(role_json) : null
      const result = role && worker_result ? JSON.parse(worker_result) : null
      return { ...line, role, evidence: result?.evidence ?? [], checks: result?.checks ?? [] }
    })
  } finally {
    db.close()
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('lines.snapshot', async (): Promise<Snapshot> => {
    const workspace = await project(orca)
    if (!workspace) return { workspace: null, roles: [], lines: [] }
    const { root, ...context } = workspace
    if (!context.ready) return { workspace: context, roles: [], lines: [] }
    return {
      workspace: context,
      roles: readRoles(join(root, '.lines', 'roles.json')),
      lines: readLines(join(root, '.lines', 'state.sqlite'))
    }
  })

  orca.panels.handle('lines.saveRole', async (input) => {
    const workspace = await project(orca)
    if (!workspace?.ready || workspace.id !== input?.workspaceId) {
      throw new Error('工作区已切换或尚未启用 Lines。请刷新后重试。')
    }
    const directory = join(workspace.root, '.lines')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (realpathSync(directory) !== directory) throw new Error('Lines 配置目录必须在当前工作区内。')
    const path = join(directory, 'roles.json')
    const roles = readRoles(path)
    const role = cleanRole(input.role)
    const index = roles.findIndex((row) => row.id === role.id)
    if (input.role.id && index < 0) throw new Error('找不到要编辑的 Role。请刷新后重试。')
    if (roles.some((row) => row.id !== role.id && row.name === role.name)) throw new Error('已有同名 Role。')
    if (role.enabled) {
      for (const source of role.sources) {
        if (!file(join(workspace.root, source), 48_000)) throw new Error(`找不到资料：${source}`)
      }
    }
    if (index < 0) roles.push(role)
    else roles[index] = role
    const json = JSON.stringify(roles, null, 2)
    if (Buffer.byteLength(json) > 262_144) throw new Error('当前工作区的 Role 配置已达容量上限。')
    const temporary = join(directory, `.roles-${randomUUID()}.tmp`)
    try {
      writeFileSync(temporary, json + '\n', { flag: 'wx', mode: 0o600 })
      renameSync(temporary, path)
    } finally {
      if (file(temporary)) unlinkSync(temporary)
    }
    return role
  })
}
