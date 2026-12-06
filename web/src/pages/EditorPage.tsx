import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  getDisplayName,
  setDisplayName,
  wsOrigin,
  type FileEntry,
  type PeerInfo,
  type PreviewState,
  type PublicDocInfo,
} from "../api";
import {
  getThemeById,
  loadSavedFontSize,
  loadSavedTheme,
  saveFontSize,
  saveTheme,
} from "../themes";
import { FileSidebar } from "../components/FileSidebar";
import { TerminalPane, writeBrowserClipboard } from "../components/TerminalPane";
import { PreviewPane } from "../components/PreviewPane";

interface EditorPageProps {
  editToken: string;
  onNavigate: (path: string) => void;
}

const COLORS = ["#5eead4", "#f472b6", "#60a5fa", "#facc15", "#c084fc", "#fb923c", "#4ade80"];

function makeClientId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function EditorPage({ editToken, onNavigate }: EditorPageProps) {
  const clientId = useMemo(() => makeClientId(), []);
  const userColor = useMemo(() => COLORS[Math.floor(Math.random() * COLORS.length)], []);
  const [userName, setUserName] = useState(() => getDisplayName());
  const [committedName, setCommittedName] = useState(() => getDisplayName());
  const [themeId, setThemeId] = useState(() => loadSavedTheme());
  const [fontSize, setFontSize] = useState(() => loadSavedFontSize());

  const [doc, setDoc] = useState<PublicDocInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [preview, setPreview] = useState<PreviewState>({
    version: 0,
    pageCount: 0,
    pageHashes: [],
    diagnostics: null,
    compiling: true,
  });
  const [activeFile, setActiveFile] = useState("main.typ");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem("clover_sidebar_width") || "235", 10);
    return Number.isFinite(saved) ? Math.max(150, Math.min(480, saved)) : 235;
  });
  const [splitPct, setSplitPct] = useState(52);
  const [dragging, setDragging] = useState<null | "sidebar" | "editor">(null);
  const [copied, setCopied] = useState<"edit" | "view" | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const docWsRef = useRef<WebSocket | null>(null);

  const sendDocWs = useCallback((payload: unknown) => {
    const ws = docWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const syncClipboardToNvim = useCallback(
    (text: string) => {
      sendDocWs({ type: "clipboard_sync", text });
    },
    [sendDocWs]
  );

  const handleThemeChange = useCallback(
    (nextTheme: string) => {
      setThemeId(nextTheme);
      saveTheme(nextTheme);
      sendDocWs({ type: "set_theme", theme: nextTheme });
    },
    [sendDocWs]
  );

  const handleFontSizeChange = useCallback((nextSize: number) => {
    setFontSize(nextSize);
    saveFontSize(nextSize);
  }, []);

  // Connect to /ws/doc for live files, peer presence, side-channel clipboard, and Typst preview updates
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;

    api
      .getDocByToken(editToken)
      .then((res) => {
        if (res.document.access !== "edit") {
          setNotFound("This is a view-only link. Redirecting to viewer…");
          onNavigate(`/v/${editToken}`);
          return;
        }
        setDoc(res.document);
        setFiles(res.files);
        setPeers(res.peers);
        setPreview(res.preview);
        setActiveFile(res.document.entrypoint);
      })
      .catch((err) => {
        setNotFound(err.message || "Document link not found");
      });

    const connect = () => {
      if (closed) return;
      const params = new URLSearchParams({ token: editToken, clientId });
      const socket = new WebSocket(`${wsOrigin()}/ws/doc?${params.toString()}`);
      docWsRef.current = socket;

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "init") {
            setDoc(msg.document);
            setFiles(msg.files || []);
            setPeers(msg.peers || []);
            if (msg.preview) setPreview(msg.preview);
          } else if (msg.type === "files_changed") {
            setFiles(msg.files || []);
          } else if (msg.type === "peers_changed") {
            setPeers(msg.peers || []);
          } else if (msg.type === "preview_updated" && msg.preview) {
            setPreview(msg.preview);
          } else if (msg.type === "clipboard_copy" && typeof msg.text === "string") {
            void writeBrowserClipboard(msg.text);
          }
        } catch {
          // ignore
        }
      };

      socket.onclose = () => {
        if (closed) return;
        reconnectTimer = window.setTimeout(connect, 1500);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (docWsRef.current) docWsRef.current.close();
      docWsRef.current = null;
    };
  }, [editToken, clientId, onNavigate]);

  // Keep Neovim's clipboard register synced with OS clipboard when returning to the browser tab
  useEffect(() => {
    const syncFromOs = () => {
      if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        navigator.clipboard
          .readText()
          .then((text) => {
            if (typeof text === "string") {
              syncClipboardToNvim(text);
            }
          })
          .catch(() => {
            // Browser blocked passive clipboard read (e.g. Firefox); Ctrl+Shift+V still syncs directly
          });
      }
    };
    window.addEventListener("focus", syncFromOs);
    return () => window.removeEventListener("focus", syncFromOs);
  }, [syncClipboardToNvim]);

  // Resizable split drag (sidebar <-> Neovim and Neovim <-> preview)
  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (e: MouseEvent) => {
      const el = bodyRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      if (dragging === "sidebar") {
        const maxSidebar = Math.max(180, Math.min(480, rect.width - 520));
        const nextW = Math.round(Math.max(150, Math.min(maxSidebar, e.clientX - rect.left)));
        setSidebarWidth(nextW);
        localStorage.setItem("clover_sidebar_width", String(nextW));
        return;
      }

      const sidebarTotal = sidebarOpen ? sidebarWidth + 5 : 0;
      const avail = rect.width - sidebarTotal - 5;
      if (avail <= 0) return;
      const pct = ((e.clientX - rect.left - sidebarTotal) / avail) * 100;
      setSplitPct(Math.max(22, Math.min(78, pct)));
    };
    const onUp = () => setDragging(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging, sidebarOpen, sidebarWidth]);

  const copyShareLink = async (kind: "edit" | "view") => {
    if (!doc) return;
    const url =
      kind === "edit"
        ? `${window.location.origin}/d/${doc.edit_token}`
        : `${window.location.origin}/v/${doc.view_token}`;
    await navigator.clipboard.writeText(url);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  };

  const activeTheme = getThemeById(themeId);

  if (notFound) {
    return (
      <div className="studio-shell">
        <header className="topbar">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              onNavigate("/");
            }}
          >
            <img src="/clover.svg" alt="" />
            Clover
          </a>
        </header>
        <div className="center-message">
          <div>{notFound}</div>
          <button className="btn" onClick={() => onNavigate("/")}>
            Back to Clover
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="topbar-left">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              onNavigate("/");
            }}
          >
            <img src="/clover.svg" alt="" />
            Clover
          </a>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle file tree"
          >
            {sidebarOpen ? "◧" : "◨"} Files
          </button>
          <span className="doc-title-bar">{doc?.title || "Loading…"}</span>
          <span className="status-badge">
            <span
              className={`status-dot ${
                preview.diagnostics ? "error" : preview.compiling ? "compiling" : ""
              }`}
            />
            {preview.diagnostics ? "Error" : preview.compiling ? "Compiling…" : "Synced"}
          </span>
        </div>

        <div className="topbar-right">
          <div className="peers-row" title="Active collaborators">
            {peers.map((p) => (
              <span key={p.clientId} className="peer-pill" title={`${p.name} — ${p.file}`}>
                <span className="peer-dot" style={{ background: p.color }} />
                {p.name}
              </span>
            ))}
          </div>

          <input
            className="name-input-inline"
            value={userName}
            title="Your collaborator display name (press Enter to apply)"
            onChange={(e) => setUserName(e.target.value)}
            onBlur={() => {
              const clean = userName.trim() || "Guest";
              setDisplayName(clean);
              if (clean !== committedName) setCommittedName(clean);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") {
                (e.target as HTMLInputElement).blur();
              }
            }}
          />

          <button className="btn btn-sm" onClick={() => void copyShareLink("edit")}>
            {copied === "edit" ? "Copied!" : "Edit Link"}
          </button>
          <button className="btn btn-sm" onClick={() => void copyShareLink("view")}>
            {copied === "view" ? "Copied!" : "View Link"}
          </button>
          <a
            className="btn btn-sm btn-primary"
            href={`/api/doc/${encodeURIComponent(editToken)}/pdf`}
            download
          >
            ↓ PDF
          </a>
        </div>
      </header>

      <div className="studio-body" ref={bodyRef}>
        {sidebarOpen && (
          <>
            <FileSidebar
              editToken={editToken}
              clientId={clientId}
              entrypoint={doc?.entrypoint || "main.typ"}
              files={files}
              activeFile={activeFile}
              width={sidebarWidth}
              onSelectFile={setActiveFile}
            />
            <div
              className={`split-handle ${dragging === "sidebar" ? "dragging" : ""}`}
              onMouseDown={() => setDragging("sidebar")}
              title="Drag to resize file tree"
            />
          </>
        )}

        <div
          className="editor-pane"
          style={{ flex: `${splitPct} 1 0`, background: activeTheme.bg }}
        >
          <TerminalPane
            editToken={editToken}
            clientId={clientId}
            userName={committedName}
            userColor={userColor}
            themeId={themeId}
            fontSize={fontSize}
            onThemeChange={handleThemeChange}
            onFontSizeChange={handleFontSizeChange}
            onSyncClipboardToNvim={syncClipboardToNvim}
          />
        </div>

        <div
          className={`split-handle ${dragging === "editor" ? "dragging" : ""}`}
          onMouseDown={() => setDragging("editor")}
          title="Drag to resize editor and preview"
        />

        <div style={{ flex: `${100 - splitPct} 1 0`, display: "flex", minWidth: 260, minHeight: 0 }}>
          <PreviewPane token={editToken} preview={preview} />
        </div>
      </div>
    </div>
  );
}
