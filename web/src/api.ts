export interface CloverUser {
  id: string;
  email: string;
  name: string;
  nvim_enabled: boolean;
}

export interface DocumentSummary {
  id: string;
  title: string;
  owner: string;
  edit_token: string;
  view_token: string;
  entrypoint: string;
  created: string;
  updated: string;
}

export interface PublicDocInfo {
  id: string;
  title: string;
  entrypoint: string;
  access: "edit" | "view";
  view_token: string;
  edit_token?: string;
}

export interface FileEntry {
  path: string;
  kind: "text" | "binary";
  size: number;
}

export interface PeerInfo {
  clientId: string;
  name: string;
  color: string;
  file: string;
  line: number;
  col: number;
  mode: string;
}

export interface PreviewState {
  version: number;
  pageCount: number;
  pageHashes?: string[];
  diagnostics: string | null;
  compiling: boolean;
}

export interface CommentReply {
  id: string;
  author: string;
  color: string;
  body: string;
  createdAt: string;
}

export interface DocumentComment {
  id: string;
  path: string;
  quote: string;
  author: string;
  color: string;
  body: string;
  resolved: boolean;
  replies: CommentReply[];
  created: string;
  updated: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
  orphaned: boolean;
}

export interface CommentAnchor {
  path: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
  quote: string;
}

const AUTH_TOKEN_KEY = "clover_auth_token";
const DISPLAY_NAME_KEY = "clover_display_name";

export function getAuthToken(): string {
  return localStorage.getItem(AUTH_TOKEN_KEY) || "";
}

export function setAuthToken(token: string) {
  if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
  else localStorage.removeItem(AUTH_TOKEN_KEY);
}

export function getDisplayName(): string {
  const existing = localStorage.getItem(DISPLAY_NAME_KEY);
  if (existing) return existing;
  const generated = `Guest-${Math.floor(100 + Math.random() * 900)}`;
  localStorage.setItem(DISPLAY_NAME_KEY, generated);
  return generated;
}

export function setDisplayName(name: string) {
  localStorage.setItem(DISPLAY_NAME_KEY, name.trim() || "Guest");
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getAuthToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(url, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  register: (email: string, password: string, name: string) =>
    apiFetch<{ token: string; user: CloverUser }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: CloverUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  me: () => apiFetch<{ user: CloverUser }>("/api/auth/me"),
  listDocuments: () => apiFetch<{ documents: DocumentSummary[] }>("/api/documents"),
  createDocument: (title: string) =>
    apiFetch<{ document: DocumentSummary }>("/api/documents", {
      method: "POST",
      body: JSON.stringify({ title }),
    }),
  updateDocument: (
    id: string,
    patch: { title?: string; entrypoint?: string; rotateEdit?: boolean; rotateView?: boolean }
  ) =>
    apiFetch<{ document: DocumentSummary }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteDocument: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getDocByToken: (token: string) =>
    apiFetch<{
      document: PublicDocInfo;
      files: FileEntry[];
      peers: PeerInfo[];
      preview: PreviewState;
      comments: DocumentComment[];
    }>(`/api/doc/${encodeURIComponent(token)}`),
  createTextFile: (token: string, path: string, content = "") =>
    apiFetch<{ file: FileEntry }>(`/api/doc/${encodeURIComponent(token)}/files/text`, {
      method: "POST",
      body: JSON.stringify({ path, content }),
    }),
  uploadFile: (token: string, file: File, dir = "") => {
    const form = new FormData();
    form.append("file", file);
    if (dir) form.append("dir", dir);
    return apiFetch<{ file: FileEntry }>(`/api/doc/${encodeURIComponent(token)}/files/upload`, {
      method: "POST",
      body: form,
    });
  },
  renameFile: (token: string, oldPath: string, newPath: string) =>
    apiFetch<{ ok: boolean }>(`/api/doc/${encodeURIComponent(token)}/files/rename`, {
      method: "POST",
      body: JSON.stringify({ oldPath, newPath }),
    }),
  deleteFile: (token: string, filePath: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/doc/${encodeURIComponent(token)}/files?path=${encodeURIComponent(filePath)}`,
      { method: "DELETE" }
    ),
  openFileInNvim: (token: string, clientId: string, filePath: string) =>
    apiFetch<{ ok: boolean }>(`/api/doc/${encodeURIComponent(token)}/open`, {
      method: "POST",
      body: JSON.stringify({ clientId, path: filePath }),
    }),
  createComment: (
    token: string,
    payload: {
      path: string;
      startRow: number;
      startCol: number;
      endRow: number;
      endCol: number;
      author: string;
      color: string;
      body: string;
    }
  ) =>
    apiFetch<{ comment: DocumentComment }>(`/api/doc/${encodeURIComponent(token)}/comments`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  addCommentReply: (
    token: string,
    commentId: string,
    payload: { author: string; color: string; body: string }
  ) =>
    apiFetch<{ comment: DocumentComment }>(
      `/api/doc/${encodeURIComponent(token)}/comments/${encodeURIComponent(commentId)}/replies`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  setCommentResolved: (token: string, commentId: string, resolved: boolean) =>
    apiFetch<{ comment: DocumentComment }>(
      `/api/doc/${encodeURIComponent(token)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ resolved }),
      }
    ),
  deleteComment: (token: string, commentId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/doc/${encodeURIComponent(token)}/comments/${encodeURIComponent(commentId)}`,
      { method: "DELETE" }
    ),
};

export function wsOrigin(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}`;
}
