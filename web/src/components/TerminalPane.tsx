import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { wsOrigin } from "../api";

interface TerminalPaneProps {
  editToken: string;
  clientId: string;
  userName: string;
  userColor: string;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64: string): string {
  const clean = b64.replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function fallbackCopyText(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function writeBrowserClipboard(text: string, refocus: () => void): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard write blocked by browser policy; keep in-tab cache without stealing terminal focus
    }
    return;
  }
  // Plain HTTP fallback where navigator.clipboard is unavailable
  fallbackCopyText(text);
  refocus();
}

async function readBrowserClipboard(fallback: string): Promise<string> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      // Bound readText so a blocked/hanging permission prompt never stalls Neovim
      const text = await Promise.race<string>([
        navigator.clipboard.readText(),
        new Promise<string>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), 600)),
      ]);
      return text;
    }
  } catch {
    // Fall back to last synced clipboard text
  }
  return fallback;
}

export function TerminalPane({ editToken, clientId, userName, userColor }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [connState, setConnState] = useState<"connecting" | "connected" | "disconnected">("connecting");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 14,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace',
      theme: {
        background: "#111518",
        foreground: "#e6edf3",
        cursor: "#5eead4",
        selectionBackground: "rgba(94, 234, 212, 0.25)",
      },
      allowProposedApi: true,
      scrollback: 0,
    });

    const fit = new FitAddon();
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

    let ws: WebSocket | null = null;
    let closed = false;
    let reconnectTimer: number | null = null;
    let cachedClipboard = "";

    const sendInput = (data: string) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    };

    // Bidirectional OSC 52 clipboard bridge (Neovim y/p <-> Browser clipboard)
    const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
      const semi = data.indexOf(";");
      if (semi === -1) return true;
      const selection = data.slice(0, semi) || "c";
      const payload = data.slice(semi + 1);

      if (payload === "?") {
        void readBrowserClipboard(cachedClipboard).then((text) => {
          cachedClipboard = text;
          const b64 = utf8ToBase64(text);
          sendInput(`\x1b]52;${selection};${b64}\x1b\\`);
        });
      } else {
        try {
          const decoded = base64ToUtf8(payload);
          cachedClipboard = decoded;
          void writeBrowserClipboard(decoded, () => term.focus());
        } catch {
          // ignore malformed base64
        }
      }
      return true;
    });

    // Guarantee Escape always exits insert mode cleanly (never swallowed by browser)
    // and let Ctrl+Shift+C / Ctrl+Shift+V work natively with the browser clipboard.
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.type === "keydown") {
          sendInput("\x1b");
        }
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
          cachedClipboard = sel;
          void writeBrowserClipboard(sel, () => term.focus());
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

      // Prevent browser from hijacking Ctrl+S
      if (mod && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
      }

      return true;
    });

    // Keep cached clipboard in sync whenever user pastes via Ctrl+Shift+V / Cmd+V / right-click
    const onPaste = (ev: ClipboardEvent) => {
      const text = ev.clipboardData?.getData("text/plain");
      if (typeof text === "string") {
        cachedClipboard = text;
      }
    };
    host.addEventListener("paste", onPaste, true);

    const sendResize = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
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
        cols: String(term.cols || 100),
        rows: String(term.rows || 35),
      });
      const socket = new WebSocket(`${wsOrigin()}/ws/pty?${params.toString()}`);
      ws = socket;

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
      host.removeEventListener("paste", onPaste, true);
      resizeObs.disconnect();
      osc52Disposable.dispose();
      dataDisposable.dispose();
      if (ws) ws.close();
      term.dispose();
    };
  }, [editToken, clientId, userName, userColor]);

  return (
    <>
      <div className="terminal-host" ref={hostRef} />
      <div className="terminal-footer">
        <span>
          Neovim + tinymist · <code>Esc</code> normal · <code>&lt;Space&gt;w</code> window ·{" "}
          <code>K</code> hover · <code>&lt;Space&gt;f</code> format
        </span>
        <span>
          {connState === "connected"
            ? "PTY Connected"
            : connState === "connecting"
              ? "Connecting…"
              : "Reconnecting…"}
        </span>
      </div>
    </>
  );
}
