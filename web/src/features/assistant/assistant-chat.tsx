import { useState } from 'react'
import { ArrowUp, ImagePlus, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useAssistant } from './store'

const MAX_IMAGES = 4
// 演示版的"思考"时长，模拟大模型响应
const REPLY_DELAY_MS = 800

export function ChatMessages({ pending }: { pending: boolean }) {
  const messages = useAssistant((s) => s.messages)
  if (!messages.length && !pending) return null
  return (
    <div className='space-y-3'>
      <div className='text-xs font-medium text-muted-foreground'>对话</div>
      {messages.map((m) => (
        <div
          key={m.id}
          className={cn(
            'flex flex-col gap-1.5',
            m.role === 'user' ? 'items-end' : 'items-start'
          )}
        >
          {m.images.length > 0 && (
            <div className='flex flex-wrap justify-end gap-1.5'>
              {m.images.map((src) => (
                <img
                  key={src}
                  src={src}
                  alt='上传的图片'
                  className='size-20 rounded-md border object-cover'
                />
              ))}
            </div>
          )}
          {m.text && (
            <div
              className={cn(
                'max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap',
                m.role === 'user'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted'
              )}
            >
              {m.text}
            </div>
          )}
        </div>
      ))}
      {pending && (
        <div className='flex items-center gap-2 text-xs text-muted-foreground'>
          <Loader2 className='size-3 animate-spin' /> AI 思考中…
        </div>
      )}
    </div>
  )
}

type ComposerProps = {
  pending: boolean
  onPendingChange: (pending: boolean) => void
}

export function ChatComposer({ pending, onPendingChange }: ComposerProps) {
  const { addMessage, paper } = useAssistant()
  const [text, setText] = useState('')
  const [images, setImages] = useState<string[]>([])

  const addFiles = (files: File[]) => {
    const picked = files.filter((f) => f.type.startsWith('image/'))
    const room = MAX_IMAGES - images.length
    if (picked.length > room) toast.info(`每条消息最多 ${MAX_IMAGES} 张图片`)
    setImages((prev) => [
      ...prev,
      ...picked.slice(0, room).map((f) => URL.createObjectURL(f)),
    ])
  }

  const removeImage = (src: string) => {
    URL.revokeObjectURL(src)
    setImages((prev) => prev.filter((i) => i !== src))
  }

  const send = () => {
    const content = text.trim()
    if ((!content && !images.length) || pending) return
    addMessage({ role: 'user', text: content, images })
    setText('')
    setImages([])
    onPendingChange(true)
    const where = paper ? `当前作业「${paper.name}」` : '当前页面'
    const seen = images.length ? `和 ${images.length} 张图片` : ''
    window.setTimeout(() => {
      addMessage({
        role: 'assistant',
        text: `（演示回复）已收到你的消息${seen}。当前是前端演示版，接入大模型后，我会结合${where}的数据来回答。`,
        images: [],
      })
      onPendingChange(false)
    }, REPLY_DELAY_MS)
  }

  return (
    <div className='space-y-2 p-4 pt-2'>
      <div className='rounded-2xl border bg-background p-3 shadow-sm focus-within:ring-2 focus-within:ring-ring/40'>
        {images.length > 0 && (
          <div className='mb-2 flex flex-wrap gap-1.5'>
            {images.map((src) => (
              <div key={src} className='relative'>
                <img
                  src={src}
                  alt='待发送的图片'
                  className='size-14 rounded-md border object-cover'
                />
                <button
                  type='button'
                  onClick={() => removeImage(src)}
                  className='absolute -end-1.5 -top-1.5 rounded-full bg-foreground p-0.5 text-background'
                  aria-label='移除图片'
                >
                  <X className='size-3' />
                </button>
              </div>
            ))}
          </div>
        )}
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files]
            if (files.length) addFiles(files)
          }}
          onKeyDown={(e) => {
            // 中文输入法选词时的回车不算发送
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault()
              send()
            }
          }}
          placeholder='询问本次作业、学生情况或教学建议'
          rows={2}
          className='max-h-40 min-h-12 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:ring-0 dark:bg-transparent'
        />
        <div className='mt-1 flex items-center justify-end gap-1'>
          <Button
            asChild
            size='icon'
            variant='ghost'
            className='shrink-0 text-muted-foreground'
            aria-label='上传图片'
          >
            <label>
              <ImagePlus />
              <input
                type='file'
                accept='image/*'
                multiple
                className='sr-only'
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
            </label>
          </Button>
          <Button
            size='icon'
            className='shrink-0 rounded-full'
            onClick={send}
            disabled={pending || (!text.trim() && !images.length)}
            aria-label='发送'
          >
            <ArrowUp />
          </Button>
        </div>
      </div>
      <p className='text-center text-xs text-muted-foreground'>
        AI 建议仅供参考，请结合实际批改结果核对。
      </p>
    </div>
  )
}
