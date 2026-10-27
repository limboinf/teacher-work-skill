import { classes } from '@/data/mock'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

type Props = {
  value: string
  onChange: (classId: string) => void
  // 列表筛选时多一个「全部班级」，值为 'all'
  allowAll?: boolean
}

export function ClassSelect({ value, onChange, allowAll }: Props) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className='w-32' aria-label='班级'>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {allowAll && <SelectItem value='all'>全部班级</SelectItem>}
        {classes.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {c.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
