import { type MarkShape } from './ink'

export type Tool =
  | 'select'
  | 'pen'
  | 'highlighter'
  | 'stamp'
  | 'text'
  | 'eraser'
  | 'hand'

export type ToolSettings = {
  tool: Tool
  color: string
  /** 笔画粗细（1–16，默认 6；约等于旧三档 S=4 / M=6 / L=9） */
  size: number
  stamp: MarkShape
}

export const toolShortcuts: Record<string, Tool> = {
  v: 'select',
  p: 'pen',
  h: 'highlighter',
  s: 'stamp',
  t: 'text',
  e: 'eraser',
}
