import { atom, Badge, Button, Callout, Card, Code, Collapsible, EmptyState, Heading, Input, List,
  ListItem, on, plugin, Progress, read, Row, set, Spinner, Stack, Tab, Tabs, Text, Textarea,
  type PanelContext } from 'orca'
import type { Line, Role, Snapshot } from './protocol'

const snapshot = atom<Snapshot | null>(null)
const error = atom('')
const saving = atom(false)
const tab = atom('lines')
const selected = atom('')
const worker = atom('')
type RoleDraft = { role: Role; sources: string; standards: string }
const draft = atom<RoleDraft | null>(null)
let request = 0

async function refresh(): Promise<void> {
  const current = ++request
  set(error, '')
  try {
    const result = await plugin.request('lines.snapshot')
    if (current === request) set(snapshot, result)
  } catch {
    if (current === request) set(error, '无法读取 Lines 状态，请刷新重试。')
  }
}

export function setup(context: PanelContext): () => void {
  void refresh()
  context.subscriptions.push(on('workspace.changed', () => {
    set(snapshot, null)
    set(selected, '')
    set(worker, '')
    set(draft, null)
    void refresh()
  }))
  return () => { request++ }
}

const labels: Record<string, string> = {
  routing: '等待 Bot 接单',
  question_pending: '发送问题',
  waiting: '需要你',
  answer_pending: '确认答复',
  ready: '等待派工',
  dispatching: '派工待确认',
  running: '执行中',
  blocked: '受阻',
  delivery_pending: '报告已保存 · 等待投递',
  delivered: '交付 v1 已送达'
}

const goal = (line: Line) => line.goal ?? '构建诊断样例'
const roleName = (line: Line) => line.role?.name ?? '构建诊断（旧样例）'
const status = (line: Line) => labels[line.state] ?? line.state
const reference = (id: string) => id.replace(/^orca_session_id:/, '')
const workerStatus = (line: Line) =>
  line.terminal_state === 'released' ? '已释放' :
    line.worker_state === 'succeeded' || line.report ? '已完成' :
      line.worker_state === 'failed' ? '执行失败' :
        line.worker_state ?? '已派工'

function WorkerDetails({ line }: { line: Line }) {
  return (
    <Card title="Worker 执行记录" description={workerStatus(line)}>
      <Stack gap="xs">
        <Text size="sm">{roleName(line)} · {line.id}</Text>
        {line.bot_chat && <Text muted size="xs">Orca Bot 聊天 · {reference(line.bot_chat)}</Text>}
        <Text muted size="sm">在该 Bot 聊天的后台任务里按 Line 编号打开记录，也可以在本机查看。</Text>
        <Code block>{`orca orchestration worker-read --dispatch ${line.dispatch_id}`}</Code>
      </Stack>
    </Card>
  )
}

function WorkerLink({ line }: { line: Line }) {
  return (
    <Button size="sm" variant="outline" icon="agent" onPress={() => {
      set(worker, line.id)
      set(tab, 'workers')
    }}>查看 Worker</Button>
  )
}

function LineDetails({ line }: { line: Line }) {
  const executed = line.worker_state === 'succeeded' || Boolean(line.report)
  const confirmed = line.scope !== 'ask'
  const delivered = Boolean(line.report_id)
  const steps = [
    { name: '匹配 Role 并接单', done: Boolean(line.bot_chat), description: roleName(line) },
    ...(line.role ? [] : [{
      name: '确认样例口径', done: confirmed,
      description: !confirmed ? '待在原聊天确认' : line.scope === 'include' ? '计入重跑' : '排除重跑'
    }]),
    { name: 'Worker 执行', done: executed,
      description: line.dispatch_id ? workerStatus(line) : '尚未派工' },
    { name: '核对证据并保存报告', done: Boolean(line.report),
      description: line.report ? '交付 v1 已保存' : '等待结果' },
    { name: '送回原聊天', done: delivered, description: delivered ? '已有投递回执' : '等待投递' }
  ]
  const done = steps.filter((step) => step.done).length
  return (
    <Stack gap="sm">
      <Button size="sm" variant="ghost" onPress={() => set(selected, '')}>返回列表</Button>
      <Heading level={2}>{goal(line)}</Heading>
      <Row wrap gap="xs">
        <Text muted size="xs">{line.id}</Text>
        <Badge tone={delivered ? 'success' : line.error || line.state === 'waiting' ? 'warning' : 'accent'}>
          {status(line)}
        </Badge>
        <Text muted size="xs">{roleName(line)}</Text>
      </Row>
      {line.error && <Callout tone="warning" title="需要处理">{line.error}</Callout>}
      {line.state === 'waiting' && <Callout tone="warning" title="请回原聊天确认">这次要把手动重跑算进去吗？</Callout>}
      <Card title="执行计划" description={`v1 · ${done} / ${steps.length} 步完成`}>
        <Stack gap="xs">
          <Progress label="执行进度" labelHidden value={100 * done / steps.length} />
          {steps.map((step) => <Row key={step.name} justify="between" wrap gap="xs">
            <Text size="sm" weight="medium">{step.name}</Text>
            <Text size="xs" tone={step.done ? 'success' : 'neutral'}>{step.description}</Text>
          </Row>)}
          {line.dispatch_id && <WorkerLink line={line} />}
        </Stack>
      </Card>
      {line.role && <Collapsible title="任务配置" description={line.role.name}>
        <Stack gap="xs">
          <Text size="sm">{line.role.duty}</Text>
          <Text muted size="xs">资料 · {line.role.sources.join('、')}</Text>
          <Text muted size="xs">交付标准 · {line.role.standards.join('、')}</Text>
        </Stack>
      </Collapsible>}
      {line.evidence.length > 0 && <Collapsible title="已核对的资料" description={`${line.evidence.length} 条引文`}>
        <Stack gap="xs">
          {line.evidence.map((item, index) =>
            <Stack key={index} gap="xs">
              <Code>{`${item.path}:${item.line}`}</Code>
              <Text size="sm">{item.quote}</Text>
            </Stack>
          )}
        </Stack>
      </Collapsible>}
      {Boolean(line.checks.length) && <Collapsible title="交付标准自检" description="Worker 逐条说明">
        <Stack gap="xs">{line.checks.map((note, index) =>
          <Stack key={index} gap="xs">
            <Text size="sm" weight="medium">{line.role?.standards[index]}</Text>
            <Text size="sm" muted>{note}</Text>
          </Stack>
        )}</Stack>
      </Collapsible>}
      {line.report && <Collapsible title="验收交付 · v1" description={delivered ? '已送达原聊天' : '报告已保存'} defaultOpen>
        <Stack gap="xs">
          {line.report.split('\n').filter(Boolean).map((part, index) => <Text key={index} size="sm">{part}</Text>)}
        </Stack>
      </Collapsible>}
      <Collapsible title="聊天与回执">
        <Stack gap="xs">
          <Text size="sm">任务的补充与答复在发起任务的 Orca 聊天里完成。</Text>
          <Text muted size="xs">原聊天 · {reference(line.origin)}</Text>
          {line.question_id && <Text muted size="xs">提问 · {line.question_id}</Text>}
          {line.answer_id && <Text muted size="xs">答复 · {line.answer_id}</Text>}
          {line.report_id && <Text muted size="xs">投递 · {line.report_id}</Text>}
        </Stack>
      </Collapsible>
    </Stack>
  )
}

const emptyRole: Role = { id: '', name: '', duty: '', bot: '', sources: [], standards: [], enabled: true }
const entries = (text: string) => text.split('\n').map((part) => part.trim()).filter(Boolean)

function edit(role: Role): void {
  set(error, '')
  set(draft, { role, sources: role.sources.join('\n'), standards: role.standards.join('\n') })
}

async function saveRole(workspaceId: string, role: Role, closeForm: boolean): Promise<void> {
  if (read(saving)) return
  set(saving, true)
  set(error, '')
  try {
    await plugin.request('lines.saveRole', { workspaceId, role })
    if (read(snapshot)?.workspace?.id === workspaceId) {
      if (closeForm) set(draft, null)
      await refresh()
    }
  } catch (failure) {
    if (read(snapshot)?.workspace?.id === workspaceId) {
      set(error, failure instanceof Error ? failure.message : '无法保存 Role。')
    }
  } finally {
    set(saving, false)
  }
}

function RoleForm({ workspaceId, form }: { workspaceId: string; form: RoleDraft }) {
  const { role } = form
  const busy = read(saving)
  const change = (key: 'name' | 'duty' | 'bot', value: string) =>
    set(draft, { ...form, role: { ...role, [key]: value } })
  const disabled = busy || ![role.name, role.duty, role.bot, form.sources, form.standards].every((value) => value.trim())
  return (
    <Card title={role.id ? '编辑 Role' : '新建 Role'}>
      <Stack gap="sm">
        <Input label="名称" value={role.name} maxLength={48} onChange={(value) => change('name', value)} />
        <Textarea label="职责" value={role.duty} maxLength={600} rows={3}
          placeholder="收到什么任务时，由这个 Role 负责？" onChange={(value) => change('duty', value)} />
        <Input label="Orca Bot" value={role.bot} maxLength={120} placeholder="已有的 Codex Bot 名称"
          onChange={(value) => change('bot', value)} />
        <Textarea label="只读资料 · 每行一个项目相对路径" value={form.sources} rows={2}
          placeholder="docs/记录.md" onChange={(sources) => set(draft, { ...form, sources })} />
        <Textarea label="交付标准 · 每行一条" value={form.standards} rows={3}
          onChange={(standards) => set(draft, { ...form, standards })} />
        <Row gap="xs">
          <Button size="sm" tone="accent" disabled={disabled} onPress={() =>
            saveRole(workspaceId, { ...role, sources: entries(form.sources), standards: entries(form.standards) }, true)
          }>{busy ? '保存中…' : '保存 Role'}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onPress={() => {
            set(draft, null)
            set(error, '')
          }}>取消</Button>
        </Row>
      </Stack>
    </Card>
  )
}

function Roles({ roles, workspaceId }: { roles: Role[]; workspaceId: string }) {
  const form = read(draft)
  if (form) return <RoleForm form={form} workspaceId={workspaceId} />
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Text muted size="sm">{roles.filter((role) => role.enabled).length} 个启用</Text>
        <Button size="sm" tone="accent" icon="add" onPress={() => edit(emptyRole)}>新建 Role</Button>
      </Row>
      {!roles.length && <EmptyState title="还没有 Role" description="定义一项职责，Orca 会在聊天里把匹配的任务交给它。" icon="bot" />}
      {roles.map((role) => <Card key={role.id} title={role.name} description={role.duty}>
        <Stack gap="xs">
          <Row gap="xs" wrap>
            <Badge tone={role.enabled ? 'success' : 'neutral'}>{role.enabled ? '已启用' : '已停用'}</Badge>
            <Text muted size="xs">{role.bot}</Text>
          </Row>
          <Text size="sm">只读资料 · {role.sources.join('、')}</Text>
          <Text size="sm">交付标准 · {role.standards.join('、')}</Text>
          <Row gap="xs">
            <Button size="sm" variant="outline" onPress={() => edit(role)}>编辑</Button>
            <Button size="sm" variant="ghost" disabled={read(saving)} onPress={() =>
              saveRole(workspaceId, { ...role, enabled: !role.enabled }, false)
            }>{role.enabled ? '停用' : '启用'}</Button>
          </Row>
        </Stack>
      </Card>)}
    </Stack>
  )
}

export default function Panel() {
  const state = read(snapshot)
  const failure = read(error)
  const active = state?.lines.find((line) => line.id === read(selected))
  const workers = state?.lines.filter((line) => line.dispatch_id) ?? []
  const activeWorker = workers.find((line) => line.id === read(worker))
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>Lines</Heading>
        <Button size="sm" variant="ghost" icon="refresh" onPress={refresh}>刷新</Button>
      </Row>
      {failure && <Callout tone="warning">{failure}</Callout>}
      {!state && !failure && <Spinner label="读取当前工作区" />}
      {state && !state.workspace?.ready && (
        <EmptyState title="当前工作区尚未启用 Lines"
          description="在本地工作区启用 Lines Skill 后，可在这里管理 Role 和查看 Line。" icon="layers" />
      )}
      {state?.workspace?.ready && <Tabs label="Lines 控制台" value={read(tab)} onChange={(value) => set(tab, value)}>
        <Tab value="lines" label="Line 执行">
          {active ? <LineDetails line={active} /> : !state.lines.length
            ? <EmptyState title="还没有 Line" description="在原生聊天里交给已配置的 Role 一项任务，执行记录会显示在这里。" icon="layers">
                {!state.roles.length && <Button size="sm" tone="accent" onPress={() => set(tab, 'roles')}>去创建 Role</Button>}
              </EmptyState>
            : <List label="Line 列表">{state.lines.map((line) =>
                <ListItem key={line.id} title={goal(line)} description={`${status(line)} · ${roleName(line)}`}
                  icon={line.state === 'waiting' ? 'bell' : 'layers'} onPress={() => set(selected, line.id)} />
              )}</List>}
        </Tab>
        <Tab value="roles" label="Role 管理"><Roles roles={state.roles} workspaceId={state.workspace.id} /></Tab>
        <Tab value="workers" label="Worker">
          <Stack gap="sm">
            {activeWorker ? <>
              <Row wrap gap="xs">
                <Button size="sm" variant="ghost" onPress={() => set(worker, '')}>返回 Worker 列表</Button>
                <Button size="sm" variant="ghost" onPress={() => {
                  set(selected, activeWorker.id)
                  set(tab, 'lines')
                }}>查看 Line</Button>
              </Row>
              <WorkerDetails line={activeWorker} />
            </> : workers.length ? <List label="Worker 列表">{workers.map((line) =>
              <ListItem key={line.id} title={roleName(line)} description={`${line.id} · ${workerStatus(line)}`}
                icon="agent" onPress={() => set(worker, line.id)} />
            )}</List> : <EmptyState title="还没有 Worker" description="Line 派工后可在这里查看执行记录。" icon="agent" />}
          </Stack>
        </Tab>
      </Tabs>}
    </Stack>
  )
}
