import { Fragment } from 'react'
import 'katex/dist/katex.min.css'
import { richSegments, renderMath } from './math-text'

// 识别文本里的 LaTeX 片段用 KaTeX 正式渲染；普通文字保留换行
export function RichText({
  text,
  className,
}: {
  text: string | null | undefined
  className?: string
}) {
  return (
    <span className={className}>
      {richSegments(text ?? '').map((segment, index) =>
        segment.math ? (
          <span
            key={index}
            className={segment.display ? 'block overflow-x-auto' : undefined}
            dangerouslySetInnerHTML={{
              __html: renderMath(segment.text, segment.display),
            }}
          />
        ) : (
          <Fragment key={index}>
            {segment.text.split('\n').map((line, i, lines) => (
              <Fragment key={i}>
                {line}
                {i < lines.length - 1 && <br />}
              </Fragment>
            ))}
          </Fragment>
        )
      )}
    </span>
  )
}
