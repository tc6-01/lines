import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('saves Roles and reads legacy Lines only in the opted-in local workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lines-panel-'))
  try {
    for (const directory of ['sample', 'other']) {
      mkdirSync(join(root, directory, '.lines'), { recursive: true })
      const skill = join(root, directory, '.agents/skills/lines')
      mkdirSync(skill, { recursive: true })
      writeFileSync(join(skill, 'SKILL.md'), '<!-- lines-orca -->')
    }
    const local = join(root, 'sample')
    const other = join(root, 'other')
    mkdirSync(join(local, 'docs'))
    writeFileSync(join(local, 'docs/notes.md'), '会议记录')
    const path = join(local, '.lines/state.sqlite')
    const db = new DatabaseSync(path)
    db.exec(`
      CREATE TABLE lines (id, state, scope, origin, dispatch_id, report_id, report, error,
                          bot_chat, handoff_id, question_id, answer_id, worker_result);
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
      assert.equal(snapshot.lines[0].report, 'A saved report')
      const role = await worker.request('lines.saveRole', { workspaceId: 'sample', role: {
        id: '', name: '记录整理', duty: '整理记录里的待办', bot: '整理 Bot',
        sources: ['docs/notes.md'], standards: ['列出待办'], enabled: true
      } })
      const off = await worker.request('lines.saveRole', { workspaceId: 'sample', role: { ...role, enabled: false } })
      assert.deepEqual((await worker.request('lines.snapshot')).roles, [off])
      current = 'other'
      await assert.rejects(() => worker.request('lines.snapshot'))
      await assert.rejects(() => worker.request('lines.saveRole', { workspaceId: 'sample', role }))
      current = 'remote'
      assert.deepEqual(await worker.request('lines.snapshot'), { workspace: null, roles: [], lines: [] })
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
