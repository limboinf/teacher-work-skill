import { describe, expect, it } from 'vitest'
import type { Answer, Question } from '@/features/grading/api'
import { buildParentMessage } from './parent-message'

const answer = (is_correct: boolean | null, ai_is_correct?: boolean | null) =>
  ({
    handwriting: '',
    is_correct,
    ai_is_correct,
    right_answer: '',
    analysis: '',
    box: [],
  }) satisfies Answer

const question = (
  index: string,
  title: string,
  knowledge_points: string[],
  answers: Answer[]
): Question => ({ index, type: '计算题', title, knowledge_points, answers })

describe('buildParentMessage', () => {
  it('lists wrong questions, knowledge points and accuracy', () => {
    const text = buildParentMessage({
      name: '第三单元练习.jpg',
      questions: [
        question('1', '计算 12 + 8', ['加法'], [answer(true)]),
        question('2', '计算 15 - 7', ['退位减法'], [answer(false)]),
      ],
      verdicts: [[true], [false]],
    })
    expect(text).toContain('（第三单元练习）')
    expect(text).toContain('共 2 题、2 处作答，其中正确 1 处、错误 1 处')
    expect(text).toContain('正确率为 50%')
    expect(text).toContain('1. 第 2 题：计算 15 - 7（知识点：退位减法）')
    expect(text).toContain('「退位减法」')
    expect(text).not.toContain('计算 12 + 8')
  })

  it('uses current verdicts and reports teacher changes', () => {
    const text = buildParentMessage({
      name: 'p.png',
      questions: [question('1', '题', [], [answer(false, false)])],
      // 老师在卷面上把 AI 判错改成了对
      verdicts: [[true]],
    })
    expect(text).toContain('正确 1 处、错误 0 处')
    expect(text).toContain('有 1 处已由老师人工复核改判')
    expect(text).toContain('全部正确')
  })

  it('keeps pending answers out of accuracy and invents no name', () => {
    const text = buildParentMessage({
      name: 'p.png',
      questions: [question('1', '题', [], [answer(null)])],
      verdicts: [[null]],
    })
    expect(text).toContain('另有 1 处尚待老师复核')
    expect(text).toContain('暂无已判定作答')
    expect(text).not.toContain('正确率')
    expect(text.startsWith('【学生姓名】')).toBe(true)
  })

  it('drops the number prefix already in the recognized title', () => {
    const text = buildParentMessage({
      name: 'p.png',
      questions: [question('2', '2. 解方程 x+1=3', [], [answer(false)])],
      verdicts: [[false]],
    })
    expect(text).toContain('1. 第 2 题：解方程 x+1=3')
  })

  it('truncates long titles', () => {
    const text = buildParentMessage({
      name: 'p.png',
      questions: [question('3', '长'.repeat(60), [], [answer(false)])],
      verdicts: [[false]],
    })
    expect(text).toContain(`${'长'.repeat(40)}…`)
  })
})
