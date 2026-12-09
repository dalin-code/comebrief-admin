export function escapePreviewText(value: string) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))
}

export function storyPreviewHtml(text: string, localImages: Record<string, string> = {}) {
  return text.split('\n').filter(line => line.trim()).map(line => {
    const image = line.trim().match(/^!\[([^\]]*)\]\(<((?:https?:\/\/|local-image:|data:image\/(?:webp|png|jpeg);base64,)[^<>\s]+)>\)$/i)
    const src = image?.[2]?.startsWith('local-image:') ? localImages[image[2]] : image?.[2]
    return image && src ? `<figure><img src="${escapePreviewText(src)}" alt="${escapePreviewText(image[1])}"></figure>`
      : `<p>${escapePreviewText(line)}</p>`
  }).join('')
}

export function insertIllustration(text: string, selectionEnd: number, url: string, description: string) {
  const nextBreak = text.indexOf('\n', selectionEnd)
  const end = nextBreak < 0 ? text.length : nextBreak
  const alt = description.replace(/[\[\]\r\n]/g, '').trim()
  const before = text.slice(0, end)
  const after = text.slice(end)
  return `${before}${before ? '\n\n' : ''}![${alt}](<${url}>)${after ? '\n' + after : '\n'}`
}

export const illustrationLimit = 200 * 1024

export async function prepareIllustration(file: File): Promise<File> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('请选择不超过 10 MB 的 PNG、JPG、WebP 或 AVIF 图片。')
  }

  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('图片无法读取，请换一张试试。') })
    const maxEdge = Math.max(image.naturalWidth, image.naturalHeight)
    if (file.type === 'image/webp' && file.size <= illustrationLimit && maxEdge <= 1600) return file

    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法压缩图片。')

    // Keep resolution when possible, then resize only when lower quality still exceeds the byte limit.
    for (const edge of [1600, 1280, 1024, 800, 640, 480, 320, 240]) {
      const scale = Math.min(1, edge / maxEdge)
      const width = Math.max(1, Math.round(image.naturalWidth * scale))
      const height = Math.max(1, Math.round(image.naturalHeight * scale))
      if (canvas.width === width && canvas.height === height) context.clearRect(0, 0, width, height)
      else { canvas.width = width; canvas.height = height }
      context.drawImage(image, 0, 0, width, height)
      for (const quality of [0.8, 0.68, 0.56, 0.44]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
        if (!blob || blob.type !== 'image/webp') throw new Error('此浏览器无法转换 WebP 图片。')
        if (blob.size <= illustrationLimit) return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: 'image/webp' })
      }
    }
    throw new Error('图片无法压缩到 200 KB，请换一张试试。')
  } finally {
    URL.revokeObjectURL(url)
  }
}
