import { beforeEach, describe, expect, it } from 'vitest'
import { type Answer, type Point, type Verdict } from '../api'
import {
  cropBox,
  fmtScore,
  isHighConfidence,
  needsReview,
  QUICK_COMMENTS,
  readRecentComments,
  rememberComments,
  scoreOf,
  verdictText,
} from './review-rules'

const answer = (fields: Partial<Answer> = {}): Answer => ({
  handwriting: '',
  is_correct: true,
  right_answer: '',
  analysis: '',
  box: [],
  ...fields,
})

describe('review rules', () => {
  beforeEach(() => localStorage.clear())

  it('flags answers that still need a human look', () => {
    expect(needsReview(answer(), true)).toBe(false)
    expect(needsReview(answer({ needs_review: true }), true)).toBe(true)
    expect(needsReview(answer(), null)).toBe(true)
    expect(needsReview(answer({ llm_review: { agree: false } }), true)).toBe(
      true
    )
    expect(needsReview(answer({ review_flags: ['学科不匹配'] }), true)).toBe(
      true
    )
    expect(needsReview(answer({ llm_review: { agree: true } }), true)).toBe(
      false
    )
  })

  it('names and scores the four verdict states', () => {
    expect(
      ([true, false, 'partial', null] as Verdict[]).map(verdictText)
    ).toEqual(['对', '错', '半对', '待定'])
    expect(([true, 'partial', false, null] as Verdict[]).map(scoreOf)).toEqual([
      1, 0.5, 0, 0,
    ])
    expect(fmtScore(3)).toBe('3')
    expect(fmtScore(2.5)).toBe('2.5')
    // 半对是明确判定，不该因为 needs_review 为空就被当成待复核
    expect(needsReview(answer({ is_correct: 'partial' }), 'partial')).toBe(
      false
    )
    expect(isHighConfidence(answer({ is_correct: 'partial' }), 'partial')).toBe(
      true
    )
  })

  it('only treats unflagged, settled verdicts as high confidence', () => {
    expect(isHighConfidence(answer(), true)).toBe(true)
    expect(isHighConfidence(answer(), false)).toBe(true)
    expect(isHighConfidence(answer(), null)).toBe(false)
    expect(isHighConfidence(answer({ needs_review: true }), true)).toBe(false)
    expect(
      isHighConfidence(
        answer({ llm_review: { confidence: 'high', agree: true } }),
        true
      )
    ).toBe(true)
    expect(
      isHighConfidence(
        answer({ llm_review: { confidence: 'medium', agree: true } }),
        true
      )
    ).toBe(false)
    expect(
      isHighConfidence(
        answer({ llm_review: { confidence: 'low', agree: true } }),
        true
      )
    ).toBe(false)
  })

  it('matches the backend crop box and stays inside the page', () => {
    const box = [
      [100, 100],
      [140, 100],
      [140, 130],
      [100, 130],
    ] as Point[]
    expect(cropBox(box, 400, 600)).toEqual({ x: 40, y: 55, w: 160, h: 120 })
    expect(
      cropBox(
        [
          [900, 500],
          [950, 500],
          [950, 560],
          [900, 560],
        ] as Point[],
        1000,
        600
      )
    ).toEqual({ x: 840, y: 464, w: 160, h: 132 })
    expect(cropBox([], 100, 100)).toBeNull()
    expect(
      cropBox(
        [
          [5, 5],
          [5, 5],
          [5, 5],
          [5, 5],
        ],
        100,
        100
      )
    ).toBeNull()
  })

  it('remembers recent comments locally without duplicating presets', () => {
    expect(readRecentComments()).toEqual([])
    rememberComments(['  很好 ', '', '字迹工整'])
    expect(readRecentComments()).toEqual(['字迹工整', '很好'])
    rememberComments(['很好', '再想想'])
    expect(readRecentComments()).toEqual(['再想想', '很好', '字迹工整'])
    expect(QUICK_COMMENTS).toContain('注意审题')
    localStorage.setItem('grading-recent-comments', '{bad json')
    expect(readRecentComments()).toEqual([])
  })
})
