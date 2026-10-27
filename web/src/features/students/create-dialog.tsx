import { useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { type Gender, useRoster } from './store'

export function CreateStudentDialog({ classId }: { classId: string }) {
  const addStudent = useRoster((s) => s.addStudent)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [gender, setGender] = useState<Gender>('女')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    addStudent(classId, { name: name.trim(), gender })
    toast.success(`已添加 ${name.trim()}，座位排在最后`)
    setOpen(false)
    setName('')
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> 新增学生
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className='space-y-4'>
          <DialogHeader>
            <DialogTitle>新增学生</DialogTitle>
            <DialogDescription>
              学号自动顺延，座位和值日组可在档案里再调
            </DialogDescription>
          </DialogHeader>
          <div className='space-y-2'>
            <Label htmlFor='student-name'>姓名</Label>
            <Input
              id='student-name'
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className='space-y-2'>
            <Label>性别</Label>
            <RadioGroup
              value={gender}
              onValueChange={(v) => setGender(v as Gender)}
              className='flex gap-6'
            >
              {(['女', '男'] as const).map((g) => (
                <Label key={g} className='font-normal'>
                  <RadioGroupItem value={g} /> {g}
                </Label>
              ))}
            </RadioGroup>
          </div>
          <DialogFooter>
            <Button type='submit' disabled={!name.trim()}>
              添加
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
