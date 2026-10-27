import { type Student } from '@/data/mock'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toOptions } from '@/components/teacher/format'
import { Segmented } from '@/components/teacher/segmented'
import { type SubmissionStatus, type Submissions, submissionMeta } from './data'

type Props = {
  students: Student[]
  submissions: Submissions
  onChange: (studentId: string, status: SubmissionStatus) => void
}

const options = toOptions(submissionMeta)

export function SubmissionTable({ students, submissions, onChange }: Props) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className='w-24'>学号</TableHead>
          <TableHead className='w-32'>姓名</TableHead>
          <TableHead>收缴状态</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {students.map((s) => (
          <TableRow key={s.id}>
            <TableCell className='text-muted-foreground'>{s.no}</TableCell>
            <TableCell className='font-medium'>{s.name}</TableCell>
            <TableCell>
              <Segmented
                label={`${s.name}的收缴状态`}
                options={options}
                value={submissions[s.id]}
                onChange={(st) => onChange(s.id, st)}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
