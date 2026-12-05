import { useEffect, useMemo, useRef, useState } from "react";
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
import { FileSidebar } from "../components/FileSidebar";
import { TerminalPane } from "../components/TerminalPane";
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
  const userColor = useMemo(
    () => COLORS[Math.floor(Math.random() * COLORS.length)],
    []
  );
  const [userName, setUserName] = useState(() => getDisplayName());
  const [committedName, setCommittedName] = useState(() => getDisplayName());

  const [doc, setDoc] = useState<PublicDocInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [preview, setPreview] = useState<PreviewState>({
    version: 0,
    pageCount: 0,
    diagnostics: null,
    compiling: true,
  });
  const [activeFile, setActiveFile] = useState("main.typ");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [splitPct, setSplitPct] = useState(52);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState<"edit" | "view" | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);

  // Connect to /ws/doc for live files, peer presence, and Typst preview updates
  useEffect(() => {
    let ws: WebSocket | null = null;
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
      ws = socket;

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
      if (ws) ws.close();
    };
  }, [editToken, clientId, onNavigate]);

  // Resizable split drag
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const el = bodyRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const sidebarW = sidebarOpen ? 235 : 0;
      const avail = rect.width - sidebarW;
      if (avail <= 0) return;
      const pct = ((e.clientX - rect.left - sidebarW) / avail) * 100;
      setSplitPct(Math.max(25, Math.min(75, pct)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging, sidebarOpen]);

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
              <span key={p.clientId} className="peer-pill" title={`${p.name} — ${p.file}:${p.line + 1}`}>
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
              if (e.key === "Enter") {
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
          <FileSidebar
            editToken={editToken}
            clientId={clientId}
            entrypoint={doc?.entrypoint || "main.typ"}
            files={files}
            activeFile={activeFile}
            onSelectFile={setActiveFile}
          />
        )}

        <div className="editor-pane" style={{ width: `${splitPct}%` }}>
          <TerminalPane
            editToken={editToken}
            clientId={clientId}
            userName={committedName}
            userColor={userColor}
          />
        </div>

        <div
          className={`split-handle ${dragging ? "dragging" : ""}`}
          onMouseDown={() => setDragging(true)}
        />

        <PreviewPane token={editToken} preview={preview} />
      </div>
    </div>
  );
}
