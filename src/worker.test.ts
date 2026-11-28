import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('reads only sample lines in the focused local workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lines-panel-'))
  try {
    for (const directory of ['sample', 'other']) {
      mkdirSync(join(root, directory, '.lines'), { recursive: true })
      writeFileSync(join(root, directory, 'orca-plugin.json'), '{"id":"lines"}')
    }
    const local = join(root, 'sample')
    const other = join(root, 'other')
    const path = join(local, '.lines/state.sqlite')
    const db = new DatabaseSync(path)
    db.exec(`
      CREATE TABLE lines (id, state, scope, origin, dispatch_id, report_id, report, error);
      INSERT INTO lines (id, state, scope, origin, report) VALUES
        ('L-test', 'delivery_pending', 'exclude', 'orca_session_id:example', 'A saved report')
    `)
    db.close()
    symlinkSync(path, join(other, '.lines/state.sqlite'))
    let current = 'sample'
    const host = mockHost({ results: {
      'workspace.readContext': () => ({
        workspaceId: current, branch: 'main', displayName: current, terminals: []
      }),
      'workspace.list': { workspaces: [
        { id: 'sample', hostId: 'local', name: 'Sample', path: local, kind: 'worktree', branch: 'main' },
        { id: 'other', hostId: 'local', name: 'Other', path: other, kind: 'worktree', branch: 'main' },
        { id: 'remote', hostId: 'ssh:example', name: 'Remote', path: local, kind: 'worktree', branch: 'main' }
      ], truncated: false }
    } })
    const worker = await mountWorker(main, { host })
    try {
      const snapshot = await worker.request('lines.snapshot')
      assert.equal(snapshot[0].report, 'A saved report')
      current = 'other'
      assert.deepEqual(await worker.request('lines.snapshot'), [])
      current = 'remote'
      assert.deepEqual(await worker.request('lines.snapshot'), [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
