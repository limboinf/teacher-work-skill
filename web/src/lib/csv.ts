const quote = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value

// 带 BOM，Excel 直接双击打开中文不乱码
export function downloadCsv(
  filename: string,
  head: string[],
  rows: string[][]
) {
  const text = [head, ...rows].map((r) => r.map(quote).join(',')).join('\n')
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
