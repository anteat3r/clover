import { memo, useEffect, useRef } from "react";
import * as Y from "yjs";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { PeerInfo } from "../api";
import { EDITOR_THEMES, getThemeById, type EditorThemeOption } from "../themes";

const utf8Encoder = new TextEncoder();

function utf8ByteColToCharCol(lineText: string, byteCol: number): number {
  if (byteCol <= 0) return 0;
  let bytes = 0;
  let i = 0;
  while (i < lineText.length) {
    const cp = lineText.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const bLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + bLen > byteCol) break;
    bytes += bLen;
    i += step;
  }
  return i;
}

function charColToUtf8ByteCol(lineText: string, charCol: number): number {
  return utf8Encoder.encode(lineText.slice(0, charCol)).length;
}

// Lightweight Typst StreamLanguage for crisp syntax highlighting in Simple mode
const typstLanguage = StreamLanguage.define<{ inBlockComment: number; inMath: boolean }>({
  startState: () => ({ inBlockComment: 0, inMath: false }),
  token(stream, state) {
    if (state.inBlockComment > 0) {
      if (stream.match("/*")) {
        state.inBlockComment++;
        return "comment";
      }
      if (stream.match("*/")) {
        state.inBlockComment--;
        return "comment";
      }
      stream.next();
      return "comment";
    }

    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.inBlockComment = 1;
      return "comment";
    }

    if (stream.sol() && stream.match(/^\s*=+\s.*$/)) {
      return "heading";
    }

    if (stream.match("$")) {
      state.inMath = !state.inMath;
      return "special";
    }
    if (state.inMath) {
      if (stream.match(/\\./)) return "escape";
      stream.next();
      return "special";
    }

    if (stream.match(/```[^`]*```/)) return "monospace";
    if (stream.match(/`[^`]*`/)) return "monospace";

    if (stream.match('"')) {
      while (!stream.eol()) {
        if (stream.match('\\"')) continue;
        if (stream.next() === '"') break;
      }
      return "string";
    }

    if (
      stream.match(
        /#(?:let|set|show|import|include|if|else|for|in|while|return|break|continue|as|and|or|not|none|auto|true|false)\b/
      )
    ) {
      return "keyword";
    }
    if (stream.match(/#[a-zA-Z_][a-zA-Z0-9_-]*/)) {
      return "variableName";
    }
    if (stream.match(/<[a-zA-Z0-9_:-]+>/)) {
      return "labelName";
    }
    if (stream.match(/@[a-zA-Z0-9_:-]+/)) {
      return "atom";
    }
    if (stream.match(/\*[^*\n]+\*/)) {
      return "strong";
    }
    if (stream.match(/_[^_\n]+_/)) {
      return "emphasis";
    }
    if (stream.sol() && stream.match(/^\s*[-+/]\s/)) {
      return "punctuation";
    }

    stream.next();
    return null;
  },
});

// Remote collaborator cursor widget (works for both Neovim and Simple-editor peers)
class RemoteCursorWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly color: string
  ) {
    super();
  }

  eq(other: RemoteCursorWidget) {
    return this.name === other.name && this.color === other.color;
  }

  toDOM() {
    const wrap = document.createElement("span");
    wrap.className = "cm-remote-cursor";
    wrap.style.borderLeftColor = this.color;

    const badge = document.createElement("span");
    badge.className = "cm-remote-cursor-label";
    badge.style.backgroundColor = this.color;
    badge.textContent = this.name;
    wrap.appendChild(badge);
    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

const setRemoteCursorsEffect = StateEffect.define<{ peers: PeerInfo[]; selfId: string }>();

const remoteCursorsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setRemoteCursorsEffect)) {
        const items: Array<{ pos: number; widget: Decoration }> = [];
        const doc = tr.state.doc;
        for (const p of eff.value.peers) {
          if (p.clientId === eff.value.selfId) continue;
          const lineNum = Math.max(1, Math.min(p.line + 1, doc.lines));
          const line = doc.line(lineNum);
          const charCol = utf8ByteColToCharCol(line.text, p.col);
          const pos = Math.min(line.from + charCol, line.to);
          items.push({
            pos,
            widget: Decoration.widget({
              widget: new RemoteCursorWidget(p.name, p.color || "#5eead4"),
              side: 1,
            }),
          });
        }
        items.sort((a, b) => a.pos - b.pos);
        return Decoration.set(items.map((x) => x.widget.range(x.pos)));
      }
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function buildThemeExtensions(theme: EditorThemeOption, fontSize: number) {
  const x = theme.xterm;
  const isLight = theme.id === "catppuccin-latte";
  const fg = x.foreground || "#cdd6f4";
  const bg = theme.bg;
  const gutterBg = theme.footerBg;
  const muted = theme.footerText;
  const accent = x.blue || "#89b4fa";
  const mauve = x.magenta || "#cba6f7";
  const green = x.green || "#a6e3a1";
  const peach = x.yellow || "#fab387";
  const cyan = x.cyan || "#94e2d5";
  const sel = x.selectionBackground || (isLight ? "rgba(30,102,245,0.2)" : "rgba(137,180,250,0.25)");

  const cmTheme = EditorView.theme(
    {
      "&": {
        backgroundColor: bg,
        color: fg,
        fontSize: `${fontSize}px`,
        height: "100%",
      },
      ".cm-scroller": {
        fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace',
        lineHeight: "1.55",
        overflow: "auto",
      },
      ".cm-content": {
        caretColor: x.cursor || accent,
        padding: "10px 8px 40vh 4px",
      },
      ".cm-gutters": {
        backgroundColor: gutterBg,
        color: muted,
        borderRight: `1px solid ${isLight ? "#ccd0da" : "rgba(255,255,255,0.06)"}`,
        userSelect: "none",
      },
      ".cm-activeLine": {
        backgroundColor: isLight ? "rgba(76,79,105,0.06)" : "rgba(255,255,255,0.04)",
      },
      ".cm-activeLineGutter": {
        backgroundColor: isLight ? "rgba(76,79,105,0.08)" : "rgba(255,255,255,0.06)",
        color: accent,
      },
      "&.cm-focused .cm-selectionBackground, ::selection": {
        backgroundColor: sel,
      },
      ".cm-cursor": {
        borderLeftColor: x.cursor || accent,
        borderLeftWidth: "2px",
      },
    },
    { dark: !isLight }
  );

  const highlight = HighlightStyle.define([
    { tag: tags.heading, color: mauve, fontWeight: "700" },
    { tag: tags.keyword, color: mauve, fontWeight: "600" },
    { tag: tags.variableName, color: accent },
    { tag: tags.string, color: green },
    { tag: tags.comment, color: muted, fontStyle: "italic" },
    { tag: tags.special(tags.string), color: peach },
    { tag: tags.monospace, color: cyan },
    { tag: tags.labelName, color: peach },
    { tag: tags.atom, color: cyan },
    { tag: tags.strong, fontWeight: "700" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.punctuation, color: cyan, fontWeight: "600" },
  ]);

  return [cmTheme, syntaxHighlighting(highlight)];
}

interface SimpleEditorPaneProps {
  ydoc: Y.Doc;
  yjsReady: boolean;
  activeFile: string;
  clientId: string;
  peersOnFile: PeerInfo[];
  themeId: string;
  fontSize: number;
  rttMs: number | null;
  onThemeChange: (id: string) => void;
  onFontSizeChange: (size: number) => void;
  onCursorChange: (path: string, line: number, col: number) => void;
  onSave: () => void;
}

export const SimpleEditorPane = memo(function SimpleEditorPane({
  ydoc,
  yjsReady,
  activeFile,
  clientId,
  peersOnFile,
  themeId,
  fontSize,
  rttMs,
  onThemeChange,
  onFontSizeChange,
  onCursorChange,
  onSave,
}: SimpleEditorPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompRef = useRef(new Compartment());

  const onCursorRef = useRef(onCursorChange);
  onCursorRef.current = onCursorChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  const theme = getThemeById(themeId);

  // Create / recreate CodeMirror view when activeFile or yjsReady changes
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !yjsReady) return;

    const yfiles = ydoc.getMap<Y.Text>("files");
    let ytext = yfiles.get(activeFile);
    if (!ytext) {
      ytext = new Y.Text();
      ydoc.transact(() => {
        yfiles.set(activeFile, ytext!);
      });
    }

    const undoManager = new Y.UndoManager(ytext);
    let cursorTimer: number | null = null;
    let lastSent = "";

    const emitCursor = (view: EditorView) => {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      const row = line.number - 1;
      const byteCol = charColToUtf8ByteCol(line.text, head - line.from);
      const key = `${row}:${byteCol}`;
      if (key === lastSent) return;
      lastSent = key;
      if (cursorTimer !== null) window.clearTimeout(cursorTimer);
      cursorTimer = window.setTimeout(() => {
        cursorTimer = null;
        onCursorRef.current(activeFileRef.current, row, byteCol);
      }, 60);
    };

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        bracketMatching(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        typstLanguage,
        yCollab(ytext, null, { undoManager }),
        remoteCursorsField,
        saveKeymap,
        keymap.of([...yUndoManagerKeymap, ...searchKeymap, indentWithTab, ...defaultKeymap]),
        themeCompRef.current.of(buildThemeExtensions(getThemeById(themeId), fontSize)),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            emitCursor(update.view);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    emitCursor(view);

    return () => {
      if (cursorTimer !== null) window.clearTimeout(cursorTimer);
      undoManager.destroy();
      view.destroy();
      viewRef.current = null;
    };
  }, [ydoc, yjsReady, activeFile]);

  // Live theme & font size updates without recreating the editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(buildThemeExtensions(getThemeById(themeId), fontSize)),
    });
  }, [themeId, fontSize]);

  // Push remote cursors (from Neovim & other Simple editors) into CodeMirror decorations
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setRemoteCursorsEffect.of({ peers: peersOnFile, selfId: clientId }),
    });
  }, [peersOnFile, clientId, activeFile, yjsReady]);

  return (
    <>
      <div className="simple-editor-host" ref={hostRef} style={{ background: theme.bg }}>
        {!yjsReady && (
          <div className="center-message" style={{ height: "100%" }}>
            Syncing document…
          </div>
        )}
      </div>

      <div
        className="terminal-footer"
        style={{ background: theme.footerBg, color: theme.footerText }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <code>{activeFile}</code> · Simple Editor · <code>Ctrl+S</code> save
        </span>

        <div className="terminal-controls">
          <select
            className="theme-select"
            value={themeId}
            title="Editor color theme"
            onChange={(e) => onThemeChange(e.target.value)}
          >
            {EDITOR_THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>

          <div className="font-size-controls" title="Editor font size">
            <button
              type="button"
              className="mini-btn"
              onClick={() => onFontSizeChange(Math.max(10, fontSize - 1))}
            >
              A−
            </button>
            <span className="font-size-label">{fontSize}px</span>
            <button
              type="button"
              className="mini-btn"
              onClick={() => onFontSizeChange(Math.min(26, fontSize + 1))}
            >
              A+
            </button>
          </div>

          <span
            style={{
              opacity: 0.9,
              fontFamily: "var(--font-mono)",
              color: rttMs !== null && rttMs > 150 ? "var(--warn)" : undefined,
            }}
            title="WebSocket round-trip latency"
          >
            {rttMs !== null ? `${rttMs}ms` : "Live"}
          </span>
        </div>
      </div>
    </>
  );
});
