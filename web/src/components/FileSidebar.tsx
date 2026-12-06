import { useRef, useState, type DragEvent } from "react";
import { api, type FileEntry } from "../api";

interface FileSidebarProps {
  editToken: string;
  clientId: string;
  editorMode: "nvim" | "simple";
  entrypoint: string;
  files: FileEntry[];
  activeFile: string;
  width?: number;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
  onSelectFile: (path: string) => void;
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg)$/i;

export function FileSidebar({
  editToken,
  clientId,
  editorMode,
  entrypoint,
  files,
  activeFile,
  width = 235,
  isDrawer = false,
  onCloseDrawer,
  onSelectFile,
}: FileSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    const clean = newPath.trim();
    if (!clean) return;
    setError(null);
    try {
      await api.createTextFile(editToken, clean, "");
      setNewPath("");
      setCreating(false);
      if (editorMode === "nvim") {
        await api.openFileInNvim(editToken, clientId, clean);
      }
      onSelectFile(clean);
      onCloseDrawer?.();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    for (const file of Array.from(fileList)) {
      try {
        await api.uploadFile(editToken, file);
      } catch (err: any) {
        setError(err.message);
      }
    }
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void handleUploadFiles(e.dataTransfer.files);
  };

  const handleClick = async (entry: FileEntry) => {
    if (entry.kind === "binary") {
      setSelectedAsset(entry.path);
      return;
    }
    setSelectedAsset(null);
    onSelectFile(entry.path);
    onCloseDrawer?.();
    if (editorMode === "nvim") {
      try {
        await api.openFileInNvim(editToken, clientId, entry.path);
      } catch {
        // ignore if PTY is still connecting
      }
    }
  };

  const handleRename = async (entry: FileEntry) => {
    const next = window.prompt("Rename file to:", entry.path);
    if (!next || next.trim() === entry.path) return;
    setError(null);
    try {
      await api.renameFile(editToken, entry.path, next.trim());
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDelete = async (entry: FileEntry) => {
    if (!window.confirm(`Delete "${entry.path}"?`)) return;
    setError(null);
    try {
      await api.deleteFile(editToken, entry.path);
      if (selectedAsset === entry.path) setSelectedAsset(null);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const copyImageSnippet = async (p: string) => {
    await navigator.clipboard.writeText(`#image("${p}")`);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 1500);
  };

  return (
    <aside
      className={`sidebar ${dragOver ? "drag-over" : ""} ${isDrawer ? "sidebar-drawer" : ""}`}
      style={isDrawer ? undefined : { width: `${width}px` }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="sidebar-header">
        <span>Files</span>
        <div className="sidebar-actions">
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setCreating((v) => !v)}
            title="New file"
          >
            + File
          </button>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => fileInputRef.current?.click()}
            title="Upload image or asset"
          >
            ↑ Upload
          </button>
          {isDrawer && onCloseDrawer && (
            <button className="btn btn-sm btn-ghost" onClick={onCloseDrawer} title="Close">
              ✕
            </button>
          )}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          void handleUploadFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {creating && (
        <div style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
          <input
            className="input"
            autoFocus
            placeholder="chapters/intro.typ"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCreate();
              if (e.key === "Escape") setCreating(false);
            }}
          />
          <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
            <button className="btn btn-sm btn-primary" onClick={() => void handleCreate()}>
              Create
            </button>
            <button className="btn btn-sm" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <div style={{ padding: "6px 8px" }}>
          <div className="error-banner" style={{ marginBottom: 0 }}>
            {error}
          </div>
        </div>
      )}

      <div className="file-list">
        {files.map((f) => {
          const isImage = IMAGE_RE.test(f.path);
          const isEntry = f.path === entrypoint;
          return (
            <div
              key={f.path}
              className={`file-item ${activeFile === f.path ? "active" : ""}`}
              onClick={() => void handleClick(f)}
              title={f.path}
            >
              <span style={{ opacity: 0.75, fontSize: 12 }}>
                {isImage ? "🖼" : f.kind === "binary" ? "📦" : isEntry ? "✦" : "📄"}
              </span>
              <span className="file-item-name">{f.path}</span>
              <div className="file-item-controls" onClick={(e) => e.stopPropagation()}>
                <button className="icon-btn" title="Rename" onClick={() => void handleRename(f)}>
                  ✎
                </button>
                {!isEntry && (
                  <button className="icon-btn" title="Delete" onClick={() => void handleDelete(f)}>
                    ×
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {selectedAsset && (
        <div className="asset-preview-box">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 6,
              fontSize: 12,
            }}
          >
            <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis" }}>
              {selectedAsset}
            </span>
            <button className="icon-btn" onClick={() => setSelectedAsset(null)}>
              ×
            </button>
          </div>
          {IMAGE_RE.test(selectedAsset) && (
            <img
              src={`/api/doc/${encodeURIComponent(editToken)}/file?path=${encodeURIComponent(selectedAsset)}`}
              alt={selectedAsset}
            />
          )}
          <button
            className="btn btn-sm"
            style={{ width: "100%", justifyContent: "center" }}
            onClick={() => void copyImageSnippet(selectedAsset)}
          >
            {copiedSnippet ? "Copied!" : `Copy #image("${selectedAsset}")`}
          </button>
        </div>
      )}

      <div className="sidebar-drop-hint">Drop images or .typ files here</div>
    </aside>
  );
}
