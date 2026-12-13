import { useEffect, useRef, useState } from "react";
import { api, type CommentAnchor, type DocumentComment } from "../api";

interface CommentsDrawerProps {
  open: boolean;
  onClose: () => void;
  token: string;
  comments: DocumentComment[];
  readOnly?: boolean;
  userName?: string;
  userColor?: string;
  pendingAnchor?: CommentAnchor | null;
  onClearPendingAnchor?: () => void;
  activeCommentId?: string | null;
  onSelectComment?: (comment: DocumentComment) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function CommentsDrawer({
  open,
  onClose,
  token,
  comments,
  readOnly = false,
  userName = "Guest",
  userColor = "#5eead4",
  pendingAnchor = null,
  onClearPendingAnchor,
  activeCommentId = null,
  onSelectComment,
}: CommentsDrawerProps) {
  const [filter, setFilter] = useState<"open" | "resolved" | "all">("open");
  const [newBody, setNewBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (open && pendingAnchor && !readOnly) {
      setTimeout(() => composerRef.current?.focus(), 40);
    }
  }, [open, pendingAnchor, readOnly]);

  if (!open) return null;

  const openCount = comments.filter((c) => !c.resolved).length;
  const resolvedCount = comments.filter((c) => c.resolved).length;
  const visible = comments.filter((c) => {
    if (filter === "open") return !c.resolved;
    if (filter === "resolved") return c.resolved;
    return true;
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || !pendingAnchor || !newBody.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createComment(token, {
        path: pendingAnchor.path,
        startRow: pendingAnchor.startRow,
        startCol: pendingAnchor.startCol,
        endRow: pendingAnchor.endRow,
        endCol: pendingAnchor.endCol,
        author: userName,
        color: userColor,
        body: newBody.trim(),
      });
      setNewBody("");
      onClearPendingAnchor?.();
      setFilter("open");
    } catch (err: any) {
      setError(err?.message || "Failed to post comment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReply = async (commentId: string) => {
    if (readOnly) return;
    const text = (replyDrafts[commentId] || "").trim();
    if (!text) return;
    setBusyId(commentId);
    setError(null);
    try {
      await api.addCommentReply(token, commentId, {
        author: userName,
        color: userColor,
        body: text,
      });
      setReplyDrafts((prev) => ({ ...prev, [commentId]: "" }));
      setReplyOpenId(null);
    } catch (err: any) {
      setError(err?.message || "Failed to post reply");
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleResolve = async (comment: DocumentComment) => {
    if (readOnly) return;
    setBusyId(comment.id);
    setError(null);
    try {
      await api.setCommentResolved(token, comment.id, !comment.resolved);
    } catch (err: any) {
      setError(err?.message || "Failed to update comment");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (commentId: string) => {
    if (readOnly) return;
    setBusyId(commentId);
    setError(null);
    try {
      await api.deleteComment(token, commentId);
    } catch (err: any) {
      setError(err?.message || "Failed to delete comment");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside className="comments-drawer" aria-label="Document comments">
      <div className="ai-drawer-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong>Comments</strong>
          {readOnly && <span className="comment-readonly-badge">Read-only</span>}
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} title="Close">
          ✕
        </button>
      </div>

      <div className="comments-filter-bar">
        <button
          type="button"
          className={`comments-tab ${filter === "open" ? "active" : ""}`}
          onClick={() => setFilter("open")}
        >
          Open ({openCount})
        </button>
        <button
          type="button"
          className={`comments-tab ${filter === "resolved" ? "active" : ""}`}
          onClick={() => setFilter("resolved")}
        >
          Resolved ({resolvedCount})
        </button>
        <button
          type="button"
          className={`comments-tab ${filter === "all" ? "active" : ""}`}
          onClick={() => setFilter("all")}
        >
          All ({comments.length})
        </button>
      </div>

      {error && <div className="comments-error">{error}</div>}

      <div className="comments-list">
        {!readOnly && pendingAnchor && (
          <form className="comment-card comment-composer" onSubmit={handleCreate}>
            <div className="comment-card-meta">
              <span className="comment-loc">
                {pendingAnchor.path}:{pendingAnchor.startRow + 1}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setNewBody("");
                  onClearPendingAnchor?.();
                }}
              >
                Cancel
              </button>
            </div>
            {pendingAnchor.quote && (
              <blockquote className="comment-quote">“{pendingAnchor.quote}”</blockquote>
            )}
            <textarea
              ref={composerRef}
              className="input ai-textarea"
              rows={3}
              placeholder="Write a comment… (Ctrl+Enter to post)"
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleCreate(e);
                }
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={submitting || !newBody.trim()}
              >
                {submitting ? "Posting…" : "Post Comment"}
              </button>
            </div>
          </form>
        )}

        {visible.length === 0 ? (
          <div className="ai-empty" style={{ padding: "8px 4px" }}>
            {comments.length === 0 ? (
              readOnly ? (
                <p>No comments on this document yet.</p>
              ) : (
                <p>
                  No comments yet. Select text in Simple Editor and click <strong>Comment</strong>,
                  or visually select text in Neovim and press <code>&lt;Space&gt;c</code> (or{" "}
                  <code>&lt;Space&gt;cm</code> on any line).
                </p>
              )
            ) : (
              <p>No {filter} comments.</p>
            )}
          </div>
        ) : (
          visible.map((c) => {
            const isActive = c.id === activeCommentId;
            const isBusy = busyId === c.id;
            return (
              <div
                key={c.id}
                className={`comment-card ${c.resolved ? "resolved" : ""} ${isActive ? "active" : ""}`}
              >
                <div className="comment-card-meta">
                  <button
                    type="button"
                    className="comment-loc-btn"
                    onClick={() => onSelectComment?.(c)}
                    disabled={!onSelectComment || c.orphaned}
                    title={
                      c.orphaned
                        ? "Anchored text was deleted"
                        : onSelectComment
                          ? `Jump to ${c.path}:${c.startRow + 1}`
                          : `${c.path}:${c.startRow + 1}`
                    }
                  >
                    {c.path}
                    {c.orphaned ? " (detached)" : `:${c.startRow + 1}`}
                  </button>
                  {!readOnly && (
                    <div className="comment-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={isBusy}
                        onClick={() => void handleToggleResolve(c)}
                        title={c.resolved ? "Reopen thread" : "Resolve thread"}
                      >
                        {c.resolved ? "Reopen" : "✓ Resolve"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={isBusy}
                        onClick={() => void handleDelete(c.id)}
                        title="Delete comment"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>

                {c.quote && <blockquote className="comment-quote">“{c.quote}”</blockquote>}

                <div className="comment-author-row">
                  <span className="peer-dot" style={{ background: c.color || "#5eead4" }} />
                  <strong>{c.author}</strong>
                  <span className="comment-time">{formatTime(c.created)}</span>
                </div>
                <div className="comment-body">{c.body}</div>

                {c.replies.length > 0 && (
                  <div className="comment-replies">
                    {c.replies.map((r) => (
                      <div key={r.id} className="comment-reply">
                        <div className="comment-author-row">
                          <span className="peer-dot" style={{ background: r.color || "#5eead4" }} />
                          <strong>{r.author}</strong>
                          <span className="comment-time">{formatTime(r.createdAt)}</span>
                        </div>
                        <div className="comment-body">{r.body}</div>
                      </div>
                    ))}
                  </div>
                )}

                {!readOnly && (
                  <div className="comment-reply-section">
                    {replyOpenId === c.id ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                        <textarea
                          className="input ai-textarea"
                          rows={2}
                          placeholder="Write a reply…"
                          value={replyDrafts[c.id] || ""}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                              e.preventDefault();
                              void handleReply(c.id);
                            }
                          }}
                        />
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setReplyOpenId(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={isBusy || !(replyDrafts[c.id] || "").trim()}
                            onClick={() => void handleReply(c.id)}
                          >
                            Reply
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ marginTop: 6, padding: "2px 6px", fontSize: 11 }}
                        onClick={() => setReplyOpenId(c.id)}
                      >
                        Reply
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
