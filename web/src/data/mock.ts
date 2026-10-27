// 演示用 Mock 数据：结构对齐 PRD 第 8 节的业务对象，数值为虚构。
import samplePage from './sample-page.json'

export type Verdict = 'correct' | 'wrong' | 'review' | 'unanswered'

export type ClassInfo = {
  id: string
  name: string
  subject: string
  grade: string
  studentCount: number
}

export type Student = {
  id: string
  no: string
  name: string
  classId: string
}

export type AssignmentStatus = 'collecting' | 'grading' | 'reviewing' | 'done'

export type Assignment = {
  id: string
  title: string
  classId: string
  dueDate: string
  status: AssignmentStatus
  submitted: number
  total: number
  pendingReview: number
  accuracy: number | null
  hasAnswerKey: boolean
}

export type KnowledgePoint = {
  id: string
  name: string
  chapter: string
  mastery: number
  attempts: number
}

export type Question = {
  id: string
  index: string
  type: string
  title: string
  knowledgePoint: string
  rightAnswers: string[]
  boxes: number[][][]
  wrongSamples: string[]
}

export type StudentAnswer = {
  studentId: string
  questionId: string
  answer: string
  verdict: Verdict
  confidence: number
}

// ---------- 班级与学生 ----------

export const classes: ClassInfo[] = [
  {
    id: 'c3',
    name: '初二(3)班',
    subject: '数学',
    grade: '八年级',
    studentCount: 42,
  },
  {
    id: 'c5',
    name: '初二(5)班',
    subject: '数学',
    grade: '八年级',
    studentCount: 40,
  },
]

const surnames = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗'
const givenNames = [
  '子涵',
  '一诺',
  '浩然',
  '欣怡',
  '宇轩',
  '梓萱',
  '俊杰',
  '雨桐',
  '思远',
  '佳怡',
  '博文',
  '诗涵',
  '明轩',
  '可馨',
  '天佑',
  '语嫣',
  '晨阳',
  '若曦',
  '昊天',
  '梦琪',
  '嘉懿',
  '紫涵',
]

export const students: Student[] = Array.from({ length: 42 }, (_, i) => ({
  id: `s${i + 1}`,
  no: `0803${String(i + 1).padStart(2, '0')}`,
  name: surnames[i % surnames.length] + givenNames[i % givenNames.length],
  classId: 'c3',
}))

// 5 班名单只给作业收缴演示用，不参与批改样例的统计
const class5Students: Student[] = Array.from({ length: 40 }, (_, i) => ({
  id: `c5s${i + 1}`,
  no: `0805${String(i + 1).padStart(2, '0')}`,
  name:
    surnames[(i + 7) % surnames.length] +
    givenNames[(i + 3) % givenNames.length],
  classId: 'c5',
}))

export function classStudents(classId: string) {
  return [...students, ...class5Students].filter((s) => s.classId === classId)
}

// ---------- 作业 ----------

export const assignments: Assignment[] = [
  {
    id: 'a1',
    title: '5.1 一元一次方程 · 课时作业',
    classId: 'c3',
    dueDate: '10-27',
    status: 'reviewing',
    submitted: 42,
    total: 42,
    pendingReview: 17,
    accuracy: 0.83,
    hasAnswerKey: true,
  },
  {
    id: 'a2',
    title: '5.1 一元一次方程 · 课时作业',
    classId: 'c5',
    dueDate: '10-27',
    status: 'collecting',
    submitted: 31,
    total: 40,
    pendingReview: 0,
    accuracy: null,
    hasAnswerKey: true,
  },
  {
    id: 'a3',
    title: '4.3 整式的加减 · 单元小测',
    classId: 'c3',
    dueDate: '10-24',
    status: 'done',
    submitted: 42,
    total: 42,
    pendingReview: 0,
    accuracy: 0.76,
    hasAnswerKey: true,
  },
  {
    id: 'a4',
    title: '4.2 合并同类项 · 同步练习',
    classId: 'c3',
    dueDate: '10-22',
    status: 'done',
    submitted: 41,
    total: 42,
    pendingReview: 0,
    accuracy: 0.81,
    hasAnswerKey: false,
  },
  {
    id: 'a5',
    title: '4.3 整式的加减 · 单元小测',
    classId: 'c5',
    dueDate: '10-24',
    status: 'grading',
    submitted: 40,
    total: 40,
    pendingReview: 0,
    accuracy: null,
    hasAnswerKey: true,
  },
]

export const statusMeta: Record<
  AssignmentStatus,
  {
    label: string
    variant: 'default' | 'secondary' | 'outline' | 'destructive'
  }
> = {
  collecting: { label: '收集中', variant: 'outline' },
  grading: { label: 'AI 批改中', variant: 'secondary' },
  reviewing: { label: '待复核', variant: 'destructive' },
  done: { label: '已完成', variant: 'default' },
}

// ---------- 示例卷面（来自真实批改结果） ----------

type RawAnswer = { handwriting: string; box: number[][] }
type RawQuestion = {
  index: string
  type: string
  title: string
  knowledge_points: string[]
  answers: RawAnswer[]
}

const wrongSampleMap: Record<string, string[]> = {
  '1': ['等量', '相同'],
  '2': ['式子', '代数式'],
  '3': ['数', '解'],
  '4': ['二个', '分式', '最高次数是1'],
  '5': ['C', 'A'],
  '6': ['B', 'C'],
  '7': ['A', 'D'],
  '8': ['$x+4=12$', '$12÷4=3$'],
  '9': ['$x^2-2x=10$', '$(x-\\frac{1}{2})^2=10$'],
}

export const pageSize = { width: samplePage.width, height: samplePage.height }

export const questions: Question[] = (
  samplePage.questions as RawQuestion[]
).map((q) => ({
  id: `q${q.index}`,
  index: q.index,
  type: q.type,
  title: q.title,
  knowledgePoint: q.knowledge_points[0] ?? '',
  rightAnswers: q.answers.map((a) => a.handwriting),
  boxes: q.answers.map((a) => a.box),
  wrongSamples: wrongSampleMap[q.index] ?? ['—'],
}))

// 每道题的错误率不同，模拟真实班级的共性错误
const errorRate: Record<string, number> = {
  q1: 0.05,
  q2: 0.1,
  q3: 0.18,
  q4: 0.32,
  q5: 0.12,
  q6: 0.38,
  q7: 0.15,
  q8: 0.08,
  q9: 0.45,
}

// 固定种子的伪随机，保证每次刷新数据一致
function seeded(seed: number) {
  const x = Math.sin(seed) * 10000
  return x - Math.floor(x)
}

export const studentAnswers: StudentAnswer[] = students.flatMap((s, si) =>
  questions.map((q, qi) => {
    const r = seeded((si + 1) * 31 + (qi + 1) * 7)
    const c = seeded((si + 1) * 13 + (qi + 1) * 17)
    const isWrong = r < errorRate[q.id]
    const lowConfidence = c < 0.08
    const answer = isWrong
      ? q.wrongSamples[Math.floor(c * q.wrongSamples.length)]
      : q.rightAnswers.join('；')
    let verdict: Verdict = isWrong ? 'wrong' : 'correct'
    if (si === 0) verdict = q.id === 'q9' ? 'review' : 'correct'
    else if (lowConfidence) verdict = 'review'
    else if (r > 0.985) verdict = 'unanswered'
    return {
      studentId: s.id,
      questionId: q.id,
      answer: verdict === 'unanswered' ? '' : answer,
      verdict,
      confidence: lowConfidence ? 0.42 + c : 0.9 + c * 0.1,
    }
  })
)

export function questionStats(questionId: string) {
  const list = studentAnswers.filter((a) => a.questionId === questionId)
  const count = (v: Verdict) => list.filter((a) => a.verdict === v).length
  return {
    correct: count('correct'),
    wrong: count('wrong'),
    review: count('review'),
    unanswered: count('unanswered'),
    total: list.length,
  }
}

// ---------- 讲评清单 ----------

export const errorCauses: Record<string, { cause: string; tip: string }> = {
  q9: {
    cause: '列式错误：把“它的 1/2”理解成“1/2 本身”',
    tip: '强调“某数的几分之几”要乘以该数',
  },
  q6: {
    cause: '代入求值时移项变号出错',
    tip: '复习等式性质 1，示范 2+a=6 的移项',
  },
  q4: {
    cause: '一元一次方程定义要素不全',
    tip: '对比“整式、一个未知数、次数为 1”三个条件',
  },
  q3: {
    cause: '混淆“方程的解”与“解方程”',
    tip: '用“名词 vs 动作”区分两个概念',
  },
}

// ---------- 学情 ----------

export const knowledgePoints: KnowledgePoint[] = [
  {
    id: 'k1',
    name: '等式的定义',
    chapter: '5.1 方程',
    mastery: 0.94,
    attempts: 3,
  },
  {
    id: 'k2',
    name: '方程的定义',
    chapter: '5.1 方程',
    mastery: 0.89,
    attempts: 3,
  },
  {
    id: 'k3',
    name: '方程的解与解方程',
    chapter: '5.1 方程',
    mastery: 0.78,
    attempts: 4,
  },
  {
    id: 'k4',
    name: '一元一次方程的定义',
    chapter: '5.1 方程',
    mastery: 0.66,
    attempts: 4,
  },
  {
    id: 'k5',
    name: '一元一次方程的解',
    chapter: '5.1 方程',
    mastery: 0.61,
    attempts: 5,
  },
  { id: 'k6', name: '列方程', chapter: '5.1 方程', mastery: 0.55, attempts: 3 },
  {
    id: 'k7',
    name: '同类项',
    chapter: '4.2 合并同类项',
    mastery: 0.85,
    attempts: 6,
  },
  {
    id: 'k8',
    name: '合并同类项',
    chapter: '4.2 合并同类项',
    mastery: 0.79,
    attempts: 6,
  },
  {
    id: 'k9',
    name: '去括号',
    chapter: '4.3 整式的加减',
    mastery: 0.63,
    attempts: 5,
  },
  {
    id: 'k10',
    name: '整式加减运算',
    chapter: '4.3 整式的加减',
    mastery: 0.71,
    attempts: 5,
  },
]

export const accuracyTrend = [
  { name: '10-13', 三班: 0.78, 五班: 0.74 },
  { name: '10-15', 三班: 0.82, 五班: 0.77 },
  { name: '10-17', 三班: 0.75, 五班: 0.79 },
  { name: '10-20', 三班: 0.8, 五班: 0.76 },
  { name: '10-22', 三班: 0.81, 五班: 0.8 },
  { name: '10-24', 三班: 0.76, 五班: 0.73 },
  { name: '10-27', 三班: 0.83, 五班: 0.78 },
]

export const errorTypeShare = [
  { type: '计算错误', value: 34 },
  { type: '概念不清', value: 27 },
  { type: '审题错误', value: 18 },
  { type: '步骤缺失', value: 13 },
  { type: '书写不规范', value: 8 },
]

// ---------- 备课 ----------

export type LessonStatus = 'done' | 'draft' | 'todo'

export type Lesson = {
  id: string
  chapter: string
  title: string
  date: string
  classes: string
  status: LessonStatus
}

export const lessons: Lesson[] = [
  {
    id: 'l1',
    chapter: '第五章 一元一次方程',
    title: '5.1 方程（第 1 课时）',
    date: '10-23 周四',
    classes: '3班 · 5班',
    status: 'done',
  },
  {
    id: 'l2',
    chapter: '第五章 一元一次方程',
    title: '5.1 方程（第 2 课时）',
    date: '10-27 周一',
    classes: '3班 · 5班',
    status: 'done',
  },
  {
    id: 'l3',
    chapter: '第五章 一元一次方程',
    title: '讲评课：5.1 课时作业',
    date: '10-28 周二',
    classes: '3班',
    status: 'draft',
  },
  {
    id: 'l4',
    chapter: '第五章 一元一次方程',
    title: '5.2 等式的性质',
    date: '10-29 周三',
    classes: '3班 · 5班',
    status: 'draft',
  },
  {
    id: 'l5',
    chapter: '第五章 一元一次方程',
    title: '5.3 解一元一次方程（移项）',
    date: '10-30 周四',
    classes: '3班 · 5班',
    status: 'todo',
  },
  {
    id: 'l6',
    chapter: '第五章 一元一次方程',
    title: '5.3 解一元一次方程（去括号）',
    date: '10-31 周五',
    classes: '3班 · 5班',
    status: 'todo',
  },
]

export const lessonStatusMeta: Record<LessonStatus, string> = {
  done: '已定稿',
  draft: '草稿',
  todo: '未开始',
}

export type Source = {
  label: string
  kind: 'textbook' | 'standard' | 'plan' | 'insight' | 'reflection'
}

export type PlanSection = {
  id: string
  title: string
  body: string
  insight?: string
  sources: Source[]
  edited?: boolean
}

export const lessonPlan: PlanSection[] = [
  {
    id: 'goal',
    title: '教学目标',
    body: '1. 理解等式的两条基本性质，能用语言和符号表示。\n2. 会运用等式的性质对等式进行变形，为解方程打基础。\n3. 经历“观察天平—猜想—验证”的过程，体会从具体到抽象的思想。',
    sources: [
      { label: '课标 · 方程与不等式', kind: 'standard' },
      { label: '人教版七上 P.81', kind: 'textbook' },
    ],
  },
  {
    id: 'insight',
    title: '学情分析',
    body: '学生已掌握方程和方程的解的概念，但在代入求值、移项时符号处理不稳定。',
    insight:
      '本班 38% 的学生在“若 x=1 是方程 2x+a=6 的解，求 a”一题出错，主要是移项变号错误。新授前建议用 3 分钟复习。',
    sources: [
      { label: '5.1 课时作业 · 第 6 题', kind: 'insight' },
      { label: '学情 · 一元一次方程的解 61%', kind: 'insight' },
    ],
  },
  {
    id: 'process',
    title: '教学过程',
    body: '【导入 5′】天平实验：左右两盘同时放入或取走相同砝码，天平保持平衡。\n【新授 15′】归纳性质 1 与性质 2，强调“同一个数”“除数不能为 0”。\n【例题 10′】例 1：利用等式性质解 x+7=26，-5x=20。\n【巩固 10′】分层练习 A/B 两组。\n【小结 5′】学生用一句话总结两条性质。',
    sources: [
      { label: '去年教案 · 5.2 等式的性质', kind: 'plan' },
      { label: '课后反思：“天平动画比实物更清楚”', kind: 'reflection' },
    ],
    edited: true,
  },
  {
    id: 'homework',
    title: '作业布置',
    body: '必做：课本 P.84 练习 1、2；选做：分层练习 B 组第 3 题。答案将自动成为该作业的标准答案。',
    sources: [{ label: '人教版七上 P.84', kind: 'textbook' }],
  },
]

// ---------- 知识库 ----------

export type ResourceType =
  | '教案'
  | '课件'
  | '试卷'
  | '教辅答案'
  | '学案'
  | '沟通范例'
  | '学校规范'

export type Resource = {
  id: string
  title: string
  type: ResourceType
  chapter: string
  updatedAt: string
  source: '上传' | '自动沉淀'
  citedCount: number
}

export const resources: Resource[] = [
  {
    id: 'r1',
    title: '5.2 等式的性质（2025 版）',
    type: '教案',
    chapter: '5.2 等式的性质',
    updatedAt: '2025-11-03',
    source: '上传',
    citedCount: 4,
  },
  {
    id: 'r2',
    title: '5.1 方程 第 2 课时',
    type: '教案',
    chapter: '5.1 方程',
    updatedAt: '2026-10-26',
    source: '自动沉淀',
    citedCount: 1,
  },
  {
    id: 'r3',
    title: '一元一次方程 单元课件',
    type: '课件',
    chapter: '第五章',
    updatedAt: '2025-11-10',
    source: '上传',
    citedCount: 6,
  },
  {
    id: 'r4',
    title: '第四章 整式的加减 单元测试卷',
    type: '试卷',
    chapter: '第四章',
    updatedAt: '2026-10-24',
    source: '上传',
    citedCount: 2,
  },
  {
    id: 'r5',
    title: '同步作业本 第五章 答案',
    type: '教辅答案',
    chapter: '第五章',
    updatedAt: '2026-10-20',
    source: '上传',
    citedCount: 9,
  },
  {
    id: 'r6',
    title: '讲评清单 · 5.1 课时作业',
    type: '学案',
    chapter: '5.1 方程',
    updatedAt: '2026-10-27',
    source: '自动沉淀',
    citedCount: 0,
  },
  {
    id: 'r7',
    title: '期中前家长群通知（范例）',
    type: '沟通范例',
    chapter: '—',
    updatedAt: '2025-11-01',
    source: '上传',
    citedCount: 3,
  },
  {
    id: 'r8',
    title: '实验中学 教案格式要求',
    type: '学校规范',
    chapter: '—',
    updatedAt: '2026-09-01',
    source: '上传',
    citedCount: 12,
  },
]

export type BankQuestion = {
  id: string
  stem: string
  knowledgePoint: string
  difficulty: '易' | '中' | '难'
  classAccuracy: number | null
  source: string
}

export const questionBank: BankQuestion[] = [
  {
    id: 'b1',
    stem: '若 x=1 是关于 x 的方程 2x+a=6 的解，则 a 的值是？',
    knowledgePoint: '一元一次方程的解',
    difficulty: '中',
    classAccuracy: 0.62,
    source: '5.1 课时作业',
  },
  {
    id: 'b2',
    stem: '某数的平方与它的 1/2 的差等于 10，列出方程。',
    knowledgePoint: '列方程',
    difficulty: '中',
    classAccuracy: 0.55,
    source: '5.1 课时作业',
  },
  {
    id: 'b3',
    stem: '下列等式中是一元一次方程的是？',
    knowledgePoint: '一元一次方程的定义',
    difficulty: '易',
    classAccuracy: 0.88,
    source: '5.1 课时作业',
  },
  {
    id: 'b4',
    stem: '化简：3(2a-b)-2(a+3b)',
    knowledgePoint: '去括号',
    difficulty: '中',
    classAccuracy: 0.64,
    source: '4.3 单元小测',
  },
  {
    id: 'b5',
    stem: '利用等式的性质解方程：-5x=20',
    knowledgePoint: '等式的性质',
    difficulty: '易',
    classAccuracy: null,
    source: '备课生成',
  },
]

export type KpNode = { name: string; children?: KpNode[] }

export const knowledgeTree: KpNode[] = [
  {
    name: '数与代数',
    children: [
      {
        name: '整式的加减',
        children: [
          { name: '同类项' },
          { name: '合并同类项' },
          { name: '去括号' },
          { name: '整式加减运算' },
        ],
      },
      {
        name: '一元一次方程',
        children: [
          { name: '等式的定义' },
          { name: '方程的定义' },
          { name: '方程的解与解方程' },
          { name: '一元一次方程的定义' },
          { name: '等式的性质' },
          { name: '移项' },
          { name: '去括号与去分母' },
          { name: '列方程解应用题' },
        ],
      },
    ],
  },
  {
    name: '图形与几何',
    children: [{ name: '几何图形初步' }, { name: '相交线与平行线' }],
  },
]
