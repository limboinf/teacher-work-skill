import { Check } from 'lucide-react'
import { Logo } from '@/assets/logo'

type AuthLayoutProps = {
  children: React.ReactNode
}

const SPECIMEN_ITEMS = [
  {
    index: '01',
    expression: '3x - 7 = 14  →  x = 7',
    status: 'correct' as const,
  },
  {
    index: '02',
    expression: '2(x + 3) = 18  →  x = 6',
    status: 'correct' as const,
  },
  {
    index: '03',
    expression: '4x - 5 = 2x + 3  →  x = 1',
    status: 'review' as const,
    note: '移项符号待复核',
  },
]

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className='grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1.06fr)_minmax(0,1fr)]'>
      {/* 左侧品牌与教研批改氛围面板（仅桌面端展示） */}
      <aside className='relative hidden flex-col border-e border-border auth-paper-grid px-12 py-10 lg:flex xl:px-16 xl:py-12'>
        <div className='mx-auto flex w-full max-w-[464px] flex-1 flex-col justify-between'>
          <div className='flex items-center gap-3'>
            <div className='flex size-9 items-center justify-center rounded-lg border border-border/80 bg-card shadow-xs'>
              <Logo className='size-5 text-foreground' />
            </div>
            <div>
              <p className='text-sm leading-tight font-semibold text-foreground'>
                教师工作台
              </p>
              <p className='text-xs text-muted-foreground'>
                AI 作业批改与卷面复核
              </p>
            </div>
          </div>

          <div className='my-auto py-10'>
            <h2 className='text-[28px] leading-[1.32] font-semibold text-balance text-foreground xl:text-[32px]'>
              卷面批改与学情复核，
              <br />
              一屏收拢到位。
            </h2>
            <p className='mt-3.5 text-sm leading-relaxed text-pretty text-muted-foreground'>
              面向小学与初中语文、数学、英语，整页识别学生作答、生成红笔批注，并自动汇总班级共性错题。
            </p>

            {/* 卷面批改样本预览卡片 */}
            <figure
              aria-hidden='true'
              className='mt-8 overflow-hidden rounded-xl border border-border/80 bg-card shadow-xs'
            >
              <div className='flex items-start justify-between border-b border-border/70 px-5 py-4'>
                <div>
                  <p className='text-xs font-medium text-muted-foreground'>
                    七年级下 · 数学作业
                  </p>
                  <p className='mt-0.5 text-sm font-medium text-foreground'>
                    一元一次方程专项练习
                  </p>
                </div>
                <div className='flex flex-col items-end'>
                  <span className='font-serif text-2xl leading-none font-bold text-[#C83E32] tabular-nums dark:text-[#E86B5E]'>
                    96
                  </span>
                  <svg
                    viewBox='0 0 36 8'
                    className='mt-0.5 h-2 w-9 text-[#C83E32] dark:text-[#E86B5E]'
                    fill='none'
                  >
                    <path
                      d='M2 3.2C11 2.2 24 1.8 34 2.4'
                      stroke='currentColor'
                      strokeWidth='1.4'
                      strokeLinecap='round'
                    />
                    <path
                      d='M5 6.4C14 5.6 25 5.4 33 5.8'
                      stroke='currentColor'
                      strokeWidth='1.1'
                      strokeLinecap='round'
                      opacity='0.75'
                    />
                  </svg>
                </div>
              </div>

              <div className='divide-y divide-border/60 px-5'>
                {SPECIMEN_ITEMS.map((item) => (
                  <div
                    key={item.index}
                    className='flex items-center justify-between gap-3 py-3 text-xs'
                  >
                    <div className='flex min-w-0 items-center gap-3'>
                      <span className='font-medium text-muted-foreground tabular-nums'>
                        {item.index}
                      </span>
                      <span className='truncate font-mono text-[13px] text-foreground/90'>
                        {item.expression}
                      </span>
                    </div>
                    {item.status === 'correct' ? (
                      <span className='flex size-5 shrink-0 items-center justify-center text-[#C83E32] dark:text-[#E86B5E]'>
                        <Check className='size-4' strokeWidth={2.4} />
                      </span>
                    ) : (
                      <span className='shrink-0 rounded-full border border-[#C83E32]/25 bg-[#C83E32]/8 px-2 py-0.5 text-[11px] font-medium text-[#B83227] dark:border-[#E86B5E]/30 dark:bg-[#E86B5E]/12 dark:text-[#F0867B]'>
                        {item.note}
                      </span>
                    )}
                  </div>
                ))}
              </div>

              <div className='flex items-center justify-between bg-muted/45 px-5 py-2.5 text-xs text-muted-foreground'>
                <span className='tabular-nums'>整卷识别完成 · 3 题</span>
                <span className='inline-flex items-center gap-1.5'>
                  <span className='size-1.5 rounded-full bg-[#C83E32] dark:bg-[#E86B5E]' />
                  红笔批注已同步
                </span>
              </div>
            </figure>
          </div>

          <p className='text-xs text-muted-foreground'>
            多校数据隔离 · 校内账号统一开通与管理
          </p>
        </div>
      </aside>

      {/* 右侧操作区 */}
      <main className='flex min-h-dvh flex-col justify-between px-6 py-8 sm:px-10 lg:px-14'>
        {/* 移动端与平板顶栏品牌标识 */}
        <header className='mx-auto flex w-full max-w-[380px] items-center gap-2.5 lg:hidden'>
          <div className='flex size-8 items-center justify-center rounded-lg border border-border bg-card shadow-xs'>
            <Logo className='size-4.5 text-foreground' />
          </div>
          <span className='text-sm font-semibold text-foreground'>
            教师工作台
          </span>
        </header>

        <div className='mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center py-10'>
          {children}
        </div>

        <footer className='mx-auto w-full max-w-[380px] text-xs text-muted-foreground lg:hidden'>
          多校数据隔离 · 校内账号统一开通与管理
        </footer>
      </main>
    </div>
  )
}
