// 家长话术：只用本页批改事实（对错、题干、知识点、老师改判）拼成，不编造学生信息。
// 演示阶段用模板代替大模型；接入真实 AI 时保留同样的输入，替换生成函数即可。
import type { Question } from '@/features/grading/api'

export type Verdict = boolean | null

export type ParentMessageInput = {
  // 作业名（卷面文件名），学生姓名系统里没有，留占位让老师填
  name: string
  questions: Question[]
  // verdicts[qi][ai]：当前卷面上的最终判定，已含老师未保存的改判
  verdicts: Verdict[][]
}

const TITLE_LIMIT = 40

function shortTitle(title: string) {
  // 识别出的题干常自带题号（"2. 使方程…"），前面已写"第 N 题"，去掉免得重复
  const text = title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\d+\s*[.、．]\s*/, '')
  return text.length > TITLE_LIMIT ? `${text.slice(0, TITLE_LIMIT)}…` : text
}

const aiVerdict = (q: Question, ai: number): Verdict => {
  const answer = q.answers[ai]
  return answer.ai_is_correct !== undefined
    ? answer.ai_is_correct
    : answer.is_correct
}

export function buildParentMessage({
  name,
  questions,
  verdicts,
}: ParentMessageInput) {
  let correct = 0
  let wrong = 0
  let unknown = 0
  let changed = 0
  const wrongQuestions: Question[] = []
  const weakPoints = new Set<string>()

  questions.forEach((q, qi) => {
    let hasWrong = false
    q.answers.forEach((_, ai) => {
      const v = verdicts[qi]?.[ai] ?? null
      if (v === true) correct += 1
      else if (v === false) wrong += 1
      else unknown += 1
      if (v !== aiVerdict(q, ai)) changed += 1
      if (v === false) hasWrong = true
    })
    if (hasWrong) {
      wrongQuestions.push(q)
      q.knowledge_points.forEach((p) => weakPoints.add(p))
    }
  })

  const answers = correct + wrong + unknown
  const judged = correct + wrong
  const workName = name.replace(/\.[^.]+$/, '')

  let overview = `本次作业共 ${questions.length} 题、${answers} 处作答，其中正确 ${correct} 处、错误 ${wrong} 处`
  overview += unknown ? `，另有 ${unknown} 处尚待老师复核` : ''
  overview += judged
    ? `，已判定部分正确率为 ${Math.round((correct / judged) * 100)}%。`
    : '，暂无已判定作答。'
  if (changed) overview += `以上结果中有 ${changed} 处已由老师人工复核改判。`

  const sections = [
    `【学生姓名】家长您好：`,
    `现将孩子本次作业（${workName}）的批改情况向您反馈如下。`,
    `一、总体情况\n${overview}`,
  ]

  if (wrongQuestions.length) {
    const lines = wrongQuestions.map((q, i) => {
      const points = q.knowledge_points.length
        ? `（知识点：${q.knowledge_points.join('、')}）`
        : ''
      return `${i + 1}. 第 ${q.index} 题：${shortTitle(q.title)}${points}`
    })
    sections.push(`二、需要关注的题目\n${lines.join('\n')}`)
    const focus = weakPoints.size
      ? `重点关注「${[...weakPoints].join('」「')}」相关内容，`
      : ''
    sections.push(
      `三、家庭配合建议\n建议您督促孩子对照课堂笔记独立订正上述错题，${focus}并请孩子口述解题思路，确认真正理解后再完成同类练习。`
    )
  } else if (judged) {
    sections.push(
      `二、整体评价\n本次已判定的作答全部正确，孩子完成情况良好。建议继续保持认真审题、规范书写的习惯。`
    )
  }

  sections.push('如有疑问，欢迎随时与我沟通。感谢您的配合与支持！')
  return sections.join('\n\n')
}
