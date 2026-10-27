import { Link } from '@tanstack/react-router'
import { type Assignment, type Student } from '@/data/mock'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { gradeMeta, gradeStatusOf } from './data'

type Props = {
  assignment: Assignment
  students: Student[]
  photos: string[]
}

export function GradingTable({ assignment, students, photos }: Props) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className='w-24'>学号</TableHead>
          <TableHead className='w-32'>姓名</TableHead>
          <TableHead>批改状态</TableHead>
          <TableHead className='text-end'>操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {students.map((s, i) => {
          const status = gradeStatusOf(assignment, i, photos.includes(s.id))
          const meta = gradeMeta[status]
          return (
            <TableRow key={s.id}>
              <TableCell className='text-muted-foreground'>{s.no}</TableCell>
              <TableCell className='font-medium'>{s.name}</TableCell>
              <TableCell>
                <Badge
                  variant='outline'
                  className={cn('border-transparent', meta.className)}
                >
                  {meta.label}
                </Badge>
              </TableCell>
              <TableCell className='text-end'>
                {/* 演示数据没有逐人卷面，统一进入批改台 */}
                {(status === 'review' || status === 'done') && (
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/grading'>
                      {status === 'review' ? '去复核' : '查看卷面'}
                    </Link>
                  </Button>
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
