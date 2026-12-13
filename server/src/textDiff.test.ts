import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import {
  applyNvimLineRangeToYText,
  nvimPosToUtf16Offset,
  yDeltaToNvimEdits,
  utf16OffsetToNvimPos,
} from "./textDiff.js";

function applyNvimEditsToString(initial: string, edits: ReturnType<typeof yDeltaToNvimEdits>): string {
  let lines = initial.split("\n");
  for (const e of edits) {
    const startLineBuf = Buffer.from(lines[e.startRow], "utf8");
    const endLineBuf = Buffer.from(lines[e.endRow], "utf8");
    const prefix = startLineBuf.subarray(0, e.startCol).toString("utf8");
    const suffix = endLineBuf.subarray(e.endCol).toString("utf8");
    const inserted = e.text.split("\n");
    inserted[0] = prefix + inserted[0];
    inserted[inserted.length - 1] = inserted[inserted.length - 1] + suffix;
    lines.splice(e.startRow, e.endRow - e.startRow + 1, ...inserted);
  }
  return lines.join("\n");
}

describe("textDiff CRDT <-> Neovim bridge", () => {
  it("handles Unicode / Typst math UTF-8 byte offsets accurately", () => {
    const s = "= Příliš žluťoučký\n$α + β → ∑_i x_i$";
    const idx = s.indexOf("→");
    const pos = utf16OffsetToNvimPos(s, idx);
    assert.equal(pos.row, 1);
    // "$α + β " -> $(1) + α(2) + " + "(3) + β(2) + " "(1) = 9 bytes
    assert.equal(pos.col, 9);
  });

  it("applies line edits, insertions, and deletions accurately", () => {
    const doc = new Y.Doc();
    const yt = doc.getText("f");
    yt.insert(0, "line0\nline1\nline2");

    // Edit middle line
    applyNvimLineRangeToYText(yt, 1, 2, ["line1_edited"], "c1");
    assert.equal(yt.toString(), "line0\nline1_edited\nline2");

    // Insert a line at index 2
    applyNvimLineRangeToYText(yt, 2, 2, ["inserted"], "c1");
    assert.equal(yt.toString(), "line0\nline1_edited\ninserted\nline2");

    // Delete middle line
    applyNvimLineRangeToYText(yt, 1, 2, [], "c1");
    assert.equal(yt.toString(), "line0\ninserted\nline2");

    // Delete last line
    applyNvimLineRangeToYText(yt, 2, 3, [], "c1");
    assert.equal(yt.toString(), "line0\ninserted");

    // Append a line at end
    applyNvimLineRangeToYText(yt, 2, 2, ["appended"], "c1");
    assert.equal(yt.toString(), "line0\ninserted\nappended");
  });

  it("merges concurrent edits on the same line via Yjs and converts deltas back to exact Neovim edits", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const textA = docA.getText("main");
    const textB = docB.getText("main");

    textA.insert(0, "= Hello α world\nBody");
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    let mirrorB = textB.toString();
    textB.observe((ev) => {
      const edits = yDeltaToNvimEdits(mirrorB, ev.delta);
      mirrorB = applyNvimEditsToString(mirrorB, edits);
    });

    // User A edits end of line 0, User B edits beginning of line 1 concurrently
    const updateFromA: Uint8Array[] = [];
    docA.on("update", (u) => updateFromA.push(u));

    applyNvimLineRangeToYText(textA, 0, 1, ["= Hello α Typst world!"], "A");
    applyNvimLineRangeToYText(textB, 1, 2, ["Body ∑ edited"], "B");

    for (const u of updateFromA) {
      Y.applyUpdate(docB, u);
    }

    assert.equal(mirrorB, "= Hello α Typst world!\nBody ∑ edited");
    assert.equal(mirrorB, textB.toString());
  });

  it("round-trips Neovim UTF-8 positions and preserves Yjs comment anchors across edits", () => {
    const doc = new Y.Doc();
    const yt = doc.getText("main");
    yt.insert(0, "= Příliš žluťoučký\nDruhý řádek s kódem");

    const text = yt.toString();
    const targetStart = text.indexOf("řádek");
    const targetEnd = targetStart + "řádek".length;
    const sPos = utf16OffsetToNvimPos(text, targetStart);
    const ePos = utf16OffsetToNvimPos(text, targetEnd);

    assert.equal(nvimPosToUtf16Offset(text, sPos.row, sPos.col), targetStart);
    assert.equal(nvimPosToUtf16Offset(text, ePos.row, ePos.col), targetEnd);

    // Anchor with Yjs RelativePosition, then insert 2 lines above
    const sRel = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(yt, targetStart));
    const eRel = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(yt, targetEnd));
    applyNvimLineRangeToYText(yt, 0, 0, ["// header 1", "// header 2"], "user");

    const sAbs = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(sRel), doc)!;
    const eAbs = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(eRel), doc)!;
    const updated = yt.toString();
    assert.equal(updated.slice(sAbs.index, eAbs.index), "řádek");
    assert.equal(utf16OffsetToNvimPos(updated, sAbs.index).row, 3);
  });
});
