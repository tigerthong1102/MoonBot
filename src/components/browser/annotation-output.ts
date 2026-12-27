// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/shared/browser/annotations/browser-annotation-output.ts
// src/shared/text/whitespace-code.ts
// src/shared/native-chat/input/composer/native-chat-clipboard-event.ts
// src/renderer/src/components/browser-pane/annotate/delivery/use-browser-annotation-images.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0xa0 &&
      (code === 0xa0 ||
        code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x2028 ||
        code === 0x2029 ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x3000 ||
        code === 0xfeff))
  )
}

export const BROWSER_ANNOTATION_INLINE_TEXT_MAX_LENGTH = 2048

export function inlineText(
  content: string,
  maxLength = BROWSER_ANNOTATION_INLINE_TEXT_MAX_LENGTH
): string {
  // Bound scanning as well as retained text: page-controlled DOM snippets may be paste-sized.
  let normalized = ''
  let pendingSpace = false
  for (let index = 0; index < content.length && normalized.length < maxLength;) {
    const code = content.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      if (code === 13 && content.charCodeAt(index + 1) === 10) {
        index += 1
      }
      pendingSpace = normalized.length > 0
      index += 1
      continue
    }

    const codePoint = content.codePointAt(index)
    if (codePoint === undefined) {
      break
    }
    const char = String.fromCodePoint(codePoint)
    const extraSpaceLength = pendingSpace ? 1 : 0
    if (normalized.length + extraSpaceLength + char.length > maxLength) {
      break
    }
    if (pendingSpace) {
      normalized += ' '
      pendingSpace = false
    }
    normalized += char
    index += char.length
  }
  return normalized
}

export type ClipboardFileLike = { readonly name: string }

export type ClipboardDataLike<F extends ClipboardFileLike> = {
  readonly items: ArrayLike<{ readonly type: string; getAsFile: () => F | null }>
  readonly files: ArrayLike<F>
  getData: (format: string) => string
}

export type ClipboardEventDataLike<F extends ClipboardFileLike> = {
  readonly clipboardData: ClipboardDataLike<F> | null
}

export function clipboardEventImageFile<F extends ClipboardFileLike>(
  event: ClipboardEventDataLike<F>
): F | null {
  const data = event.clipboardData
  if (!data) {
    return null
  }
  const item = Array.from(data.items).find((candidate) => candidate.type.startsWith('image/'))
  return item?.getAsFile() ?? null
}

export function pastedImage(event: ClipboardEventDataLike<File>) {
  return event.clipboardData?.getData('text/plain') ? null : clipboardEventImageFile(event)
}
