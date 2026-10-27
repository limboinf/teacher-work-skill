// 用隐藏 iframe 打印一段 HTML：只打印这段内容，不受应用布局影响
export function printHtml(title: string, body: string, style = '') {
  const iframe = document.createElement('iframe')
  iframe.style.cssText =
    'position:fixed;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument!
  doc.head.innerHTML = `<style>
    @page { margin: 10mm; }
    html, body { margin: 0; }
    ${style}
  </style>`
  doc.title = title
  doc.body.innerHTML = body

  const win = iframe.contentWindow!
  win.addEventListener('afterprint', () => iframe.remove())
  // 等图片加载完再打印，否则打出来是空白；隐藏 iframe 里 img.decode() 会一直挂起，只能用 load 事件
  const loaded = (img: HTMLImageElement) =>
    img.complete
      ? Promise.resolve()
      : new Promise((resolve) => {
          img.onload = img.onerror = resolve
        })
  Promise.all([...doc.images].map(loaded)).then(() => {
    win.focus()
    win.print()
  })
}

export function printImage(src: string, title: string) {
  printHtml(
    title,
    `<img src="${src}">`,
    `html, body { height: 100%; }
    body { display: flex; align-items: center; justify-content: center; }
    img { max-width: 100%; max-height: 100%; object-fit: contain; }`
  )
}

const escapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
}

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => escapes[c])

// 打印一张带标题的表格，名单、考勤这类纸质存档用
export function printTable(title: string, head: string[], rows: string[][]) {
  const cells = (list: string[], tag: string) =>
    list.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join('')
  printHtml(
    title,
    `<h1>${escapeHtml(title)}</h1>
    <table>
      <thead><tr>${cells(head, 'th')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody>
    </table>`,
    `body { font: 12px/1.5 system-ui, sans-serif; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #999; padding: 4px 8px; text-align: left; }
    th { background: #f2f2f2; }
    tr { break-inside: avoid; }`
  )
}
