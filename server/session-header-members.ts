// Adapted from stablyai/orca@d0ea8932dcc60124d16507afa9c7b3b31a541d27, src/main/ai-vault/parsing/session-json-object.ts.
// Copyright (c) 2026 Lovecast Inc., MIT. See public/licenses/orca.txt.
import { onlyJsonWhitespaceFrom, skipJsonWhitespace, validateJsonStringEnd, validateJsonValueEnd } from "./session-json-validator.ts";

const QUOTE = 0x22
const COLON = 0x3a
const COMMA = 0x2c
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d

/** Validate the whole line without materializing unselected message bodies. */
export function readJsonObjectMembers(
  line: string,
  wanted: ReadonlySet<string>
): Map<string, string> | null {
  const members = new Map<string, string>()
  let index = skipJsonWhitespace(line, 0)
  if (line.charCodeAt(index) !== OPEN_BRACE) {
    return null
  }
  index = skipJsonWhitespace(line, index + 1)
  if (line.charCodeAt(index) === CLOSE_BRACE) {
    return onlyJsonWhitespaceFrom(line, index + 1) ? members : null
  }
  for (;;) {
    if (line.charCodeAt(index) !== QUOTE) {
      return null
    }
    const keyEnd = validateJsonStringEnd(line, index)
    if (keyEnd === -1) {
      return null
    }
    const key = jsonKey(line, index, keyEnd)
    index = skipJsonWhitespace(line, keyEnd)
    if (key === null || line.charCodeAt(index) !== COLON) {
      return null
    }
    const valueStart = skipJsonWhitespace(line, index + 1)
    const valueEnd = validateJsonValueEnd(line, valueStart)
    if (valueEnd === -1) {
      return null
    }
    if (wanted.has(key)) {
      // Later duplicates win, as with JSON.parse.
      members.set(key, line.slice(valueStart, valueEnd))
    }
    index = skipJsonWhitespace(line, valueEnd)
    const separator = line.charCodeAt(index)
    if (separator === CLOSE_BRACE) {
      return onlyJsonWhitespaceFrom(line, index + 1) ? members : null
    }
    if (separator !== COMMA) {
      return null
    }
    index = skipJsonWhitespace(line, index + 1)
  }
}

function jsonKey(line: string, start: number, end: number): string | null {
  const raw = line.slice(start, end)
  if (!raw.includes('\\')) {
    return raw.slice(1, -1)
  }
  try {
    const key: unknown = JSON.parse(raw)
    return typeof key === 'string' ? key : null
  } catch {
    return null
  }
}
