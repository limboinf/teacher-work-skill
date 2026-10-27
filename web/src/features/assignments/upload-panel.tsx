import { useState } from 'react'
import { type Student } from '@/data/mock'
import { Check, ImagePlus, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

type Props = {
  // 已交作业的学生，按学号排序；照片按这个顺序依次对应
  students: Student[]
  photos: string[]
  canSubmit: boolean
  onAddPhotos: (studentIds: string[]) => void
  onSubmit: () => void
}

const ACCEPT = ['image/jpeg', 'image/png', 'image/bmp']

export function UploadPanel({
  students,
  photos,
  canSubmit,
  onAddPhotos,
  onSubmit,
}: Props) {
  const [dragging, setDragging] = useState(false)
  const waiting = students.filter((s) => !photos.includes(s.id))

  // 演示版不读文件内容：按顺序把照片分给还没上传的学生，真实版会按卷面姓名识别
  const addFiles = (list: FileList | null) => {
    const files = [...(list ?? [])].filter((f) => ACCEPT.includes(f.type))
    if (!files.length) return toast.warning('只支持 JPG、PNG、BMP 图片')
    const matched = waiting.slice(0, files.length)
    onAddPhotos(matched.map((s) => s.id))
    const extra = files.length - matched.length
    toast.success(
      `已匹配 ${matched.length} 份作业` +
        (extra > 0 ? `，${extra} 张多出来的照片没有对应学生` : '')
    )
  }

  return (
    <div className='space-y-4'>
      <label
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          addFiles(e.dataTransfer.files)
        }}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 text-center text-sm text-muted-foreground transition-colors hover:bg-accent/40',
          dragging && 'border-primary bg-accent/40'
        )}
      >
        <ImagePlus className='size-8' />
        <span>拖入或点击选择作业照片，可一次多选</span>
        <span className='text-xs'>
          按学号顺序自动对应学生，还剩 {waiting.length} 人待上传
        </span>
        <input
          type='file'
          multiple
          accept={ACCEPT.join(',')}
          className='sr-only'
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </label>

      <div className='grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6'>
        {students.map((s) => {
          const done = photos.includes(s.id)
          return (
            <div
              key={s.id}
              className={cn(
                'flex items-center justify-between rounded-md border px-3 py-2 text-sm',
                done && 'border-emerald-500/40 bg-emerald-500/10'
              )}
            >
              <span className='truncate'>{s.name}</span>
              {done ? (
                <Check className='size-4 text-emerald-600' />
              ) : (
                <span className='text-xs text-muted-foreground'>待上传</span>
              )}
            </div>
          )
        })}
      </div>

      <div className='flex items-center justify-end gap-3'>
        <span className='text-sm text-muted-foreground'>
          已上传 {photos.length}/{students.length} 份
        </span>
        <Button disabled={!canSubmit || photos.length === 0} onClick={onSubmit}>
          <Sparkles /> 提交 AI 批改
        </Button>
      </div>
    </div>
  )
}
