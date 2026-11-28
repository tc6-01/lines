import { atom, Badge, Button, Callout, Collapsible, Heading, on, plugin,
  read, Row, set, Stack, Text, type PanelContext } from 'orca'
import type { Line } from './protocol'

const snapshot = atom<Line[] | null>(null)
const failed = atom(false)
let request = 0

async function refresh(): Promise<void> {
  const current = ++request
  set(failed, false)
  try {
    const result = await plugin.request('lines.snapshot')
    if (current === request) set(snapshot, result)
  } catch {
    if (current === request) {
      set(snapshot, null)
      set(failed, true)
    }
  }
}

export function setup(context: PanelContext): void {
  void refresh()
  context.subscriptions.push(on('workspace.changed', () => {
    set(snapshot, null)
    void refresh()
  }))
  return () => { request++ }
}

const labels: Record<string, string> = {
  routing: '交接待确认',
  question_pending: '提问待确认',
  waiting: '需要你',
  answer_pending: '答复待确认',
  ready: '等待派工',
  dispatching: '派工待确认',
  running: '执行中',
  blocked: '受阻',
  delivery_pending: '报告已保存 · 投递待确认',
  delivered: '已投递'
}

function LineDetails({ line, newest }: { line: Line; newest: boolean }) {
  const scope = line.scope === 'ask' ? '重跑口径待确认' :
    line.scope === 'include' ? '含手动重跑' : '排除手动重跑'
  return (
    <Collapsible title={`构建诊断 · ${line.id}`} description={scope} defaultOpen={newest}>
      <Stack gap="xs">
        <Badge tone={line.report_id ? 'success' : line.state === 'waiting' ? 'warning' : 'neutral'}>
          {labels[line.state] ?? line.state}
        </Badge>
        {line.error && <Callout tone="warning">{line.error}</Callout>}
        {line.state === 'waiting' && <Text size="sm">请在发起任务的聊天里回答口径问题。</Text>}
        {line.report?.split('\n').map((paragraph, index) => <Text key={index} size="sm">{paragraph}</Text>)}
        <Text muted size="xs">原聊天 · {line.origin.replace(/^orca_session_id:/, '')}</Text>
        {line.report_id && <Text muted size="xs">投递回执 · {line.report_id}</Text>}
        {line.dispatch_id && (
          <Stack gap="xs">
            <Text muted size="xs">Worker · {line.dispatch_id}</Text>
            <Text size="sm">在构建诊断 Bot 聊天的 Orca 后台任务里按 Line ID 找到执行记录。</Text>
          </Stack>
        )}
      </Stack>
    </Collapsible>
  )
}

export default function Panel() {
  const state = read(snapshot)
  const error = read(failed)
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>构建诊断</Heading>
        <Button size="sm" variant="ghost" onPress={refresh}>刷新</Button>
      </Row>
      {error && <Callout tone="warning">无法读取 Lines 状态。请检查本地程序后刷新。</Callout>}
      {!error && !state && <Text muted>读取当前工作区…</Text>}
      {state?.length === 0 && <Text muted>打开 Lines 项目，在 Orca 聊天里发起一次样例诊断。</Text>}
      {state?.map((line, index) => <LineDetails key={line.id} line={line} newest={index === 0} />)}
    </Stack>
  )
}
