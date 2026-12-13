import * as Y from "yjs";

export interface NvimTextEdit {
  startRow: number;
  startCol: number; // UTF-8 byte offset within startRow
  endRow: number;
  endCol: number; // UTF-8 byte offset within endRow
  text: string;
}

/**
 * Converts a UTF-16 character index in `text` into Neovim's 0-indexed (row, utf8ByteCol).
 */
export function utf16OffsetToNvimPos(text: string, offset: number): { row: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let row = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      row++;
      lineStart = i + 1;
    }
  }
  const col = Buffer.byteLength(text.slice(lineStart, clamped), "utf8");
  return { row, col };
}

/**
 * Converts a 0-indexed Neovim (row, utf8ByteCol) into a UTF-16 character index in `text`.
 */
export function nvimPosToUtf16Offset(text: string, row: number, byteCol: number): number {
  const starts = lineStartOffsets(text);
  const clampedRow = Math.max(0, Math.min(row, starts.length - 1));
  const lineStart = starts[clampedRow];
  const lineEnd = clampedRow + 1 < starts.length ? starts[clampedRow + 1] - 1 : text.length;
  if (byteCol <= 0) return lineStart;

  let bytes = 0;
  let i = lineStart;
  while (i < lineEnd) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const bLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + bLen > byteCol) break;
    bytes += bLen;
    i += step;
  }
  return i;
}

/**
 * Computes the UTF-16 start offset of 0-indexed line `lineIdx` (or text.length if lineIdx == lineCount).
 */
function lineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * Applies a Neovim `on_lines(firstLine, oldEndLine, newLines)` event cleanly onto a Y.Text
 * using minimal prefix/suffix character-level diffing so concurrent same-line edits merge well.
 */
export function applyNvimLineRangeToYText(
  ytext: Y.Text,
  firstLine: number,
  oldEndLine: number,
  newLines: string[],
  origin: unknown
): void {
  const current = ytext.toString();
  const starts = lineStartOffsets(current);
  const oldLineCount = starts.length;

  const clampedFirst = Math.max(0, Math.min(firstLine, oldLineCount));
  const clampedOldEnd = Math.max(clampedFirst, Math.min(oldEndLine, oldLineCount));

  // Determine the exact UTF-16 [sliceStart, sliceEnd) in `current` being replaced,
  // plus the exact replacement string `replacement`.
  let sliceStart: number;
  let sliceEnd: number;
  let replacement: string;

  if (newLines.length === 0) {
    // Pure line deletion
    if (clampedFirst === clampedOldEnd) {
      return;
    }
    if (clampedOldEnd < oldLineCount) {
      // Delete lines [first..oldEnd) including the trailing '\n' after oldEnd-1
      sliceStart = starts[clampedFirst];
      sliceEnd = starts[clampedOldEnd];
      replacement = "";
    } else if (clampedFirst > 0) {
      // Deleting through the very last line: also remove the '\n' preceding clampedFirst
      sliceStart = starts[clampedFirst] - 1;
      sliceEnd = current.length;
      replacement = "";
    } else {
      // Deleting all lines -> buffer becomes empty string
      sliceStart = 0;
      sliceEnd = current.length;
      replacement = "";
    }
  } else if (clampedFirst === clampedOldEnd) {
    // Pure line insertion
    if (clampedFirst < oldLineCount) {
      sliceStart = starts[clampedFirst];
      sliceEnd = starts[clampedFirst];
      replacement = newLines.join("\n") + "\n";
    } else {
      // Appending after the last line
      sliceStart = current.length;
      sliceEnd = current.length;
      replacement = (current.length > 0 || oldLineCount > 0 ? "\n" : "") + newLines.join("\n");
    }
  } else {
    // Replacing lines [clampedFirst, clampedOldEnd) with newLines
    sliceStart = starts[clampedFirst];
    sliceEnd = clampedOldEnd < oldLineCount ? starts[clampedOldEnd] - 1 : current.length;
    replacement = newLines.join("\n");
  }

  const oldSlice = current.slice(sliceStart, sliceEnd);
  if (oldSlice === replacement) {
    return;
  }

  // Trim common prefix & suffix for minimal CRDT character diff
  let prefixLen = 0;
  const minLen = Math.min(oldSlice.length, replacement.length);
  while (prefixLen < minLen && oldSlice.charCodeAt(prefixLen) === replacement.charCodeAt(prefixLen)) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldSlice.charCodeAt(oldSlice.length - 1 - suffixLen) ===
      replacement.charCodeAt(replacement.length - 1 - suffixLen)
  ) {
    suffixLen++;
  }

  const editOffset = sliceStart + prefixLen;
  const deleteLen = oldSlice.length - prefixLen - suffixLen;
  const insertText = replacement.slice(prefixLen, replacement.length - suffixLen);

  ytext.doc!.transact(() => {
    if (deleteLen > 0) {
      ytext.delete(editOffset, deleteLen);
    }
    if (insertText.length > 0) {
      ytext.insert(editOffset, insertText);
    }
  }, origin);
}

/**
 * Converts a Yjs YTextEvent delta into sequential Neovim `nvim_buf_set_text` edits
 * with exact UTF-8 byte columns.
 */
export function yDeltaToNvimEdits(
  beforeText: string,
  delta: Array<{ retain?: number; delete?: number; insert?: string | object }>
): NvimTextEdit[] {
  const edits: NvimTextEdit[] = [];
  let runningText = beforeText;
  let cursor = 0;

  for (const op of delta) {
    if (typeof op.retain === "number") {
      cursor += op.retain;
    } else if (typeof op.delete === "number" && op.delete > 0) {
      const start = utf16OffsetToNvimPos(runningText, cursor);
      const end = utf16OffsetToNvimPos(runningText, cursor + op.delete);
      edits.push({
        startRow: start.row,
        startCol: start.col,
        endRow: end.row,
        endCol: end.col,
        text: "",
      });
      runningText = runningText.slice(0, cursor) + runningText.slice(cursor + op.delete);
    } else if (typeof op.insert === "string" && op.insert.length > 0) {
      const start = utf16OffsetToNvimPos(runningText, cursor);
      edits.push({
        startRow: start.row,
        startCol: start.col,
        endRow: start.row,
        endCol: start.col,
        text: op.insert,
      });
      runningText = runningText.slice(0, cursor) + op.insert + runningText.slice(cursor);
      cursor += op.insert.length;
    }
  }

  return edits;
}
