import { create } from 'zustand'
import type { ParentMessageInput } from './parent-message'

// 全局 AI 助手：任何页面都能呼出；页面把自己的上下文登记进来，助手据此给出快捷操作
type AssistantState = {
  open: boolean
  setOpen: (open: boolean) => void
  // 卷面编辑页登记的当前学生作业，离开页面时清空
  paper: AssistantPaper | null
  setPaper: (paper: AssistantPaper | null) => void
  // 已生成（可能被老师改过）的话术，按卷面 id 存；关掉抽屉再打开不丢
  drafts: Record<string, string>
  setDraft: (pageId: string, text: string) => void
  // 聊天记录只活在本次浏览会话里，刷新即清空
  messages: ChatMessage[]
  addMessage: (message: Omit<ChatMessage, 'id'>) => void
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  // 图片的本地预览地址（object URL），演示版不上传服务器
  images: string[]
}

export type AssistantPaper = ParentMessageInput & { pageId: string }

export const useAssistant = create<AssistantState>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  paper: null,
  setPaper: (paper) => set({ paper }),
  drafts: {},
  setDraft: (pageId, text) =>
    set((s) => ({ drafts: { ...s.drafts, [pageId]: text } })),
  messages: [],
  addMessage: (message) =>
    set((s) => ({
      messages: [...s.messages, { ...message, id: crypto.randomUUID() }],
    })),
}))
