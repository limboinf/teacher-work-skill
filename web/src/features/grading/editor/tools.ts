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
  size: 'S' | 'M' | 'L'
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
