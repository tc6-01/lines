export type Line = {
  id: string
  state: string
  scope: 'ask' | 'include' | 'exclude'
  origin: string
  dispatch_id: string | null
  report_id: string | null
  report: string | null
  error: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'lines.snapshot': { output: Line[] }
  }
}
