import { memo, useState } from "react";
import type { PreviewState } from "../api";

interface PreviewPaneProps {
  token: string;
  preview: PreviewState;
  onAskAiError?: (diagnostics: string) => void;
}

interface PreviewPageItemProps {
  token: string;
  page: number;
  cacheKey: string;
  widthPx: number;
}

const PreviewPageItem = memo(function PreviewPageItem({
  token,
  page,
  cacheKey,
  widthPx,
}: PreviewPageItemProps) {
  const src = `/api/doc/${encodeURIComponent(token)}/preview/${page}?${cacheKey}`;
  return (
    <div className="preview-page" style={{ width: `${widthPx}px`, maxWidth: "100%" }}>
      <img src={src} alt={`Page ${page}`} draggable={false} decoding="async" />
    </div>
  );
});

export const PreviewPane = memo(function PreviewPane({
  token,
  preview,
  onAskAiError,
}: PreviewPaneProps) {
  const [zoom, setZoom] = useState(100);

  const pages = Array.from({ length: preview.pageCount }, (_, i) => i + 1);
  const pageWidthPx = Math.round((680 * zoom) / 100);
  const hashes = preview.pageHashes || [];

  return (
    <div className="preview-pane">
      <div className="preview-toolbar">
        <span>
          {preview.pageCount > 0
            ? `${preview.pageCount} page${preview.pageCount === 1 ? "" : "s"}`
            : "Waiting for render…"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.max(50, z - 15))}
            title="Zoom out"
          >
            −
          </button>
          <span style={{ minWidth: 42, textAlign: "center" }}>{zoom}%</span>
          <button
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.min(200, z + 15))}
            title="Zoom in"
          >
            +
          </button>
          <button className="btn btn-sm" onClick={() => setZoom(100)}>
            Reset
          </button>
        </div>
      </div>

      <div className="preview-scroll">
        {pages.length === 0 ? (
          <div className="center-message">
            <div>{preview.compiling ? "Compiling Typst document…" : "No rendered pages yet."}</div>
          </div>
        ) : (
          pages.map((page) => {
            const hash = hashes[page - 1];
            const cacheKey = hash ? `h=${encodeURIComponent(hash)}` : `v=${preview.version}`;
            return (
              <PreviewPageItem
                key={page}
                token={token}
                page={page}
                cacheKey={cacheKey}
                widthPx={pageWidthPx}
              />
            );
          })
        )}
      </div>

      {preview.diagnostics && (
        <div className="diagnostics-panel">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginBottom: 6,
            }}
          >
            <span style={{ fontWeight: 600 }}>Typst Compiler Diagnostics</span>
            {onAskAiError && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onAskAiError(preview.diagnostics!)}
              >
                ✦ Explain / Fix with Gemini
              </button>
            )}
          </div>
          {preview.diagnostics}
        </div>
      )}
    </div>
  );
});
