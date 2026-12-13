import crypto from "node:crypto";
import PocketBase from "pocketbase";
import { config } from "./config.js";

export interface CloverUser {
  id: string;
  email: string;
  name: string;
  nvim_enabled: boolean;
}

export interface CloverDocumentRecord {
  id: string;
  title: string;
  owner: string;
  edit_token: string;
  view_token: string;
  entrypoint: string;
  yjs_state?: string;
  created: string;
  updated: string;
}

export interface CloverFileRecord {
  id: string;
  document: string;
  path: string;
  kind: "text" | "binary";
  text_content?: string;
  blob?: string;
  created: string;
  updated: string;
}

export interface CloverCommentReply {
  id: string;
  author: string;
  color: string;
  body: string;
  createdAt: string;
}

export interface CloverCommentRecord {
  id: string;
  document: string;
  path: string;
  start_rel?: string;
  end_rel?: string;
  quote?: string;
  author: string;
  color?: string;
  body: string;
  resolved?: boolean;
  replies?: CloverCommentReply[] | null;
  created: string;
  updated: string;
}

const STARTER_TYPST = (title: string) => `#set page(paper: "a4", margin: 2.2cm)
#set text(font: "Liberation Serif", size: 11pt)
#set heading(numbering: "1.")

= ${title}

Welcome to *Clover* — collaborative Typst editing powered by Neovim and \`tinymist\`.

== Quick Tips
- Share the *Edit Link* from the top bar so others can edit live with their own cursor (no account needed).
- Share the *View Link* for a live-updating read-only preview and PDF download.
- Upload images in the left file tree and reference them with \`#image("your-image.png")\`.
- Press \`K\` for LSP hover, \`gd\` for go-to-definition, \`<leader>f\` to format, and \`<leader>w\` for browser-safe window commands.

== Math Example
The Gaussian integral:
$ integral_(-infinity)^infinity e^(-x^2) dif x = sqrt(pi) $
`;

function randomToken(): string {
  return crypto.randomBytes(18).toString("base64url");
}

function escapePbFilter(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export class PocketBaseStore {
  private adminPb: PocketBase;

  constructor() {
    this.adminPb = new PocketBase(config.pocketbaseUrl);
    this.adminPb.autoCancellation(false);
  }

  async connectWithRetry(maxAttempts = 40, delayMs = 500): Promise<void> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.adminPb
          .collection("_superusers")
          .authWithPassword(config.pbAdminEmail, config.pbAdminPassword);
        return;
      } catch (err) {
        if (attempt === maxAttempts) {
          throw new Error(`Failed to connect to PocketBase at ${config.pocketbaseUrl}: ${String(err)}`);
        }
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  private async ensureAdminAuth(): Promise<void> {
    if (!this.adminPb.authStore.isValid) {
      await this.adminPb
        .collection("_superusers")
        .authWithPassword(config.pbAdminEmail, config.pbAdminPassword);
    }
  }

  // --- User Auth ---

  async registerUser(email: string, password: string, name: string): Promise<{ token: string; user: CloverUser }> {
    const client = new PocketBase(config.pocketbaseUrl);
    client.autoCancellation(false);
    await client.collection("users").create({
      email,
      password,
      passwordConfirm: password,
      name: name.trim() || email.split("@")[0],
    });
    const auth = await client.collection("users").authWithPassword(email, password);
    return {
      token: auth.token,
      user: {
        id: auth.record.id,
        email: auth.record.email,
        name: auth.record.name || auth.record.email,
        nvim_enabled: Boolean(auth.record.nvim_enabled),
      },
    };
  }

  async loginUser(email: string, password: string): Promise<{ token: string; user: CloverUser }> {
    const client = new PocketBase(config.pocketbaseUrl);
    client.autoCancellation(false);
    const auth = await client.collection("users").authWithPassword(email, password);
    return {
      token: auth.token,
      user: {
        id: auth.record.id,
        email: auth.record.email,
        name: auth.record.name || auth.record.email,
        nvim_enabled: Boolean(auth.record.nvim_enabled),
      },
    };
  }

  async verifyUserToken(token: string): Promise<CloverUser | null> {
    if (!token) return null;
    try {
      const client = new PocketBase(config.pocketbaseUrl);
      client.autoCancellation(false);
      client.authStore.save(token, null);
      const refreshed = await client.collection("users").authRefresh();
      return {
        id: refreshed.record.id,
        email: refreshed.record.email,
        name: refreshed.record.name || refreshed.record.email,
        nvim_enabled: Boolean(refreshed.record.nvim_enabled),
      };
    } catch {
      return null;
    }
  }

  // --- Documents ---

  async listUserDocuments(ownerId: string): Promise<CloverDocumentRecord[]> {
    await this.ensureAdminAuth();
    return this.adminPb.collection("documents").getFullList<CloverDocumentRecord>({
      filter: `owner = "${escapePbFilter(ownerId)}"`,
      sort: "-updated",
    });
  }

  async getDocumentById(docId: string): Promise<CloverDocumentRecord | null> {
    await this.ensureAdminAuth();
    try {
      return await this.adminPb.collection("documents").getOne<CloverDocumentRecord>(docId);
    } catch {
      return null;
    }
  }

  async getDocumentByToken(
    token: string
  ): Promise<{ doc: CloverDocumentRecord; access: "edit" | "view" } | null> {
    await this.ensureAdminAuth();
    const safe = escapePbFilter(token);
    try {
      const doc = await this.adminPb
        .collection("documents")
        .getFirstListItem<CloverDocumentRecord>(`edit_token = "${safe}" || view_token = "${safe}"`);
      const access = doc.edit_token === token ? "edit" : "view";
      return { doc, access };
    } catch {
      return null;
    }
  }

  async createDocument(ownerId: string, title: string): Promise<CloverDocumentRecord> {
    await this.ensureAdminAuth();
    const cleanTitle = title.trim() || "Untitled Document";
    const doc = await this.adminPb.collection("documents").create<CloverDocumentRecord>({
      title: cleanTitle,
      owner: ownerId,
      edit_token: randomToken(),
      view_token: randomToken(),
      entrypoint: "main.typ",
    });

    await this.adminPb.collection("document_files").create({
      document: doc.id,
      path: "main.typ",
      kind: "text",
      text_content: STARTER_TYPST(cleanTitle),
    });

    return doc;
  }

  async updateDocument(
    docId: string,
    patch: Partial<{ title: string; entrypoint: string; rotateEdit: boolean; rotateView: boolean }>
  ): Promise<CloverDocumentRecord> {
    await this.ensureAdminAuth();
    const data: Record<string, string> = {};
    if (patch.title !== undefined) data.title = patch.title.trim() || "Untitled Document";
    if (patch.entrypoint !== undefined) data.entrypoint = patch.entrypoint;
    if (patch.rotateEdit) data.edit_token = randomToken();
    if (patch.rotateView) data.view_token = randomToken();
    return this.adminPb.collection("documents").update<CloverDocumentRecord>(docId, data);
  }

  async deleteDocument(docId: string): Promise<void> {
    await this.ensureAdminAuth();
    await this.adminPb.collection("documents").delete(docId);
  }

  // --- Yjs State Snapshot ---

  async saveYjsState(docId: string, state: Uint8Array): Promise<void> {
    await this.ensureAdminAuth();
    const form = new FormData();
    const blob = new Blob([Buffer.from(state)], { type: "application/octet-stream" });
    form.append("yjs_state", blob, "state.yjs");
    await this.adminPb.collection("documents").update(docId, form);
  }

  async loadYjsState(doc: CloverDocumentRecord): Promise<Uint8Array | null> {
    if (!doc.yjs_state) return null;
    await this.ensureAdminAuth();
    const url = this.adminPb.files.getURL(doc, doc.yjs_state);
    const res = await fetch(url, {
      headers: { Authorization: this.adminPb.authStore.token },
    });
    if (!res.ok) return null;
    const arr = await res.arrayBuffer();
    return new Uint8Array(arr);
  }

  // --- Document Files ---

  async listDocumentFiles(docId: string): Promise<CloverFileRecord[]> {
    await this.ensureAdminAuth();
    return this.adminPb.collection("document_files").getFullList<CloverFileRecord>({
      filter: `document = "${escapePbFilter(docId)}"`,
      sort: "path",
    });
  }

  async getFileRecord(docId: string, relPath: string): Promise<CloverFileRecord | null> {
    await this.ensureAdminAuth();
    try {
      return await this.adminPb
        .collection("document_files")
        .getFirstListItem<CloverFileRecord>(
          `document = "${escapePbFilter(docId)}" && path = "${escapePbFilter(relPath)}"`
        );
    } catch {
      return null;
    }
  }

  async upsertTextFile(docId: string, relPath: string, content: string): Promise<CloverFileRecord> {
    await this.ensureAdminAuth();
    const existing = await this.getFileRecord(docId, relPath);
    if (existing) {
      return this.adminPb.collection("document_files").update<CloverFileRecord>(existing.id, {
        kind: "text",
        text_content: content,
      });
    }
    return this.adminPb.collection("document_files").create<CloverFileRecord>({
      document: docId,
      path: relPath,
      kind: "text",
      text_content: content,
    });
  }

  async upsertBinaryFile(
    docId: string,
    relPath: string,
    bytes: Buffer,
    filename: string,
    mimeType: string
  ): Promise<CloverFileRecord> {
    await this.ensureAdminAuth();
    const existing = await this.getFileRecord(docId, relPath);
    const form = new FormData();
    form.append("document", docId);
    form.append("path", relPath);
    form.append("kind", "binary");
    form.append("blob", new Blob([new Uint8Array(bytes)], { type: mimeType || "application/octet-stream" }), filename);

    if (existing) {
      return this.adminPb.collection("document_files").update<CloverFileRecord>(existing.id, form);
    }
    return this.adminPb.collection("document_files").create<CloverFileRecord>(form);
  }

  async downloadBinaryFile(rec: CloverFileRecord): Promise<Buffer | null> {
    if (!rec.blob) return null;
    await this.ensureAdminAuth();
    const url = this.adminPb.files.getURL(rec, rec.blob);
    const res = await fetch(url, {
      headers: { Authorization: this.adminPb.authStore.token },
    });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  }

  async renameFile(docId: string, oldPath: string, newPath: string): Promise<CloverFileRecord> {
    await this.ensureAdminAuth();
    const existing = await this.getFileRecord(docId, oldPath);
    if (!existing) {
      throw new Error(`File not found: ${oldPath}`);
    }
    return this.adminPb.collection("document_files").update<CloverFileRecord>(existing.id, {
      path: newPath,
    });
  }

  async deleteFile(docId: string, relPath: string): Promise<void> {
    await this.ensureAdminAuth();
    const existing = await this.getFileRecord(docId, relPath);
    if (existing) {
      await this.adminPb.collection("document_files").delete(existing.id);
    }
  }

  // --- Document Comments ---

  async listDocumentComments(docId: string): Promise<CloverCommentRecord[]> {
    await this.ensureAdminAuth();
    return this.adminPb.collection("document_comments").getFullList<CloverCommentRecord>({
      filter: `document = "${escapePbFilter(docId)}"`,
      sort: "created",
    });
  }

  async createComment(data: {
    document: string;
    path: string;
    start_rel: string;
    end_rel: string;
    quote: string;
    author: string;
    color: string;
    body: string;
  }): Promise<CloverCommentRecord> {
    await this.ensureAdminAuth();
    return this.adminPb.collection("document_comments").create<CloverCommentRecord>({
      ...data,
      resolved: false,
      replies: [],
    });
  }

  async updateComment(
    commentId: string,
    patch: Partial<{
      path: string;
      resolved: boolean;
      replies: CloverCommentReply[];
      body: string;
    }>
  ): Promise<CloverCommentRecord> {
    await this.ensureAdminAuth();
    return this.adminPb.collection("document_comments").update<CloverCommentRecord>(commentId, patch);
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.ensureAdminAuth();
    await this.adminPb.collection("document_comments").delete(commentId);
  }
}
