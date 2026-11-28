export type Role = {
  id: string
  name: string
  duty: string
  bot: string
  sources: string[]
  standards: string[]
  enabled: boolean
}

export type Evidence = { path: string; line: number; quote: string }

export type Line = {
  id: string
  state: string
  scope: 'ask' | 'include' | 'exclude' | 'role'
  goal: string | null
  role: Role | null
  origin: string
  bot_chat: string | null
  handoff_id: string | null
  question_id: string | null
  answer_id: string | null
  dispatch_id: string | null
  worker_state: string | null
  terminal_state: string | null
  report_id: string | null
  report: string | null
  error: string | null
  evidence: Evidence[]
  checks: string[]
}

export type Snapshot = {
  workspace: { id: string; name: string; ready: boolean } | null
  roles: Role[]
  lines: Line[]
}

declare module 'orca' {
  interface PluginRequests {
    'lines.snapshot': { output: Snapshot }
    'lines.saveRole': { input: { workspaceId: string; role: Role }; output: Role }
  }
}
