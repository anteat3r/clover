import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  api,
  getAuthToken,
  getDisplayName,
  setDisplayName,
  wsOrigin,
  type CommentAnchor,
  type DocumentComment,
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
import { SimpleEditorPane } from "../components/SimpleEditorPane";
import { PreviewPane } from "../components/PreviewPane";
import { GeminiHelperDrawer } from "../components/GeminiHelperDrawer";
import { CommentsDrawer } from "../components/CommentsDrawer";

interface EditorPageProps {
  editToken: string;
  onNavigate: (path: string) => void;
}

const COLORS = ["#5eead4", "#f472b6", "#60a5fa", "#facc15", "#c084fc", "#fb923c", "#4ade80"];

function makeClientId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function detectMobile(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches;
}

function loadEditorMode(mobile: boolean): "nvim" | "simple" {
  const key = mobile ? "clover_editor_mode_mobile" : "clover_editor_mode_desktop";
  const saved = localStorage.getItem(key);
  if (saved === "nvim" || saved === "simple") return saved;
  return mobile ? "simple" : "nvim";
}

function saveEditorMode(mobile: boolean, mode: "nvim" | "simple"): void {
  const key = mobile ? "clover_editor_mode_mobile" : "clover_editor_mode_desktop";
  localStorage.setItem(key, mode);
}

export function EditorPage({ editToken, onNavigate }: EditorPageProps) {
  const clientId = useMemo(() => makeClientId(), []);
  const userColor = useMemo(() => COLORS[Math.floor(Math.random() * COLORS.length)], []);
  const ydoc = useMemo(() => new Y.Doc(), [editToken]);

  const [isMobile, setIsMobile] = useState(() => detectMobile());
  const [canUseNvim, setCanUseNvim] = useState(false);
  // Start in Simple mode until we verify the signed-in account has nvim_enabled
  const [editorMode, setEditorMode] = useState<"nvim" | "simple">("simple");
  const [mobileTab, setMobileTab] = useState<"source" | "pdf">("source");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPendingPrompt, setAiPendingPrompt] = useState<string | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<DocumentComment[]>([]);
  const [pendingCommentAnchor, setPendingCommentAnchor] = useState<CommentAnchor | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{
    path: string;
    line: number;
    col: number;
    seq: number;
  } | null>(null);

  const [userName, setUserName] = useState(() => getDisplayName());
  const [committedName, setCommittedName] = useState(() => getDisplayName());
  const [themeId, setThemeId] = useState(() => loadSavedTheme());
  const [fontSize, setFontSize] = useState(() => loadSavedFontSize());

  const [doc, setDoc] = useState<PublicDocInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [peersOnActiveFile, setPeersOnActiveFile] = useState<PeerInfo[]>([]);
  const [preview, setPreview] = useState<PreviewState>({
    version: 0,
    pageCount: 0,
    pageHashes: [],
    diagnostics: null,
    compiling: true,
  });
  const [activeFile, setActiveFile] = useState("main.typ");
  const [yjsReady, setYjsReady] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => !detectMobile());
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem("clover_sidebar_width") || "235", 10);
    return Number.isFinite(saved) ? Math.max(150, Math.min(480, saved)) : 235;
  });
  const [splitPct, setSplitPct] = useState(52);
  const [dragging, setDragging] = useState<null | "sidebar" | "editor">(null);
  const [copied, setCopied] = useState<"edit" | "view" | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const docWsRef = useRef<WebSocket | null>(null);
  const editorModeRef = useRef(editorMode);
  editorModeRef.current = editorMode;
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;
  const committedNameRef = useRef(committedName);
  committedNameRef.current = committedName;
  const cursorsByFileRef = useRef<Record<string, PeerInfo[]>>({});

  // Check whether the current signed-in user is authorized for server-side Neovim
  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setCanUseNvim(false);
      setEditorMode("simple");
      return;
    }
    api
      .me()
      .then((res) => {
        const allowed = Boolean(res.user.nvim_enabled);
        setCanUseNvim(allowed);
        if (allowed) {
          setEditorMode(loadEditorMode(detectMobile()));
        } else {
          setEditorMode("simple");
        }
      })
      .catch(() => {
        setCanUseNvim(false);
        setEditorMode("simple");
      });
  }, []);

  // Track responsive mobile breakpoint
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (e.matches) {
        setSidebarOpen(false);
        setEditorMode(canUseNvim ? loadEditorMode(true) : "simple");
      } else {
        setMobileMenuOpen(false);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [canUseNvim]);

  // Destroy Y.Doc on unmount / token change
  useEffect(() => {
    return () => {
      ydoc.destroy();
    };
  }, [ydoc]);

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

  const handleEditorModeChange = useCallback(
    (nextMode: "nvim" | "simple") => {
      if (nextMode === "nvim" && !canUseNvim) return;
      setEditorMode(nextMode);
      saveEditorMode(isMobile, nextMode);
    },
    [isMobile, canUseNvim]
  );

  const getActiveFileContent = useCallback(async (): Promise<string> => {
    const file = activeFileRef.current;
    if (editorModeRef.current === "simple") {
      const ytext = ydoc.getMap<Y.Text>("files").get(file);
      if (ytext) return ytext.toString();
    }
    try {
      const res = await fetch(
        `/api/doc/${encodeURIComponent(editToken)}/file?path=${encodeURIComponent(file)}`
      );
      if (res.ok) return await res.text();
    } catch {
      // ignore
    }
    return "";
  }, [editToken, ydoc]);

  const handleAskAiError = useCallback((diag: string) => {
    setAiPendingPrompt(
      `Explain this Typst 0.15 compiler error and show the minimal syntax fix:\n\n${diag}`
    );
    setCommentsOpen(false);
    setAiOpen(true);
  }, []);

  const handleStartComment = useCallback((anchor: CommentAnchor) => {
    setPendingCommentAnchor(anchor);
    setAiOpen(false);
    setCommentsOpen(true);
  }, []);

  const handleSelectComment = useCallback(
    (c: DocumentComment) => {
      setActiveCommentId(c.id);
      if (c.orphaned) return;
      if (editorModeRef.current === "nvim") {
        sendDocWs({ type: "jump_to", path: c.path, line: c.startRow, col: c.startCol });
      } else {
        setActiveFile(c.path);
        setJumpRequest((prev) => ({
          path: c.path,
          line: c.startRow,
          col: c.startCol,
          seq: (prev?.seq || 0) + 1,
        }));
      }
      if (isMobile) {
        setMobileTab("source");
        setCommentsOpen(false);
      }
    },
    [sendDocWs, isMobile]
  );

  const handleSimpleCursor = useCallback(
    (filePath: string, line: number, col: number) => {
      sendDocWs({
        type: "simple_cursor",
        path: filePath,
        line,
        col,
        name: committedNameRef.current,
      });
    },
    [sendDocWs]
  );

  const handleSimpleSave = useCallback(() => {
    sendDocWs({ type: "simple_save" });
  }, [sendDocWs]);

  const handleSelectFile = useCallback(
    (filePath: string) => {
      setActiveFile(filePath);
      setPeersOnActiveFile(cursorsByFileRef.current[filePath] || []);
      if (isMobile) {
        setMobileTab("source");
      }
    },
    [isMobile]
  );

  // Forward local Y.Doc edits from Simple editor to the server
  useEffect(() => {
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      if (editorModeRef.current !== "simple") return;
      sendDocWs({ type: "yjs_update", update: uint8ToBase64(update) });
    };
    ydoc.on("update", onUpdate);
    return () => {
      ydoc.off("update", onUpdate);
    };
  }, [ydoc, sendDocWs]);

  // Subscribe/unsubscribe Yjs sync when toggling between Simple & Neovim modes
  useEffect(() => {
    const ws = docWsRef.current;
    if (editorMode === "simple") {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "yjs_subscribe",
            name: committedName,
            color: userColor,
            file: activeFileRef.current,
          })
        );
      }
    } else {
      setYjsReady(false);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "yjs_unsubscribe" }));
      }
    }
  }, [editorMode, committedName, userColor]);

  // Connect to /ws/doc for live files, peer presence, Yjs sync, side-channel clipboard, and Typst preview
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
        setComments(res.comments || []);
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

      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "ping", t: performance.now() }));
        if (editorModeRef.current === "simple") {
          socket.send(
            JSON.stringify({
              type: "yjs_subscribe",
              name: committedNameRef.current,
              color: userColor,
              file: activeFileRef.current,
            })
          );
        }
      };

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "pong" && typeof msg.t === "number") {
            setRttMs(Math.max(1, Math.round(performance.now() - msg.t)));
          } else if (msg.type === "init") {
            setDoc(msg.document);
            setFiles(msg.files || []);
            setPeers(msg.peers || []);
            if (msg.preview) setPreview(msg.preview);
            if (Array.isArray(msg.comments)) setComments(msg.comments);
          } else if (msg.type === "files_changed") {
            setFiles(msg.files || []);
          } else if (msg.type === "peers_changed") {
            setPeers(msg.peers || []);
          } else if (msg.type === "comments_changed" && Array.isArray(msg.comments)) {
            setComments(msg.comments);
          } else if (msg.type === "comment_start" && msg.anchor) {
            setPendingCommentAnchor(msg.anchor);
            setAiOpen(false);
            setCommentsOpen(true);
          } else if (msg.type === "preview_updated" && msg.preview) {
            setPreview(msg.preview);
          } else if (msg.type === "clipboard_copy" && typeof msg.text === "string") {
            void writeBrowserClipboard(msg.text);
          } else if (msg.type === "yjs_init" && typeof msg.state === "string") {
            Y.applyUpdate(ydoc, base64ToUint8(msg.state), "remote");
            setYjsReady(true);
          } else if (msg.type === "yjs_update" && typeof msg.update === "string") {
            Y.applyUpdate(ydoc, base64ToUint8(msg.update), "remote");
          } else if (msg.type === "cursors" && typeof msg.path === "string") {
            cursorsByFileRef.current[msg.path] = msg.peers || [];
            if (msg.path === activeFileRef.current) {
              setPeersOnActiveFile(msg.peers || []);
            }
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

    const pingInterval = window.setInterval(() => {
      const ws = docWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
      }
    }, 4000);

    return () => {
      closed = true;
      window.clearInterval(pingInterval);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (docWsRef.current) docWsRef.current.close();
      docWsRef.current = null;
    };
  }, [editToken, clientId, onNavigate, ydoc, userColor]);

  // Keep Neovim's clipboard register synced with OS clipboard when returning to the browser tab
  useEffect(() => {
    const syncFromOs = () => {
      if (editorModeRef.current !== "nvim") return;
      if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        navigator.clipboard
          .readText()
          .then((text) => {
            if (typeof text === "string") {
              syncClipboardToNvim(text);
            }
          })
          .catch(() => {
            // Browser blocked passive clipboard read
          });
      }
    };
    window.addEventListener("focus", syncFromOs);
    return () => window.removeEventListener("focus", syncFromOs);
  }, [syncClipboardToNvim]);

  // Resizable split drag (desktop: sidebar <-> editor and editor <-> preview)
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

  const openCommentsCount = useMemo(
    () => comments.filter((c) => !c.resolved).length,
    [comments]
  );

  const commentsOnActiveFile = useMemo(
    () => comments.filter((c) => c.path === activeFile),
    [comments, activeFile]
  );

  const editorElement =
    editorMode === "simple" ? (
      <SimpleEditorPane
        ydoc={ydoc}
        yjsReady={yjsReady}
        activeFile={activeFile}
        clientId={clientId}
        peersOnFile={peersOnActiveFile}
        commentsOnFile={commentsOnActiveFile}
        activeCommentId={activeCommentId}
        jumpRequest={jumpRequest}
        themeId={themeId}
        fontSize={fontSize}
        rttMs={rttMs}
        onThemeChange={handleThemeChange}
        onFontSizeChange={handleFontSizeChange}
        onCursorChange={handleSimpleCursor}
        onStartComment={handleStartComment}
        onSave={handleSimpleSave}
      />
    ) : (
      <TerminalPane
        editToken={editToken}
        clientId={clientId}
        userName={committedName}
        userColor={userColor}
        themeId={themeId}
        fontSize={fontSize}
        rttMs={rttMs}
        onThemeChange={handleThemeChange}
        onFontSizeChange={handleFontSizeChange}
        onSyncClipboardToNvim={syncClipboardToNvim}
      />
    );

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
            <span className="brand-text">Clover</span>
          </a>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle file tree"
          >
            {sidebarOpen ? "◧" : "◨"}
            <span className="hide-mobile"> Files</span>
          </button>
          <span className="doc-title-bar">{doc?.title || "Loading…"}</span>
          <span className="status-badge" title={preview.diagnostics ? "Compiler error" : "Synced"}>
            <span
              className={`status-dot ${
                preview.diagnostics ? "error" : preview.compiling ? "compiling" : ""
              }`}
            />
            <span className="hide-mobile">
              {preview.diagnostics ? "Error" : preview.compiling ? "Compiling…" : "Synced"}
            </span>
          </span>
        </div>

        <div className="topbar-right">
          {/* Editor mode switch (Simple vs Neovim — Neovim gated to authorized accounts) */}
          <div className="segmented" role="group" aria-label="Editor mode">
            <button
              type="button"
              className={`segmented-btn ${editorMode === "simple" ? "active" : ""}`}
              onClick={() => handleEditorModeChange("simple")}
              title="Simple standard text editor"
            >
              Simple
            </button>
            <button
              type="button"
              className={`segmented-btn ${editorMode === "nvim" ? "active" : ""}`}
              disabled={!canUseNvim}
              onClick={() => handleEditorModeChange("nvim")}
              title={
                canUseNvim
                  ? "Real Neovim + tinymist LSP"
                  : "Neovim access requires an authorized account (enabled by admin)"
              }
            >
              {canUseNvim ? "Neovim" : "🔒 Neovim"}
            </button>
          </div>

          <button
            type="button"
            className={`btn btn-sm ${commentsOpen ? "btn-primary" : ""}`}
            onClick={() => {
              setCommentsOpen((v) => {
                if (!v) setAiOpen(false);
                return !v;
              });
            }}
            title="Document comments"
          >
            💬 <span className="hide-mobile">Comments</span>
            {openCommentsCount > 0 && (
              <span className="comment-count-badge">{openCommentsCount}</span>
            )}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${aiOpen ? "btn-primary" : ""}`}
            onClick={() => {
              setAiOpen((v) => {
                if (!v) setCommentsOpen(false);
                return !v;
              });
            }}
            title="Gemini Typst syntax & layout helper (Bring Your Own API Key)"
          >
            ✦ <span className="hide-mobile">Typst AI</span>
          </button>

          {/* Desktop toolbar items */}
          {!isMobile ? (
            <>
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
            </>
          ) : (
            <button
              className="btn btn-sm"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Share and options"
            >
              ⋯
            </button>
          )}
        </div>
      </header>

      {/* Mobile full-screen Source / PDF switch bar */}
      {isMobile && (
        <div className="mobile-switch-bar">
          <div className="segmented segmented-full" role="tablist" aria-label="View switch">
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "source"}
              className={`segmented-btn ${mobileTab === "source" ? "active" : ""}`}
              onClick={() => setMobileTab("source")}
            >
              Source ({activeFile})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "pdf"}
              className={`segmented-btn ${mobileTab === "pdf" ? "active" : ""}`}
              onClick={() => setMobileTab("pdf")}
            >
              PDF {preview.pageCount > 0 ? `(${preview.pageCount}p)` : ""}
            </button>
          </div>
        </div>
      )}

      {/* Mobile overflow popover for share links, PDF download, and display name */}
      {isMobile && mobileMenuOpen && (
        <div className="mobile-menu-popover">
          <div className="mobile-menu-row">
            <label style={{ fontSize: 12, color: "var(--muted)" }}>Your Name</label>
            <input
              className="input"
              value={userName}
              onChange={(e) => setUserName(e.target.value)}
              onBlur={() => {
                const clean = userName.trim() || "Guest";
                setDisplayName(clean);
                if (clean !== committedName) setCommittedName(clean);
              }}
            />
          </div>

          {peers.length > 0 && (
            <div className="peers-row" style={{ flexWrap: "wrap" }}>
              {peers.map((p) => (
                <span key={p.clientId} className="peer-pill">
                  <span className="peer-dot" style={{ background: p.color }} />
                  {p.name}
                </span>
              ))}
            </div>
          )}

          <div className="mobile-menu-actions">
            <button className="btn btn-sm" onClick={() => void copyShareLink("edit")}>
              {copied === "edit" ? "Copied!" : "Copy Edit Link"}
            </button>
            <button className="btn btn-sm" onClick={() => void copyShareLink("view")}>
              {copied === "view" ? "Copied!" : "Copy View Link"}
            </button>
            <a
              className="btn btn-sm btn-primary"
              href={`/api/doc/${encodeURIComponent(editToken)}/pdf`}
              download
            >
              ↓ PDF
            </a>
          </div>
        </div>
      )}

      <div className="studio-body" ref={bodyRef}>
        {/* File sidebar: desktop docked split OR mobile slide-over drawer */}
        {sidebarOpen &&
          (isMobile ? (
            <>
              <div className="drawer-backdrop" onClick={() => setSidebarOpen(false)} />
              <FileSidebar
                editToken={editToken}
                clientId={clientId}
                editorMode={editorMode}
                entrypoint={doc?.entrypoint || "main.typ"}
                files={files}
                activeFile={activeFile}
                isDrawer
                onCloseDrawer={() => setSidebarOpen(false)}
                onSelectFile={handleSelectFile}
              />
            </>
          ) : (
            <>
              <FileSidebar
                editToken={editToken}
                clientId={clientId}
                editorMode={editorMode}
                entrypoint={doc?.entrypoint || "main.typ"}
                files={files}
                activeFile={activeFile}
                width={sidebarWidth}
                onSelectFile={handleSelectFile}
              />
              <div
                className={`split-handle ${dragging === "sidebar" ? "dragging" : ""}`}
                onMouseDown={() => setDragging("sidebar")}
                title="Drag to resize file tree"
              />
            </>
          ))}

        {isMobile ? (
          /* Mobile: selected tab (Source or PDF) fills the entire screen */
          mobileTab === "source" ? (
            <div className="editor-pane mobile-fullscreen-pane" style={{ background: activeTheme.bg }}>
              {editorElement}
            </div>
          ) : (
            <div className="mobile-fullscreen-pane">
              <PreviewPane
                token={editToken}
                preview={preview}
                onAskAiError={handleAskAiError}
              />
            </div>
          )
        ) : (
          /* Desktop: side-by-side resizable split */
          <>
            <div
              className="editor-pane"
              style={{ flex: `${splitPct} 1 0`, background: activeTheme.bg }}
            >
              {editorElement}
            </div>

            <div
              className={`split-handle ${dragging === "editor" ? "dragging" : ""}`}
              onMouseDown={() => setDragging("editor")}
              title="Drag to resize editor and preview"
            />

            <div style={{ flex: `${100 - splitPct} 1 0`, display: "flex", minWidth: 260, minHeight: 0 }}>
              <PreviewPane
                token={editToken}
                preview={preview}
                onAskAiError={handleAskAiError}
              />
            </div>
          </>
        )}

        <CommentsDrawer
          open={commentsOpen}
          onClose={() => setCommentsOpen(false)}
          token={editToken}
          comments={comments}
          userName={committedName}
          userColor={userColor}
          pendingAnchor={pendingCommentAnchor}
          onClearPendingAnchor={() => setPendingCommentAnchor(null)}
          activeCommentId={activeCommentId}
          onSelectComment={handleSelectComment}
        />

        <GeminiHelperDrawer
          open={aiOpen}
          activeFile={activeFile}
          files={files}
          diagnostics={preview.diagnostics}
          pendingPrompt={aiPendingPrompt}
          onClearPendingPrompt={() => setAiPendingPrompt(null)}
          getActiveFileContent={getActiveFileContent}
          onSyncClipboardToNvim={syncClipboardToNvim}
          onClose={() => setAiOpen(false)}
        />
      </div>
    </div>
  );
}
