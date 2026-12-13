import { useEffect, useMemo, useState } from "react";
import {
  api,
  wsOrigin,
  type DocumentComment,
  type PreviewState,
  type PublicDocInfo,
} from "../api";
import { PreviewPane } from "../components/PreviewPane";
import { CommentsDrawer } from "../components/CommentsDrawer";

interface ViewPageProps {
  viewToken: string;
  onNavigate: (path: string) => void;
}

export function ViewPage({ viewToken, onNavigate }: ViewPageProps) {
  const [doc, setDoc] = useState<PublicDocInfo | null>(null);
  const [preview, setPreview] = useState<PreviewState>({
    version: 0,
    pageCount: 0,
    diagnostics: null,
    compiling: true,
  });
  const [liveCount, setLiveCount] = useState(0);
  const [comments, setComments] = useState<DocumentComment[]>([]);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let reconnectTimer: number | null = null;

    api
      .getDocByToken(viewToken)
      .then((res) => {
        setDoc(res.document);
        setPreview(res.preview);
        setLiveCount(res.peers.length);
        setComments(res.comments || []);
      })
      .catch((err) => {
        setNotFound(err.message || "View link not found");
      });

    const connect = () => {
      if (closed) return;
      const socket = new WebSocket(
        `${wsOrigin()}/ws/doc?token=${encodeURIComponent(viewToken)}`
      );
      ws = socket;

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "init") {
            setDoc(msg.document);
            if (msg.preview) setPreview(msg.preview);
            if (Array.isArray(msg.peers)) setLiveCount(msg.peers.length);
            if (Array.isArray(msg.comments)) setComments(msg.comments);
          } else if (msg.type === "preview_updated" && msg.preview) {
            setPreview(msg.preview);
          } else if (msg.type === "peers_changed" && Array.isArray(msg.peers)) {
            setLiveCount(msg.peers.length);
          } else if (msg.type === "comments_changed" && Array.isArray(msg.comments)) {
            setComments(msg.comments);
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
  }, [viewToken]);

  const openCommentsCount = useMemo(
    () => comments.filter((c) => !c.resolved).length,
    [comments]
  );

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
            Go to Clover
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
          <span className="doc-title-bar">{doc?.title || "Loading…"}</span>
          <span className="status-badge">
            <span className={`status-dot ${preview.compiling ? "compiling" : ""}`} />
            Live View{liveCount > 0 ? ` · ${liveCount} editing` : ""}
          </span>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className={`btn btn-sm ${commentsOpen ? "btn-primary" : ""}`}
            onClick={() => setCommentsOpen((v) => !v)}
            title="View document comments (read-only)"
          >
            💬 <span className="hide-mobile">Comments</span>
            {openCommentsCount > 0 && (
              <span className="comment-count-badge">{openCommentsCount}</span>
            )}
          </button>
          <a
            className="btn btn-sm btn-primary"
            href={`/api/doc/${encodeURIComponent(viewToken)}/pdf`}
            download
          >
            ↓ Download PDF
          </a>
        </div>
      </header>

      <div className="studio-body">
        <PreviewPane token={viewToken} preview={preview} />
        <CommentsDrawer
          open={commentsOpen}
          onClose={() => setCommentsOpen(false)}
          token={viewToken}
          comments={comments}
          readOnly
        />
      </div>
    </div>
  );
}
