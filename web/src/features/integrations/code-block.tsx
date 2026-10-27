import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

type CodeBlockProps = {
  text: string
  lang?: string
  className?: string
}

export function CodeBlock({ text, lang, className }: CodeBlockProps) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    toast.success('已复制')
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-lg border bg-muted/40',
        className
      )}
    >
      <div className='flex items-center justify-between border-b px-3 py-1.5'>
        <span className='font-mono text-xs text-muted-foreground'>
          {lang ?? 'text'}
        </span>
        <Button
          size='sm'
          variant='ghost'
          className='h-7 gap-1 px-2 text-xs'
          onClick={copy}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <pre className='overflow-x-auto p-3 font-mono text-xs leading-relaxed'>
        {text}
      </pre>
    </div>
  )
}
