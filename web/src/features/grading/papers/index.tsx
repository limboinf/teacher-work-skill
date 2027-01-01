import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { FileCheck2, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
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
import { PageLayout } from '@/components/layout/page-layout'
import { paperApi, paperKey, type Paper } from '../answer-key-api'

// 答案模板列表：一套试卷一份模板，确认后的版本可绑定到批次复用
export function Papers() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [edition, setEdition] = useState('')
  const papers = useQuery({
    queryKey: paperKey('list'),
    queryFn: paperApi.listPapers,
  })
  const create = useMutation({
    mutationFn: () =>
      paperApi.createPaper({
        name: name.trim(),
        edition: edition.trim() || null,
      }),
    onSuccess: (paper) => {
      toast.success(`已创建「${paper.name}」，下一步录入答案`)
      setOpen(false)
      setName('')
      setEdition('')
      navigate({ to: '/papers/$paperId', params: { paperId: paper.paper_id } })
    },
    onError: (e) => toast.error(e.message),
  })

  return (
    <PageLayout
      title='答案模板'
      description='同一套试卷批改全班时，先在这里录一次标准答案并确认版本；批次绑定后由本地规则判分，有歧义的作答进入复核，不会被标准答案倒推。'
      actions={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus /> 新建试卷
            </Button>
          </DialogTrigger>
          <DialogContent className='sm:max-w-md'>
            <DialogHeader>
              <DialogTitle>新建试卷</DialogTitle>
              <DialogDescription>
                试卷名称用于区分；卷版（A/B 卷）不同不要共用一份模板。
              </DialogDescription>
            </DialogHeader>
            <form
              className='space-y-4'
              onSubmit={(e) => {
                e.preventDefault()
                if (name.trim()) create.mutate()
              }}
            >
              <div className='space-y-2'>
                <Label htmlFor='paper-name'>试卷名称</Label>
                <Input
                  id='paper-name'
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder='例如：第三单元测试卷'
                  maxLength={100}
                />
              </div>
              <div className='space-y-2'>
                <Label htmlFor='paper-edition'>卷版（可选）</Label>
                <Input
                  id='paper-edition'
                  value={edition}
                  onChange={(e) => setEdition(e.target.value)}
                  placeholder='例如：A 卷'
                  maxLength={60}
                />
              </div>
              <DialogFooter>
                <Button
                  type='button'
                  variant='outline'
                  onClick={() => setOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type='submit'
                  disabled={!name.trim() || create.isPending}
                >
                  {create.isPending && <Loader2 className='animate-spin' />}
                  创建并录入答案
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      }
    >
      {papers.isLoading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入中…
        </p>
      )}
      {papers.error && (
        <p className='text-sm text-destructive'>{papers.error.message}</p>
      )}
      {papers.data && papers.data.length === 0 && (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          还没有答案模板。点右上角「新建试卷」，粘贴「题号 答案」就能生成草稿。
        </p>
      )}
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {papers.data?.map((paper: Paper) => (
          <Link
            key={paper.paper_id}
            to='/papers/$paperId'
            params={{ paperId: paper.paper_id }}
          >
            <Card className='gap-2 py-4 transition-colors hover:bg-accent/40'>
              <CardHeader className='px-4'>
                <CardTitle className='truncate text-base'>
                  <FileCheck2 className='me-1 inline size-4 text-primary' />
                  {paper.name}
                </CardTitle>
                <CardDescription>
                  {paper.edition ? `卷版 ${paper.edition} · ` : ''}
                  {paper.created_at.slice(0, 10)}
                </CardDescription>
              </CardHeader>
              <CardContent className='flex flex-wrap gap-2 px-4 text-xs'>
                <Badge
                  variant={paper.confirmed_versions ? 'default' : 'secondary'}
                >
                  {paper.confirmed_versions
                    ? `已确认 ${paper.confirmed_versions} 版`
                    : '草稿中'}
                </Badge>
                {paper.latest_version != null && (
                  <Badge variant='outline'>最新 v{paper.latest_version}</Badge>
                )}
                {paper.batch_count > 0 && (
                  <Badge variant='outline'>
                    {paper.batch_count} 个批次在用
                  </Badge>
                )}
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </PageLayout>
  )
}
