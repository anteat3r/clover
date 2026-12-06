import { useEffect, useRef, useState, type FormEvent } from "react";
import type { FileEntry } from "../api";
import {
  GEMINI_PRESET_MODELS,
  extractTypstPreamble,
  loadGeminiApiKey,
  loadGeminiModel,
  saveGeminiApiKey,
  saveGeminiModel,
  streamGeminiTypstHelp,
  type ChatMessage,
} from "../gemini";
import { writeBrowserClipboard } from "./TerminalPane";

interface GeminiHelperDrawerProps {
  open: boolean;
  activeFile: string;
  files: FileEntry[];
  diagnostics: string | null;
  pendingPrompt: string | null;
  onClearPendingPrompt: () => void;
  getActiveFileContent: () => Promise<string>;
  onSyncClipboardToNvim: (text: string) => void;
  onClose: () => void;
}

interface MessageSegment {
  kind: "text" | "code";
  lang?: string;
  content: string;
}

function parseCodeBlocks(text: string): MessageSegment[] {
  const segments: MessageSegment[] = [];
  const re = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      segments.push({ kind: "text", content: text.slice(last, m.index) });
    }
    segments.push({ kind: "code", lang: m[1] || "typst", content: m[2].replace(/\n$/, "") });
    last = re.lastIndex;
  }
  if (last < text.length) {
    segments.push({ kind: "text", content: text.slice(last) });
  }
  return segments;
}

export function GeminiHelperDrawer({
  open,
  activeFile,
  files,
  diagnostics,
  pendingPrompt,
  onClearPendingPrompt,
  getActiveFileContent,
  onSyncClipboardToNvim,
  onClose,
}: GeminiHelperDrawerProps) {
  const [apiKey, setApiKey] = useState(() => loadGeminiApiKey());
  const [model, setModel] = useState(() => loadGeminiModel());
  const isPreset = GEMINI_PRESET_MODELS.some((m) => m.id === model);
  const [customModelMode, setCustomModelMode] = useState(() => !isPreset);
  const [settingsOpen, setSettingsOpen] = useState(() => !loadGeminiApiKey());

  const [includePreamble, setIncludePreamble] = useState(true);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [includeFullFile, setIncludeFullFile] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  const sendQuestion = async (questionText: string, forceDiagnostics = false) => {
    const prompt = questionText.trim();
    if (!prompt || streaming) return;

    if (!apiKey.trim()) {
      setSettingsOpen(true);
      setError("Paste your own Google AI Studio API key above to use Gemini.");
      return;
    }

    setError(null);
    const userMsg: ChatMessage = {
      id: `${Date.now()}-u`,
      role: "user",
      text: prompt,
    };
    const modelId = `${Date.now()}-m`;
    const historySnapshot = messages;

    setMessages((prev) => [...prev, userMsg, { id: modelId, role: "model", text: "" }]);
    setInput("");
    setStreaming(true);

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const ctxParts: string[] = [
        `Active file: ${activeFile}`,
        `Project files: ${files.map((f) => f.path).join(", ")}`,
      ];

      if (includeFullFile || includePreamble || forceDiagnostics) {
        const src = await getActiveFileContent();
        if (includeFullFile) {
          ctxParts.push(`Current file (${activeFile}):\n\`\`\`typst\n${src.slice(0, 30000)}\n\`\`\``);
        } else if (includePreamble && src) {
          const pre = extractTypstPreamble(src);
          if (pre) {
            ctxParts.push(`Document preamble:\n\`\`\`typst\n${pre}\n\`\`\``);
          }
        }
      }

      if ((includeDiagnostics || forceDiagnostics) && diagnostics) {
        ctxParts.push(`Current Typst compiler error:\n\`\`\`\n${diagnostics}\n\`\`\``);
      }

      await streamGeminiTypstHelp({
        apiKey,
        model,
        history: historySnapshot.slice(-8),
        userPrompt: prompt,
        contextBlock: ctxParts.join("\n\n"),
        signal: ac.signal,
        onChunk: (chunk) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === modelId ? { ...m, text: m.text + chunk } : m))
          );
        },
      });
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        setError(err?.message || "Gemini request failed");
        setMessages((prev) => prev.filter((m) => !(m.id === modelId && !m.text)));
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  // Auto-run "Explain / Fix Error" when triggered from Diagnostics banner
  useEffect(() => {
    if (open && pendingPrompt) {
      const p = pendingPrompt;
      onClearPendingPrompt();
      if (apiKey.trim()) {
        void sendQuestion(p, true);
      } else {
        setInput(p);
        setSettingsOpen(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pendingPrompt]);

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  const handleCopySnippet = async (id: string, code: string) => {
    await writeBrowserClipboard(code);
    onSyncClipboardToNvim(code);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <aside className="ai-drawer" aria-label="Gemini Typst Helper">
      <div className="ai-drawer-header">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ color: "var(--accent)", fontSize: 15 }}>✦</span>
          <strong>Typst AI Helper</strong>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className={`btn btn-sm btn-ghost ${settingsOpen ? "active-ghost" : ""}`}
            onClick={() => setSettingsOpen((v) => !v)}
            title="API key & model settings"
          >
            ⚙ Key
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setMessages([])}
              title="Clear conversation"
            >
              Clear
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
      </div>

      {settingsOpen && (
        <div className="ai-settings-box">
          <div className="form-group">
            <label>
              Your Gemini API Key (
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                Google AI Studio
              </a>
              )
            </label>
            <input
              className="input"
              type="password"
              placeholder="AIza..."
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                saveGeminiApiKey(e.target.value);
              }}
            />
            <div className="ai-hint">
              Stored only in your browser&apos;s <code>localStorage</code>. Requests go directly to
              Google—Clover&apos;s server never sees your key.
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Model</label>
            <select
              className="input"
              value={customModelMode ? "__custom__" : model}
              onChange={(e) => {
                if (e.target.value === "__custom__") {
                  setCustomModelMode(true);
                } else {
                  setCustomModelMode(false);
                  setModel(e.target.value);
                  saveGeminiModel(e.target.value);
                }
              }}
            >
              {GEMINI_PRESET_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} ({m.id})
                </option>
              ))}
              <option value="__custom__">Custom model ID…</option>
            </select>

            {customModelMode && (
              <input
                className="input"
                style={{ marginTop: 6 }}
                placeholder="e.g. gemini-3.8-pro-preview"
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  saveGeminiModel(e.target.value);
                }}
              />
            )}
          </div>
        </div>
      )}

      <div className="ai-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="ai-empty">
            <p>
              Ask about <strong>Typst 0.15</strong> syntax, tables, equations, page layouts,{" "}
              <code>#show</code> rules, or compiler errors.
            </p>
            <div className="ai-suggestions">
              {[
                "Two-column layout with a full-width title at the top",
                "Styled table with alternating row shading and header line",
                "Put two figures side by side with separate captions",
              ].map((s) => (
                <button
                  key={s}
                  type="button"
                  className="ai-suggestion-btn"
                  onClick={() => void sendQuestion(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`ai-msg ai-msg-${m.role}`}>
              <div className="ai-msg-role">{m.role === "user" ? "You" : `Gemini (${model})`}</div>
              <div className="ai-msg-body">
                {m.role === "user" ? (
                  m.text
                ) : (
                  parseCodeBlocks(m.text || (streaming ? "…" : "")).map((seg, idx) =>
                    seg.kind === "code" ? (
                      <div key={idx} className="ai-code-block">
                        <div className="ai-code-bar">
                          <span>{seg.lang}</span>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => void handleCopySnippet(`${m.id}-${idx}`, seg.content)}
                          >
                            {copiedId === `${m.id}-${idx}` ? "Copied!" : "Copy"}
                          </button>
                        </div>
                        <pre>
                          <code>{seg.content}</code>
                        </pre>
                      </div>
                    ) : (
                      <div key={idx} className="ai-text-seg">
                        {seg.content}
                      </div>
                    )
                  )
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {error && (
        <div style={{ padding: "0 10px" }}>
          <div className="error-banner" style={{ marginBottom: 8 }}>
            {error}
          </div>
        </div>
      )}

      <div className="ai-context-row">
        <label>
          <input
            type="checkbox"
            checked={includePreamble}
            onChange={(e) => setIncludePreamble(e.target.checked)}
          />
          Preamble &amp; files
        </label>
        <label>
          <input
            type="checkbox"
            checked={includeDiagnostics}
            disabled={!diagnostics}
            onChange={(e) => setIncludeDiagnostics(e.target.checked)}
          />
          Error{diagnostics ? " ●" : ""}
        </label>
        <label>
          <input
            type="checkbox"
            checked={includeFullFile}
            onChange={(e) => setIncludeFullFile(e.target.checked)}
          />
          Full file
        </label>
      </div>

      <form className="ai-input-form" onSubmit={handleSubmit}>
        <textarea
          className="input ai-textarea"
          rows={2}
          placeholder="How do I make a 2-column layout in Typst?"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendQuestion(input);
            }
          }}
        />
        {streaming ? (
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        ) : (
          <button type="submit" className="btn btn-sm btn-primary" disabled={!input.trim()}>
            Ask
          </button>
        )}
      </form>
    </aside>
  );
}
