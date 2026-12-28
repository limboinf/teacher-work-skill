import { type SVGProps } from 'react'
import { cn } from '@/lib/utils'

export function Logo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox='0 0 24 24'
      xmlns='http://www.w3.org/2000/svg'
      height='24'
      width='24'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.75'
      strokeLinecap='round'
      strokeLinejoin='round'
      className={cn('size-6', className)}
      {...props}
    >
      <title>教师工作台</title>
      <path d='M6 3.5h8.5L19 8v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V5A1.5 1.5 0 0 1 6.5 3.5Z' />
      <path d='M14 3.5V8h4.5' />
      <path d='M8.5 10.5h5' opacity='0.45' />
      <path
        d='M8.5 15.2 10.7 17.4 15.8 12.3'
        className='stroke-[#C83E32] dark:stroke-[#E86B5E]'
        strokeWidth='2.1'
      />
    </svg>
  )
}
