/** Reads a text file line by line from its end, without loading it whole: session logs grow to many megabytes. */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

const CHUNK = 256 * 1024

/** `stopAt`: do not look before this byte. Throws when the file cannot be opened. */
export function* linesFromEnd(file: string, stopAt = 0): Generator<string> {
  const fd = openSync(file, 'r')
  try {
    let at = fstatSync(fd).size
    // Start of a line whose beginning is still in an earlier chunk. Bytes, so that no character is cut in half.
    let rest: Buffer[] = []
    while (at > stopAt) {
      const size = Math.min(CHUNK, at - stopAt)
      at -= size
      const chunk = Buffer.alloc(size)
      readSync(fd, chunk, 0, size, at)
      let end = size
      for (let i = chunk.lastIndexOf(10); i >= 0; i = i > 0 ? chunk.lastIndexOf(10, i - 1) : -1) {
        yield Buffer.concat([chunk.subarray(i + 1, end), ...rest]).toString('utf8')
        rest = []
        end = i
      }
      rest.unshift(chunk.subarray(0, end))
    }
    if (rest.length) yield Buffer.concat(rest).toString('utf8')
  } finally {
    closeSync(fd)
  }
}
