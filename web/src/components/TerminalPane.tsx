import { memo, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { wsOrigin } from "../api";
import { EDITOR_THEMES, getThemeById } from "../themes";

interface TerminalPaneProps {
  editToken: string;
  clientId: string;
  userName: string;
  userColor: string;
  themeId: string;
  fontSize: number;
  onThemeChange: (id: string) => void;
  onFontSizeChange: (size: number) => void;
  onSyncClipboardToNvim: (text: string) => void;
}

export async function writeBrowserClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Blocked by browser policy
    }
  }
}

export const TerminalPane = memo(function TerminalPane({
  editToken,
  clientId,
  userName,
  userColor,
  themeId,
  fontSize,
  onThemeChange,
  onFontSizeChange,
  onSyncClipboardToNvim,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const syncClipRef = useRef(onSyncClipboardToNvim);
  syncClipRef.current = onSyncClipboardToNvim;

  const initialThemeRef = useRef(themeId);
  const initialFontSizeRef = useRef(fontSize);

  const [connState, setConnState] = useState<"connecting" | "connected" | "disconnected">("connecting");

  const theme = getThemeById(themeId);

  // Live-update xterm font size & theme without reconnecting Neovim PTY!
  useEffect(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    const ws = wsRef.current;
    if (!term) return;

    term.options.fontSize = fontSize;
    term.options.theme = getThemeById(themeId).xterm;

    if (fit) {
      try {
        fit.fit();
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore
      }
    }
  }, [themeId, fontSize]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const initTheme = getThemeById(initialThemeRef.current);
    const term = new Terminal({
      cursorBlink: true,
      fontSize: initialFontSizeRef.current,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace',
      theme: initTheme.xterm,
      allowProposedApi: true,
      scrollback: 0,
    });
    termRef.current = term;

    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(host);

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // Fallback to default canvas/DOM renderer
    }

    fit.fit();
    term.focus();

    let closed = false;
    let reconnectTimer: number | null = null;

    const sendInput = (data: string) => {
      const sock = wsRef.current;
      if (sock && sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: "input", data }));
      }
    };

    let lastEscapeAt = 0;

    // Capture Escape at the window capture phase (earliest possible point) so
    // browsers / extensions cannot blur xterm's textarea instead of sending ESC to Neovim.
    const onWindowKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;

      const active = document.activeElement;
      const inTerminal = !!(active && host.contains(active));
      const inOtherFormControl =
        !inTerminal &&
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable);

      if (inOtherFormControl) {
        return;
      }

      // If focus is in the terminal (or was just blurred to body by a browser/extension Escape handler),
      // capture it, send ESC to Neovim, and keep focus locked inside Neovim.
      lastEscapeAt = performance.now();
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      sendInput("\x1b");
      term.focus();
      queueMicrotask(() => term.focus());
      requestAnimationFrame(() => term.focus());
    };

    const onWindowKeyUp = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      if (performance.now() - lastEscapeAt < 500) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        term.focus();
      }
    };

    // If a browser/extension blurs xterm's internal textarea immediately upon Escape, restore focus.
    const xtermTextarea = term.textarea;
    const onTextareaBlur = () => {
      if (performance.now() - lastEscapeAt < 250) {
        requestAnimationFrame(() => term.focus());
      }
    };

    window.addEventListener("keydown", onWindowKeyDown, { capture: true });
    window.addEventListener("keyup", onWindowKeyUp, { capture: true });
    xtermTextarea?.addEventListener("blur", onTextareaBlur);

    term.attachCustomKeyEventHandler((ev) => {
      // Escape is already captured & forwarded at the window capture phase above
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        return false;
      }

      const mod = ev.ctrlKey || ev.metaKey;

      // Copy terminal selection with Ctrl+Shift+C (or Cmd+C when text is selected)
      if (
        ev.type === "keydown" &&
        ((ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "c") ||
          (ev.metaKey && !ev.ctrlKey && ev.key.toLowerCase() === "c" && term.hasSelection()))
      ) {
        const sel = term.getSelection();
        if (sel) {
          ev.preventDefault();
          void writeBrowserClipboard(sel);
          syncClipRef.current(sel);
          return false;
        }
      }

      // Let native browser paste handle Ctrl+Shift+V / Cmd+V
      if (
        ev.type === "keydown" &&
        ((ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "v") ||
          (ev.metaKey && !ev.ctrlKey && ev.key.toLowerCase() === "v"))
      ) {
        return false;
      }

      // Prevent browser save dialog on Ctrl+S
      if (mod && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
      }

      return true;
    });

    // Whenever user pastes via browser (Ctrl+Shift+V / Cmd+V / right-click), also sync into Neovim's + register
    const onPaste = (ev: ClipboardEvent) => {
      const text = ev.clipboardData?.getData("text/plain");
      if (typeof text === "string") {
        syncClipRef.current(text);
      }
    };
    host.addEventListener("paste", onPaste, true);

    const sendResize = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      const sock = wsRef.current;
      if (sock && sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
    };

    const connect = () => {
      if (closed) return;
      setConnState("connecting");
      const params = new URLSearchParams({
        token: editToken,
        clientId,
        name: userName,
        color: userColor,
        theme: initialThemeRef.current,
        cols: String(term.cols || 100),
        rows: String(term.rows || 35),
      });
      const socket = new WebSocket(`${wsOrigin()}/ws/pty?${params.toString()}`);
      wsRef.current = socket;

      socket.onopen = () => {
        setConnState("connected");
        sendResize();
        term.focus();
      };

      socket.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          term.write(ev.data);
        } else if (ev.data instanceof Blob) {
          ev.data.arrayBuffer().then((buf) => term.write(new Uint8Array(buf)));
        }
      };

      socket.onclose = () => {
        if (closed) return;
        setConnState("disconnected");
        reconnectTimer = window.setTimeout(connect, 1200);
      };
    };

    const dataDisposable = term.onData((data) => {
      sendInput(data);
    });

    const resizeObs = new ResizeObserver(() => {
      sendResize();
    });
    resizeObs.observe(host);

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      window.removeEventListener("keydown", onWindowKeyDown, { capture: true });
      window.removeEventListener("keyup", onWindowKeyUp, { capture: true });
      xtermTextarea?.removeEventListener("blur", onTextareaBlur);
      host.removeEventListener("paste", onPaste, true);
      resizeObs.disconnect();
      dataDisposable.dispose();
      if (wsRef.current) wsRef.current.close();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
      term.dispose();
    };
  }, [editToken, clientId, userName, userColor]);

  return (
    <>
      <div
        className="terminal-host"
        ref={hostRef}
        style={{ background: theme.bg }}
        onClick={() => termRef.current?.focus()}
      />
      <div
        className="terminal-footer"
        style={{ background: theme.footerBg, color: theme.footerText }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <code>Esc</code> normal · <code>&lt;Space&gt;w</code> window · <code>K</code> hover ·{" "}
          <code>&lt;Space&gt;f</code> format
        </span>

        <div className="terminal-controls">
          <select
            className="theme-select"
            value={themeId}
            title="Neovim color theme"
            onChange={(e) => {
              onThemeChange(e.target.value);
              termRef.current?.focus();
            }}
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
              onClick={() => {
                onFontSizeChange(Math.max(10, fontSize - 1));
                termRef.current?.focus();
              }}
            >
              A−
            </button>
            <span className="font-size-label">{fontSize}px</span>
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                onFontSizeChange(Math.min(26, fontSize + 1));
                termRef.current?.focus();
              }}
            >
              A+
            </button>
          </div>

          <span style={{ opacity: 0.85 }}>
            {connState === "connected"
              ? "PTY"
              : connState === "connecting"
                ? "Connecting…"
                : "Reconnecting…"}
          </span>
        </div>
      </div>
    </>
  );
});
