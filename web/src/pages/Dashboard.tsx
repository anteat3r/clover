import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  getAuthToken,
  setAuthToken,
  setDisplayName,
  type CloverUser,
  type DocumentSummary,
} from "../api";

interface DashboardProps {
  onNavigate: (path: string) => void;
}

export function Dashboard({ onNavigate }: DashboardProps) {
  const [user, setUser] = useState<CloverUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadDocs = async () => {
    const res = await api.listDocuments();
    setDocs(res.documents);
  };

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setLoading(false);
      return;
    }
    api
      .me()
      .then(async (res) => {
        setUser(res.user);
        setDisplayName(res.user.name);
        await loadDocs();
      })
      .catch(() => {
        setAuthToken("");
      })
      .finally(() => setLoading(false));
  }, []);

  const handleAuth = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res =
        mode === "register"
          ? await api.register(email, password, name)
          : await api.login(email, password);
      setAuthToken(res.token);
      setUser(res.user);
      setDisplayName(res.user.name);
      await loadDocs();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleLogout = () => {
    setAuthToken("");
    setUser(null);
    setDocs([]);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.createDocument(newTitle.trim() || "Untitled Document");
      setNewTitle("");
      setDocs((prev) => [res.document, ...prev]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async (key: string, relPath: string) => {
    const full = `${window.location.origin}${relPath}`;
    await navigator.clipboard.writeText(full);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleDelete = async (doc: DocumentSummary) => {
    if (!window.confirm(`Permanently delete "${doc.title}" and all its files?`)) return;
    await api.deleteDocument(doc.id);
    setDocs((prev) => prev.filter((d) => d.id !== doc.id));
  };

  const handleRotate = async (doc: DocumentSummary, which: "edit" | "view") => {
    if (
      !window.confirm(
        `Generate a new ${which} link for "${doc.title}"? The old ${which} link will stop working.`
      )
    ) {
      return;
    }
    const res = await api.updateDocument(doc.id, {
      rotateEdit: which === "edit",
      rotateView: which === "view",
    });
    setDocs((prev) => prev.map((d) => (d.id === doc.id ? res.document : d)));
  };

  return (
    <div className="dashboard-shell">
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
        </div>
        <div className="topbar-right">
          {user && (
            <>
              {user.nvim_enabled && (
                <span className="peer-pill" style={{ color: "var(--accent)" }}>
                  Neovim Authorized
                </span>
              )}
              <span style={{ fontSize: 13, color: "var(--muted)" }}>{user.name}</span>
              <button className="btn btn-sm" onClick={handleLogout}>
                Sign out
              </button>
            </>
          )}
        </div>
      </header>

      <main className="dashboard-main">
        {loading ? (
          <div className="center-message">Loading…</div>
        ) : !user ? (
          <>
            <div className="hero">
              <h1>Collaborative Typst with real Neovim</h1>
              <p>
                Create an account to spin up new Typst projects and generate permanent{" "}
                <strong>Edit</strong> and <strong>View</strong> links. Collaborators and readers
                never need an account—just share the link.
              </p>
            </div>

            <div className="auth-card">
              <div className="auth-tabs">
                <button
                  type="button"
                  className={`btn ${mode === "login" ? "btn-primary" : ""}`}
                  onClick={() => {
                    setMode("login");
                    setError(null);
                  }}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  className={`btn ${mode === "register" ? "btn-primary" : ""}`}
                  onClick={() => {
                    setMode("register");
                    setError(null);
                  }}
                >
                  Create Account
                </button>
              </div>

              {error && <div className="error-banner">{error}</div>}

              <form onSubmit={handleAuth}>
                {mode === "register" && (
                  <div className="form-group">
                    <label>Display Name</label>
                    <input
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ada Lovelace"
                    />
                  </div>
                )}
                <div className="form-group">
                  <label>Email</label>
                  <input
                    className="input"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                </div>
                <div className="form-group">
                  <label>Password {mode === "register" && "(min 8 characters)"}</label>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <button className="btn btn-primary" style={{ width: "100%", justifyContent: "center" }}>
                  {mode === "register" ? "Create Account" : "Sign In"}
                </button>
              </form>
            </div>
          </>
        ) : (
          <>
            <div className="hero">
              <h1>Your Documents</h1>
              <p>
                Every document has a permanent <strong>Edit link</strong> (collaborative Neovim +
                file tree) and <strong>View link</strong> (live-updating preview + PDF download)
                usable by anyone without signing in.
              </p>
            </div>

            {error && <div className="error-banner">{error}</div>}

            <form className="create-row" onSubmit={handleCreate}>
              <input
                className="input"
                placeholder="New document title (e.g. Thesis Draft)"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button className="btn btn-primary" disabled={creating}>
                {creating ? "Creating…" : "+ New Document"}
              </button>
            </form>

            {docs.length === 0 ? (
              <div className="center-message" style={{ border: "1px dashed var(--border)", borderRadius: 10 }}>
                <div>No documents yet. Create your first Typst document above.</div>
              </div>
            ) : (
              <div className="doc-grid">
                {docs.map((doc) => (
                  <div key={doc.id} className="doc-card">
                    <div>
                      <div className="doc-card-title">{doc.title}</div>
                      <div className="doc-card-meta">
                        Entry: <code>{doc.entrypoint}</code> · Updated{" "}
                        {new Date(doc.updated).toLocaleString()}
                      </div>
                    </div>

                    <div className="doc-card-actions">
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => onNavigate(`/d/${doc.edit_token}`)}
                      >
                        Open Editor
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => void copyLink(`${doc.id}-edit`, `/d/${doc.edit_token}`)}
                      >
                        {copiedKey === `${doc.id}-edit` ? "Copied!" : "Copy Edit Link"}
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => void copyLink(`${doc.id}-view`, `/v/${doc.view_token}`)}
                      >
                        {copiedKey === `${doc.id}-view` ? "Copied!" : "Copy View Link"}
                      </button>
                      <button
                        className="btn btn-sm btn-ghost"
                        title="Rotate Edit Link"
                        onClick={() => void handleRotate(doc, "edit")}
                      >
                        ↻ Edit
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => void handleDelete(doc)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
