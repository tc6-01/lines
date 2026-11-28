import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Line } from './protocol'

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('lines.snapshot', async (): Promise<Line[]> => {
    const context = await orca.host.call('workspace.readContext')
    if (!context?.workspaceId) return []
    const { workspaces } = await orca.host.call('workspace.list')
    const workspace = workspaces.find((row) => row.id === context.workspaceId && row.hostId === 'local')
    if (!workspace) return []

    try {
      const root = realpathSync(workspace.path)
      const manifest = join(root, 'orca-plugin.json')
      const mark = lstatSync(manifest)
      if (!mark.isFile() || mark.size > 65_536 ||
          JSON.parse(readFileSync(manifest, 'utf8')).id !== 'lines') return []

      // Only open the sample database in this workspace, including when the state directory is a link.
      const path = join(root, '.lines', 'state.sqlite')
      if (!lstatSync(path).isFile() || realpathSync(path) !== path) return []
      const db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
      try {
        return db.prepare(`
          SELECT id, state, scope, origin, dispatch_id, report_id, report, error
          FROM lines ORDER BY rowid DESC LIMIT 20
        `).all() as Line[]
      } finally {
        db.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('无法读取当前工作区的 Lines 状态。请检查本地程序后刷新。')
    }
  })
}
