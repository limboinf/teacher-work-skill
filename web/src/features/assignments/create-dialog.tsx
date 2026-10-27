import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { classes } from '@/data/mock'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAssignments } from './store'

export function CreateAssignmentDialog() {
  const navigate = useNavigate()
  const addAssignment = useAssignments((s) => s.addAssignment)
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [classId, setClassId] = useState(classes[0].id)
  const [due, setDue] = useState('')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    // 日期控件给的是 YYYY-MM-DD，列表统一显示 MM-DD
    const id = addAssignment({
      title: title.trim(),
      classId,
      dueDate: due.slice(5),
    })
    toast.success('作业已布置，开始登记收缴')
    setOpen(false)
    setTitle('')
    navigate({ to: '/assignments/$assignmentId', params: { assignmentId: id } })
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> 布置作业
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className='space-y-4'>
          <DialogHeader>
            <DialogTitle>布置作业</DialogTitle>
            <DialogDescription>
              布置后按班级名单生成收缴表，学生交上来再逐人登记
            </DialogDescription>
          </DialogHeader>
          <div className='space-y-2'>
            <Label htmlFor='assignment-title'>作业名称</Label>
            <Input
              id='assignment-title'
              placeholder='如：5.2 解一元一次方程 · 课时作业'
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>
          <div className='grid grid-cols-2 gap-4'>
            <div className='space-y-2'>
              <Label>班级</Label>
              <Select value={classId} onValueChange={setClassId}>
                <SelectTrigger className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='space-y-2'>
              <Label htmlFor='assignment-due'>截止日期</Label>
              <Input
                id='assignment-due'
                type='date'
                value={due}
                onChange={(e) => setDue(e.target.value)}
                required
              />
            </div>
          </div>
          <DialogFooter>
            <Button type='submit' disabled={!title.trim() || !due}>
              布置并去登记
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
