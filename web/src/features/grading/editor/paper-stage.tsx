import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import type Konva from 'konva'
import { type KonvaEventObject } from 'konva/lib/Node'
import { Minus, Plus, Scan } from 'lucide-react'
import {
  Group,
  Image as KonvaImage,
  Layer,
  Path,
  Rect,
  Stage,
  Text,
} from 'react-konva'
import { Button } from '@/components/ui/button'
import {
  type Annotation,
  type MarkPlacement,
  type PathAnnotation,
  type Question,
  type TextAnnotation,
  type Verdict,
} from '../api'
import {
  type InputPoint,
  boxOf,
  markPaths,
  penOptions,
  strokePath,
  translatePath,
} from './ink'
import {
  obstaclesOf,
  othersOf,
  placeCheck,
  placeGlyph,
  type Box,
} from './ink-placement'
import { MarkActions } from './mark-actions'
import { type ToolSettings } from './tools'
import { verdictKey } from './use-editor-state'

export type PaperStageHandle = { exportPng: () => string | null }

type PaperStageProps = {
  readOnly?: boolean
  ref?: Ref<PaperStageHandle>
  imageUrl: string
  // 作文建议分 / 普通作业得分，以红笔写在卷面右上角（随 AI 图层显隐，导出图片时一并输出）
  scoreText?: string
  // 外部请求：下一次点击卷面时把给定文字放上去（补充发现一键落标）
  pendingTextRequest?: { id: string; text: string } | null
  onPendingTextHandled?: (id: string) => void
  width: number
  height: number
  questions: Question[]
  verdictOf: (questionIndex: number, answerIndex: number) => Verdict
  markOf: (questionIndex: number, answerIndex: number) => MarkPlacement
  items: Annotation[]
  settings: ToolSettings
  showAi: boolean
  showTeacher: boolean
  selectedAnswer: string | null
  onSelectAnswer: (key: string | null) => void
  onCycleVerdict: (questionIndex: number, answerIndex: number) => void
  onSetVerdict: (qi: number, ai: number, value: Verdict) => void
  onSetMark: (qi: number, ai: number, mark: MarkPlacement) => void
  onAddItem: (item: Annotation) => void
  onReplaceItem: (item: Annotation) => void
  onRemoveItems: (ids: string[]) => void
}

// size 为连续值 1–16，按线性比例映射到画笔/印章/字号（6 约等于旧的 M 档）
const penSize = (s: number) => Math.round(s * 1.5)
const stampSize = (s: number) => Math.round(s * 12)
const fontSize = (s: number) => Math.round(s * 7)
const AI_RED = '#d92d20'
const AI_AMBER = '#d97706'

const newId = () =>
  `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

function useHtmlImage(url: string) {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    const img = new window.Image()
    img.onload = () => setImage(img)
    img.src = url
    return () => {
      img.onload = null
    }
  }, [url])
  return image
}

function useContainerSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      })
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

type TextDraft = {
  id: string | null
  x: number
  y: number
  value: string
  // 预填文字：落点确定后直接成字，不再弹输入框
  skipEditor?: boolean
}

type View = { scale: number; x: number; y: number }

const ACTION_BAR_HALF_WIDTH = 150

// 操作条默认在答案上方居中；贴边时向内收，顶部放不下时改到答案下方
function actionBarPosition(
  view: View,
  rect: { x: number; y: number; width: number; height: number },
  containerWidth: number
) {
  const center = view.x + (rect.x + rect.width / 2) * view.scale
  const left = Math.min(
    Math.max(center, ACTION_BAR_HALF_WIDTH),
    Math.max(containerWidth - ACTION_BAR_HALF_WIDTH, ACTION_BAR_HALF_WIDTH)
  )
  const top = view.y + rect.y * view.scale
  const below = top < 60
  return {
    left,
    top: below ? view.y + (rect.y + rect.height) * view.scale : top,
    below,
  }
}

// 默认“适合宽度”：竖版卷面铺满横向，上下用滚轮或抓手翻动
function fitView(
  box: { width: number; height: number },
  width: number,
  height: number
): View {
  if (!box.width || !box.height || !width || !height)
    return { scale: 1, x: 0, y: 0 }
  const scale = Math.min((box.width - 48) / width, 2)
  return { scale, x: (box.width - width * scale) / 2, y: 16 }
}

export function PaperStage(props: PaperStageProps) {
  const { ref, imageUrl, width, height, settings, items, questions } = props
  const image = useHtmlImage(imageUrl)
  const [containerRef, box] = useContainerSize()
  const stageRef = useRef<Konva.Stage>(null)
  const [customView, setView] = useState<View | null>(null)
  const [live, setLive] = useState<{
    points: InputPoint[]
    simulate: boolean
  } | null>(null)
  const [pickedItem, setSelectedItem] = useState<string | null>(null)
  const [erasing, setErasing] = useState<Set<string>>(new Set())
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null)
  const [spaceDown, setSpaceDown] = useState(false)
  const penSeen = useRef(false)
  const pendingText = useRef<TextDraft | null>(null)
  const placeRequest = useRef(props.pendingTextRequest ?? null)
  useEffect(() => {
    placeRequest.current = props.pendingTextRequest ?? null
  }, [props.pendingTextRequest])

  const panning = props.readOnly || settings.tool === 'hand' || spaceDown
  const selectedItem = settings.tool === 'select' ? pickedItem : null
  const selectedMark = props.selectedAnswer
    ? (props.selectedAnswer.split('-').map(Number) as [number, number])
    : null
  const selectedRect = selectedMark
    ? (() => {
        const box = questions[selectedMark[0]]?.answers[selectedMark[1]]?.box
        return box && box.length >= 4 ? boxOf(box) : null
      })()
    : null

  // 未手动缩放时始终“适合宽度”，容器变化自动重算
  const view = customView ?? fitView(box, width, height)
  // 批注避让用的障碍：本页全部题目框与作答框
  const obstacles = useMemo(() => obstaclesOf(questions), [questions])
  const fit = () => setView(null)

  const zoomAt = (factor: number, cx = box.width / 2, cy = box.height / 2) =>
    setView((prev) => {
      const v = prev ?? view
      const scale = Math.min(Math.max(v.scale * factor, 0.1), 6)
      const k = scale / v.scale
      return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }
    })

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !(
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLInputElement
        )
      ) {
        e.preventDefault()
        setSpaceDown(true)
      }
      const deleting =
        !props.readOnly &&
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !textDraft &&
        !(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        )
      if (deleting && selectedItem) {
        props.onRemoveItems([selectedItem])
        setSelectedItem(null)
      } else if (deleting && selectedMark && settings.tool === 'select') {
        const [qi, ai] = selectedMark
        props.onSetMark(qi, ai, { ...props.markOf(qi, ai), hidden: true })
      }
      if (e.key === 'Escape') {
        setSelectedItem(null)
        props.onSelectAnswer(null)
      }
    }
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpaceDown(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [selectedItem, selectedMark, textDraft, settings.tool, props])

  useImperativeHandle(ref, () => ({
    exportPng: () => {
      const stage = stageRef.current
      if (!stage) return null
      const overlays = stage.find('.ui-overlay')
      overlays.forEach((n) => n.hide())
      const url = stage.toDataURL({
        x: view.x,
        y: view.y,
        width: width * view.scale,
        height: height * view.scale,
        pixelRatio: 1 / view.scale,
      })
      overlays.forEach((n) => n.show())
      return url
    },
  }))

  // 屏幕坐标 → 原图像素坐标；合并事件让快速书写也不丢点
  const toImagePoints = (evt: PointerEvent): InputPoint[] => {
    const stage = stageRef.current!
    const rect = stage.container().getBoundingClientRect()
    const events = evt.getCoalescedEvents?.() ?? []
    return (events.length ? events : [evt]).map((ev) => [
      (ev.clientX - rect.left - view.x) / view.scale,
      (ev.clientY - rect.top - view.y) / view.scale,
      ev.pressure || 0.5,
    ])
  }

  const itemIdAt = (target: Konva.Node) => {
    const group = target.findAncestor('.teacher-item', true)
    return group?.id() || null
  }

  const handlePointerDown = (e: KonvaEventObject<PointerEvent>) => {
    const evt = e.evt
    if (evt.pointerType === 'pen') penSeen.current = true
    const placing = !props.readOnly && placeRequest.current !== null
    // 防误触：用过手写笔后，手指只负责平移
    if (
      (panning && !placing) ||
      (evt.pointerType === 'touch' && penSeen.current)
    )
      return
    const [point] = toImagePoints(evt)
    const { tool } = settings
    if (placing) {
      pendingText.current = {
        id: null,
        x: point[0],
        y: point[1],
        value: placeRequest.current!.text,
        skipEditor: true,
      }
      return
    }

    if (tool === 'pen' || tool === 'highlighter') {
      setLive({ points: [point], simulate: evt.pointerType !== 'pen' })
    } else if (tool === 'eraser') {
      setErasing(new Set())
      eraseAt(e.target)
    } else if (tool === 'stamp') {
      const size = stampSize(settings.size)
      const d = markPaths(
        settings.stamp,
        point[0],
        point[1],
        size,
        point[0] * 7 + point[1] * 13
      ).join(' ')
      props.onAddItem({
        id: newId(),
        type: 'path',
        d,
        fill: settings.color,
        stroke: 'none',
        stroke_width: 0,
      })
    } else if (tool === 'text') {
      pendingText.current = { id: null, x: point[0], y: point[1], value: '' }
    } else if (
      tool === 'select' &&
      (e.target === e.target.getStage() || e.target.name() === 'paper')
    ) {
      setSelectedItem(null)
      props.onSelectAnswer(null)
    }
  }

  const handlePointerMove = (e: KonvaEventObject<PointerEvent>) => {
    if (props.readOnly) return
    if (live) {
      const points = toImagePoints(e.evt)
      setLive((prev) =>
        prev ? { ...prev, points: [...prev.points, ...points] } : prev
      )
    } else if (settings.tool === 'eraser' && e.evt.buttons === 1) {
      eraseAt(e.target)
    }
  }

  const handlePointerUp = () => {
    if (props.readOnly) return
    if (pendingText.current?.skipEditor) {
      const draft = pendingText.current
      props.onAddItem({
        id: newId(),
        type: 'text',
        x: draft.x,
        y: draft.y,
        text: draft.value,
        color: settings.color,
        font_size: fontSize(settings.size),
      })
      if (placeRequest.current)
        props.onPendingTextHandled?.(placeRequest.current.id)
      placeRequest.current = null
      pendingText.current = null
      return
    }
    if (pendingText.current) {
      setTextDraft(pendingText.current)
      pendingText.current = null
    }
    if (live) {
      const kind = settings.tool === 'highlighter' ? 'highlighter' : 'pen'
      const d = strokePath(
        live.points,
        penOptions(kind, penSize(settings.size), live.simulate)
      )
      if (d) {
        props.onAddItem({
          id: newId(),
          type: 'path',
          d,
          fill: settings.color,
          stroke: 'none',
          stroke_width: 0,
          ...(kind === 'highlighter' ? { opacity: 0.3 } : {}),
        })
      }
      setLive(null)
    }
    if (erasing.size) {
      props.onRemoveItems([...erasing])
      setErasing(new Set())
    }
  }

  const eraseAt = (target: Konva.Node) => {
    const id = itemIdAt(target)
    if (id && !erasing.has(id)) setErasing((prev) => new Set(prev).add(id))
  }

  const handleWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault()
    const pointer = stageRef.current?.getPointerPosition()
    if (e.evt.ctrlKey || e.evt.metaKey) {
      zoomAt(Math.exp(-e.evt.deltaY * 0.01), pointer?.x, pointer?.y)
    } else {
      const { deltaX, deltaY } = e.evt
      setView((prev) => {
        const v = prev ?? view
        return { ...v, x: v.x - deltaX, y: v.y - deltaY }
      })
    }
  }

  const commitText = () => {
    if (!textDraft) return
    const value = textDraft.value.trim()
    const existing = items.find((i) => i.id === textDraft.id) as
      | TextAnnotation
      | undefined
    if (existing) {
      if (!value) props.onRemoveItems([existing.id])
      else if (value !== existing.text)
        props.onReplaceItem({ ...existing, text: value })
    } else if (value) {
      props.onAddItem({
        id: newId(),
        type: 'text',
        x: textDraft.x,
        y: textDraft.y,
        text: value,
        color: settings.color,
        font_size: fontSize(settings.size),
      })
    }
    setTextDraft(null)
  }

  const handleDragEnd = (item: Annotation, node: Konva.Node) => {
    const dx = node.x()
    const dy = node.y()
    node.position({ x: 0, y: 0 })
    if (!dx && !dy) return
    props.onReplaceItem(
      item.type === 'path'
        ? { ...item, d: translatePath(item.d, dx, dy) }
        : { ...item, x: item.x + dx, y: item.y + dy }
    )
  }

  const livePath = useMemo(() => {
    if (!live) return null
    const kind = settings.tool === 'highlighter' ? 'highlighter' : 'pen'
    return strokePath(
      live.points,
      penOptions(kind, penSize(settings.size), live.simulate)
    )
  }, [live, settings.tool, settings.size])

  const aiInteractive = settings.tool === 'select'
  const teacherInteractive =
    settings.tool === 'select' || settings.tool === 'eraser'

  const cursor = panning
    ? 'grab'
    : {
        select: 'default',
        pen: 'crosshair',
        highlighter: 'crosshair',
        stamp: 'copy',
        text: 'text',
        eraser: 'cell',
        hand: 'grab',
      }[settings.tool]

  return (
    <div
      ref={containerRef}
      className='relative size-full overflow-hidden bg-muted/40'
      style={{ cursor, touchAction: 'none' }}
    >
      <Stage
        ref={stageRef}
        width={box.width}
        height={box.height}
        scaleX={view.scale}
        scaleY={view.scale}
        x={view.x}
        y={view.y}
        draggable={panning}
        onDragEnd={(e) => {
          if (e.target === stageRef.current)
            setView({ ...view, x: e.target.x(), y: e.target.y() })
        }}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      >
        <Layer listening={!panning}>
          <Rect
            name='paper'
            width={width}
            height={height}
            fill='white'
            shadowColor='black'
            shadowOpacity={0.12}
            shadowBlur={16}
          />
          {image && (
            <KonvaImage
              name='paper'
              image={image}
              width={width}
              height={height}
            />
          )}
        </Layer>

        <Layer listening={aiInteractive && !panning} visible={props.showAi}>
          {props.scoreText && (
            <Text
              text={props.scoreText}
              x={width * 0.62}
              y={height * 0.015}
              width={width * 0.35}
              align='right'
              fontSize={Math.round(width * 0.045)}
              fontFamily='"Kaiti SC", "STKaiti", "KaiTi", cursive'
              fontStyle='bold'
              fill={AI_RED}
              listening={false}
            />
          )}
          {questions.flatMap((q, qi) =>
            q.answers.map((answer, ai) => {
              if (answer.box.length < 4) return null
              const key = verdictKey(qi, ai)
              const rect = boxOf(answer.box)
              return (
                <AiMark
                  key={key}
                  rect={rect}
                  verdict={props.verdictOf(qi, ai)}
                  mark={props.markOf(qi, ai)}
                  selected={props.selectedAnswer === key}
                  draggable={aiInteractive}
                  pageWidth={width}
                  pageHeight={height}
                  obstacles={obstacles}
                  onSelect={() => {
                    setSelectedItem(null)
                    props.onSelectAnswer(key)
                  }}
                  onCycle={() => props.onCycleVerdict(qi, ai)}
                  onMove={(dx, dy) =>
                    props.onSetMark(qi, ai, { ...props.markOf(qi, ai), dx, dy })
                  }
                />
              )
            })
          )}
        </Layer>

        <Layer
          listening={teacherInteractive && !panning}
          visible={props.showTeacher}
        >
          {items.map((item) => (
            <Group
              key={item.id}
              id={item.id}
              name='teacher-item'
              visible={!erasing.has(item.id)}
              draggable={settings.tool === 'select'}
              onPointerDown={(e) => {
                if (settings.tool !== 'select') return
                e.cancelBubble = true
                setSelectedItem(item.id)
              }}
              onDblClick={() => {
                if (item.type === 'text')
                  setTextDraft({
                    id: item.id,
                    x: item.x,
                    y: item.y,
                    value: item.text,
                  })
              }}
              onDragEnd={(e) => handleDragEnd(item, e.target)}
            >
              <ItemShape item={item} selected={selectedItem === item.id} />
            </Group>
          ))}
          {livePath && (
            <Path
              data={livePath}
              fill={settings.color}
              opacity={settings.tool === 'highlighter' ? 0.3 : 1}
              listening={false}
            />
          )}
        </Layer>
      </Stage>

      {textDraft && (
        <textarea
          autoFocus
          value={textDraft.value}
          onChange={(e) =>
            setTextDraft({ ...textDraft, value: e.target.value })
          }
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              commitText()
            }
            if (e.key === 'Escape') setTextDraft(null)
          }}
          placeholder='写批语，回车确认'
          className='absolute min-w-40 resize-none rounded border border-primary bg-background/90 px-1 font-[cursive] outline-none'
          style={{
            left: view.x + textDraft.x * view.scale,
            top: view.y + textDraft.y * view.scale,
            color: settings.color,
            fontSize: fontSize(settings.size) * view.scale,
            lineHeight: 1.2,
          }}
          rows={Math.max(textDraft.value.split('\n').length, 1)}
        />
      )}

      {selectedMark &&
        selectedRect &&
        aiInteractive &&
        props.showAi &&
        !textDraft && (
          <MarkActions
            {...actionBarPosition(view, selectedRect, box.width)}
            verdict={props.verdictOf(...selectedMark)}
            mark={props.markOf(...selectedMark)}
            onVerdict={(v) => props.onSetVerdict(...selectedMark, v)}
            onMark={(m) => props.onSetMark(...selectedMark, m)}
          />
        )}

      <div className='absolute end-3 bottom-3 flex items-center gap-1 rounded-lg border bg-background/95 p-1 shadow-sm'>
        <Button
          size='icon'
          variant='ghost'
          className='size-7'
          onClick={() => zoomAt(1 / 1.2)}
          aria-label='缩小'
        >
          <Minus />
        </Button>
        <span className='w-12 text-center text-xs tabular-nums'>
          {Math.round(view.scale * 100)}%
        </span>
        <Button
          size='icon'
          variant='ghost'
          className='size-7'
          onClick={() => zoomAt(1.2)}
          aria-label='放大'
        >
          <Plus />
        </Button>
        <Button
          size='icon'
          variant='ghost'
          className='size-7'
          onClick={fit}
          aria-label='适合宽度'
        >
          <Scan />
        </Button>
      </div>
    </div>
  )
}

function ItemShape({
  item,
  selected,
}: {
  item: Annotation
  selected: boolean
}) {
  if (item.type === 'text') {
    return (
      <>
        <Text
          x={item.x}
          y={item.y}
          text={item.text}
          fill={item.color}
          fontSize={item.font_size}
          fontFamily='"Kaiti SC","STKaiti","KaiTi",cursive'
          lineHeight={1.2}
        />
        {selected && <SelectionFrame item={item} />}
      </>
    )
  }
  return (
    <>
      <PathShape item={item} />
      {selected && <SelectionFrame item={item} />}
    </>
  )
}

function PathShape({ item }: { item: PathAnnotation }) {
  return (
    <Path
      data={item.d}
      fill={item.fill === 'none' ? undefined : item.fill}
      stroke={item.stroke === 'none' ? undefined : item.stroke}
      strokeWidth={item.stroke_width}
      opacity={item.opacity ?? 1}
      hitStrokeWidth={Math.max(item.stroke_width, 12)}
      lineCap='round'
      lineJoin='round'
    />
  )
}

// 选中框按笔迹真实包围盒绘制，导出时隐藏
function SelectionFrame({ item }: { item: Annotation }) {
  const [rect, setRect] = useState<{
    x: number
    y: number
    width: number
    height: number
  } | null>(null)
  const ref = useRef<Konva.Rect>(null)
  useEffect(() => {
    const group = ref.current?.getParent()
    const shape = group?.getChildren()[0]
    if (shape)
      setRect(shape.getClientRect({ relativeTo: group as Konva.Container }))
  }, [item])
  return (
    <Rect
      ref={ref}
      name='ui-overlay'
      x={(rect?.x ?? 0) - 6}
      y={(rect?.y ?? 0) - 6}
      width={(rect?.width ?? 0) + 12}
      height={(rect?.height ?? 0) + 12}
      stroke='#3b82f6'
      strokeWidth={2}
      dash={[8, 6]}
      strokeScaleEnabled={false}
      listening={false}
    />
  )
}

type AiMarkProps = {
  rect: Box
  verdict: Verdict
  pageWidth: number
  pageHeight: number
  obstacles: Box[]
  mark: MarkPlacement
  selected: boolean
  draggable: boolean
  onSelect: () => void
  onCycle: () => void
  onMove: (dx: number, dy: number) => void
}

// 判定标记：默认位置由答案区域 + 避让决定（不靠模型猜坐标），老师可拖动或隐藏，判定本身不变
function AiMark({
  rect,
  verdict,
  mark,
  selected,
  draggable,
  onSelect,
  onCycle,
  onMove,
  pageWidth,
  pageHeight,
  obstacles,
}: AiMarkProps) {
  const size = Math.min(Math.max(rect.height * 1.1, 40), 96)
  const seed = Math.round(rect.x * 31 + rect.y * 17)
  const paths = useMemo(() => {
    const others = othersOf(obstacles, rect)
    const W = pageWidth
    const H = pageHeight
    if (verdict === true) {
      // 答案框够宽时勾就打在答案上（老师习惯）；很窄的口算填空才挪到旁边空白
      const tight = rect.width < size * 1.6 || rect.height < size * 0.9
      const [vx, vy] = tight
        ? placeCheck(rect, size, W, H, others)
        : [rect.x + rect.width - size * 0.15, rect.y + rect.height / 2]
      return markPaths('check', vx, vy, size, seed)
    }
    if (verdict === 'partial') {
      const [vx, vy] = placeCheck(rect, size, W, H, others)
      const [cx, cy] = placeGlyph(rect, size * 0.45, W, H, others)
      return [
        ...markPaths('check', vx, vy, size, seed),
        ...markPaths('cross', cx, cy, size * 0.4, seed + 1),
      ]
    }
    if (verdict === false) {
      const [cx, cy] = placeGlyph(rect, size * 0.8, W, H, others)
      return markPaths('cross', cx, cy, size * 0.8, seed)
    }
    const [cx, cy] = placeGlyph(rect, size * 0.7, W, H, others)
    return markPaths('question', cx, cy, size * 0.7, seed)
  }, [verdict, rect, size, seed, obstacles, pageWidth, pageHeight])

  const fill =
    verdict === null ? AI_AMBER : verdict === 'partial' ? '#ea580c' : AI_RED

  return (
    <Group
      onClick={onSelect}
      onTap={onSelect}
      onDblClick={onCycle}
      onDblTap={onCycle}
    >
      {/* 答案区域：点选热区 + 选中高亮 */}
      <Rect
        name='ui-overlay'
        x={rect.x - 6}
        y={rect.y - 6}
        width={rect.width + 12}
        height={rect.height + 12}
        cornerRadius={6}
        fill={selected ? 'rgba(59,130,246,0.10)' : 'rgba(0,0,0,0.001)'}
        stroke={selected ? '#3b82f6' : undefined}
        strokeWidth={2}
        strokeScaleEnabled={false}
      />
      {mark.hidden ? (
        // 已隐藏：只在选中时显示虚影，方便恢复，导出时不出现
        selected &&
        paths.map((d, i) => (
          <Path
            key={i}
            name='ui-overlay'
            x={mark.dx}
            y={mark.dy}
            data={d}
            fill={fill}
            opacity={0.2}
          />
        ))
      ) : (
        <Group
          x={mark.dx}
          y={mark.dy}
          draggable={draggable}
          onDragStart={onSelect}
          onDragEnd={(e) => onMove(e.target.x(), e.target.y())}
          onMouseEnter={(e) => {
            const container = e.target.getStage()?.container()
            if (draggable && container) container.style.cursor = 'move'
          }}
          onMouseLeave={(e) => {
            const container = e.target.getStage()?.container()
            if (container) container.style.cursor = ''
          }}
        >
          {paths.map((d, i) => (
            <Path
              key={i}
              data={d}
              fill={fill}
              opacity={0.92}
              hitStrokeWidth={16}
            />
          ))}
        </Group>
      )}
    </Group>
  )
}
