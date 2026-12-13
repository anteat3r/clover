import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import * as Y from "yjs";
import type WebSocket from "ws";
import { config } from "./config.js";
import {
  PocketBaseStore,
  type CloverCommentRecord,
  type CloverCommentReply,
  type CloverDocumentRecord,
} from "./pb.js";
import { sanitizeRelPath, resolveInsideWorkspace, isTextFilePath } from "./paths.js";
import {
  applyNvimLineRangeToYText,
  nvimPosToUtf16Offset,
  utf16OffsetToNvimPos,
  yDeltaToNvimEdits,
} from "./textDiff.js";

export interface FileEntry {
  path: string;
  kind: "text" | "binary";
  size: number;
}

export interface DocumentComment {
  id: string;
  path: string;
  quote: string;
  author: string;
  color: string;
  body: string;
  resolved: boolean;
  replies: CloverCommentReply[];
  created: string;
  updated: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
  orphaned: boolean;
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
  pageHashes: string[];
  diagnostics: string | null;
  compiling: boolean;
}

interface NvimClient {
  clientId: string;
  name: string;
  color: string;
  socket: net.Socket;
  openFiles: Set<string>;
  file: string;
  line: number;
  col: number;
  mode: string;
}

interface UiSubscriber {
  ws: WebSocket;
  access: "edit" | "view";
  clientId?: string;
  yjsSubscribed?: boolean;
}

function sendJsonLine(sock: net.Socket, payload: unknown): void {
  if (!sock.destroyed && sock.writable) {
    sock.write(JSON.stringify(payload) + "\n");
  }
}

export class DocumentRoom {
  readonly docId: string;
  docRecord: CloverDocumentRecord;
  readonly workspaceDir: string;
  readonly previewDir: string;
  readonly socketPath: string;

  private store: PocketBaseStore;
  private ydoc = new Y.Doc();
  private yfiles: Y.Map<Y.Text>;
  private lastText = new Map<string, string>();
  private observedFiles = new Set<string>();
  private dirtyTextFiles = new Set<string>();
  private filesMeta = new Map<string, FileEntry>();
  private commentRecords = new Map<string, CloverCommentRecord>();
  private commentsSyncTimer: NodeJS.Timeout | null = null;

  private unixServer: net.Server | null = null;
  private nvimClients = new Map<string, NvimClient>();
  private simplePeers = new Map<string, PeerInfo>();
  private uiSubs = new Set<UiSubscriber>();

  private preview: PreviewState = {
    version: 0,
    pageCount: 0,
    pageHashes: [],
    diagnostics: null,
    compiling: false,
  };

  private compileTimer: NodeJS.Timeout | null = null;
  private compileRunning = false;
  private compileDirty = false;
  private persistTimer: NodeJS.Timeout | null = null;
  private persistInFlight = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private readyPromise: Promise<void>;
  private disposed = false;

  constructor(docRecord: CloverDocumentRecord, store: PocketBaseStore) {
    this.docId = docRecord.id;
    this.docRecord = docRecord;
    this.store = store;
    this.workspaceDir = path.join(config.dataDir, "workspaces", this.docId);
    this.previewDir = path.join(config.dataDir, "previews", this.docId);
    this.socketPath = path.join(config.socketDir, `r-${this.docId}.sock`);
    this.yfiles = this.ydoc.getMap<Y.Text>("files");
    this.ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "init") return;
      const originId = typeof origin === "string" ? origin : null;
      const b64 = Buffer.from(update).toString("base64");
      const payload = JSON.stringify({ type: "yjs_update", update: b64 });
      for (const sub of this.uiSubs) {
        if (sub.yjsSubscribed && sub.clientId !== originId && sub.ws.readyState === 1) {
          sub.ws.send(payload);
        }
      }
    });
    this.readyPromise = this.init();
  }

  async ready(): Promise<void> {
    await this.readyPromise;
  }

  private async init(): Promise<void> {
    await fsp.mkdir(this.workspaceDir, { recursive: true });
    await fsp.mkdir(path.join(this.previewDir, "current"), { recursive: true });

    // Load persisted Yjs snapshot if present
    const savedYjs = await this.store.loadYjsState(this.docRecord);
    if (savedYjs && savedYjs.byteLength > 0) {
      try {
        Y.applyUpdate(this.ydoc, savedYjs, "init");
      } catch (err) {
        console.warn(`[room ${this.docId}] failed to apply saved Yjs state, falling back to text snapshots:`, err);
      }
    }

    // Hydrate all files from PocketBase into workspaceDir
    const records = await this.store.listDocumentFiles(this.docId);
    for (const rec of records) {
      let safePath: string;
      try {
        safePath = sanitizeRelPath(rec.path);
      } catch {
        continue;
      }
      const abs = resolveInsideWorkspace(this.workspaceDir, safePath);
      await fsp.mkdir(path.dirname(abs), { recursive: true });

      if (rec.kind === "text") {
        let ytext = this.yfiles.get(safePath);
        if (!ytext) {
          ytext = new Y.Text();
          this.ydoc.transact(() => {
            this.yfiles.set(safePath, ytext!);
            ytext!.insert(0, rec.text_content ?? "");
          }, "init");
        }
        const text = ytext.toString();
        this.attachYTextObserver(safePath, ytext);
        await fsp.writeFile(abs, text, "utf8");
        this.filesMeta.set(safePath, {
          path: safePath,
          kind: "text",
          size: Buffer.byteLength(text, "utf8"),
        });
      } else {
        const bytes = await this.store.downloadBinaryFile(rec);
        if (bytes) {
          await fsp.writeFile(abs, bytes);
          this.filesMeta.set(safePath, {
            path: safePath,
            kind: "binary",
            size: bytes.byteLength,
          });
        }
      }
    }

    // Ensure entrypoint exists
    const entry = sanitizeRelPath(this.docRecord.entrypoint || "main.typ");
    if (!this.filesMeta.has(entry)) {
      await this.createTextFile(entry, "");
    }

    // Load persisted comments from PocketBase
    try {
      const comments = await this.store.listDocumentComments(this.docId);
      for (const c of comments) {
        this.commentRecords.set(c.id, c);
      }
    } catch (err) {
      console.warn(`[room ${this.docId}] failed to load document comments:`, err);
    }

    await this.startUnixServer();
    // Kick off initial preview compile
    await this.compilePreviewNow();
  }

  private attachYTextObserver(relPath: string, ytext: Y.Text): void {
    if (this.observedFiles.has(relPath)) return;
    this.observedFiles.add(relPath);
    this.lastText.set(relPath, ytext.toString());

    ytext.observe((event, transaction) => {
      const before = this.lastText.get(relPath) ?? "";
      const after = ytext.toString();
      this.lastText.set(relPath, after);

      if (transaction.origin === "init" || transaction.origin === "server-fs") {
        return;
      }

      const originClientId = typeof transaction.origin === "string" ? transaction.origin : null;
      const edits = yDeltaToNvimEdits(before, event.delta);

      if (edits.length > 0) {
        for (const client of this.nvimClients.values()) {
          if (client.clientId !== originClientId && client.openFiles.has(relPath)) {
            sendJsonLine(client.socket, {
              type: "remote_edits",
              path: relPath,
              edits,
            });
          }
        }
      }

      const meta = this.filesMeta.get(relPath);
      if (meta) {
        meta.size = Buffer.byteLength(after, "utf8");
      }

      this.dirtyTextFiles.add(relPath);
      this.scheduleCompile();
      this.schedulePersist();
      this.scheduleCommentsSync();
    });
  }

  private async startUnixServer(): Promise<void> {
    try {
      await fsp.unlink(this.socketPath);
    } catch {
      // ignore if absent
    }

    await new Promise<void>((resolve, reject) => {
      const server = net.createServer((sock) => this.handleNvimSocket(sock));
      server.on("error", reject);
      server.listen(this.socketPath, () => {
        this.unixServer = server;
        resolve();
      });
    });
  }

  private handleNvimSocket(sock: net.Socket): void {
    let buffer = "";
    let boundClientId: string | null = null;

    sock.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (true) {
        const nl = buffer.indexOf("\n");
        if (nl === -1) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === "hello" && typeof msg.clientId === "string") {
            boundClientId = msg.clientId;
          }
          void this.handleNvimMessage(sock, boundClientId, msg);
        } catch (err) {
          console.warn(`[room ${this.docId}] malformed nvim message:`, err);
        }
      }
    });

    sock.on("close", () => {
      if (boundClientId) {
        const existing = this.nvimClients.get(boundClientId);
        if (existing && existing.socket === sock) {
          const prevFile = existing.file;
          this.nvimClients.delete(boundClientId);
          if (prevFile) {
            this.broadcastCursorsForFile(prevFile);
          }
          this.broadcastPeersToUi();
          this.checkIdle();
        }
      }
    });

    sock.on("error", () => {
      // handled by close
    });
  }

  private async handleNvimMessage(sock: net.Socket, clientId: string | null, msg: any): Promise<void> {
    if (msg.type === "hello") {
      const id = String(msg.clientId || "");
      if (!id) return;
      const client: NvimClient = {
        clientId: id,
        name: String(msg.name || "Guest").slice(0, 32),
        color: String(msg.color || "#5eead4"),
        socket: sock,
        openFiles: new Set(),
        file: this.docRecord.entrypoint || "main.typ",
        line: 0,
        col: 0,
        mode: "n",
      };
      this.nvimClients.set(id, client);
      this.cancelIdle();
      this.broadcastPeersToUi();
      return;
    }

    if (!clientId) return;
    const client = this.nvimClients.get(clientId);
    if (!client) return;

    if (msg.type === "open" && typeof msg.path === "string") {
      let relPath: string;
      try {
        relPath = sanitizeRelPath(msg.path);
      } catch {
        return;
      }

      // Auto-register new text files opened via `:e newfile.typ` inside Neovim
      if (!this.yfiles.has(relPath)) {
        const existingMeta = this.filesMeta.get(relPath);
        if (existingMeta && existingMeta.kind === "binary") {
          return;
        }
        if (isTextFilePath(relPath) || !path.extname(relPath)) {
          await this.createTextFile(relPath, "");
        } else {
          return;
        }
      }

      const ytext = this.yfiles.get(relPath)!;
      client.openFiles.add(relPath);
      client.file = relPath;

      sendJsonLine(sock, {
        type: "snapshot",
        path: relPath,
        content: ytext.toString(),
      });
      this.sendCommentsToNvimClient(client, relPath);
      this.broadcastCursorsForFile(relPath);
      this.broadcastPeersToUi();
      return;
    }

    if (msg.type === "edit" && typeof msg.path === "string") {
      let relPath: string;
      try {
        relPath = sanitizeRelPath(msg.path);
      } catch {
        return;
      }
      const ytext = this.yfiles.get(relPath);
      if (!ytext) return;

      const firstLine = Number(msg.firstLine) || 0;
      const oldEndLine = Number(msg.oldEndLine) || 0;
      const newLines = Array.isArray(msg.newLines) ? msg.newLines.map(String) : [];
      applyNvimLineRangeToYText(ytext, firstLine, oldEndLine, newLines, client.clientId);
      return;
    }

    if (msg.type === "cursor" && typeof msg.path === "string") {
      let relPath: string;
      try {
        relPath = sanitizeRelPath(msg.path);
      } catch {
        return;
      }
      const prevFile = client.file;
      client.file = relPath;
      client.line = Number(msg.line) || 0;
      client.col = Number(msg.col) || 0;
      client.mode = String(msg.mode || "n");

      if (prevFile && prevFile !== relPath) {
        this.broadcastCursorsForFile(prevFile);
        this.broadcastPeersToUi();
      }
      this.broadcastCursorsForFile(relPath);
      return;
    }

    if (msg.type === "clipboard_set" && typeof msg.text === "string") {
      // Forward yanked text over side-channel ONLY to the same user's browser UI
      for (const sub of this.uiSubs) {
        if (sub.clientId === clientId) {
          this.sendToUi(sub.ws, { type: "clipboard_copy", text: msg.text });
        }
      }
      return;
    }

    if (msg.type === "comment_start" && typeof msg.path === "string") {
      let relPath: string;
      try {
        relPath = sanitizeRelPath(msg.path);
      } catch {
        return;
      }
      const ytext = this.yfiles.get(relPath);
      const text = ytext ? ytext.toString() : "";
      const startRow = Math.max(0, Number(msg.startRow) || 0);
      const startCol = Math.max(0, Number(msg.startCol) || 0);
      const endRow = Math.max(startRow, Number(msg.endRow) || startRow);
      const endCol = Math.max(0, Number(msg.endCol) || 0);
      const startOff = nvimPosToUtf16Offset(text, startRow, startCol);
      const endOff = Math.max(startOff, nvimPosToUtf16Offset(text, endRow, endCol));
      const quote = text.slice(startOff, endOff).trim().slice(0, 280);
      for (const sub of this.uiSubs) {
        if (sub.clientId === clientId) {
          this.sendToUi(sub.ws, {
            type: "comment_start",
            anchor: { path: relPath, startRow, startCol, endRow, endCol, quote },
          });
        }
      }
      return;
    }

    if (msg.type === "save" && typeof msg.path === "string") {
      await this.flushToDiskAndPocketBase();
      if (this.compileTimer) {
        clearTimeout(this.compileTimer);
        this.compileTimer = null;
      }
      void this.compilePreviewNow();
      sendJsonLine(sock, { type: "save_ack", path: msg.path });
      return;
    }
  }

  private broadcastCursorsForFile(relPath: string): void {
    const byId = new Map<string, PeerInfo>();
    for (const c of this.nvimClients.values()) {
      if (c.file === relPath) {
        byId.set(c.clientId, {
          clientId: c.clientId,
          name: c.name,
          color: c.color,
          file: c.file,
          line: c.line,
          col: c.col,
          mode: c.mode,
        });
      }
    }
    for (const p of this.simplePeers.values()) {
      if (p.file === relPath && !byId.has(p.clientId)) {
        byId.set(p.clientId, p);
      }
    }
    const peersOnFile = Array.from(byId.values());

    for (const c of this.nvimClients.values()) {
      if (c.openFiles.has(relPath)) {
        sendJsonLine(c.socket, {
          type: "cursors",
          path: relPath,
          peers: peersOnFile,
        });
      }
    }

    const uiPayload = JSON.stringify({
      type: "cursors",
      path: relPath,
      peers: peersOnFile,
    });
    for (const sub of this.uiSubs) {
      if (sub.yjsSubscribed && sub.ws.readyState === 1) {
        sub.ws.send(uiPayload);
      }
    }
  }

  // --- UI WebSocket Subscribers ---

  addUiSubscriber(ws: WebSocket, access: "edit" | "view", clientId?: string): void {
    this.cancelIdle();
    const sub: UiSubscriber = { ws, access, clientId };
    this.uiSubs.add(sub);

    this.sendToUi(ws, {
      type: "init",
      document: this.publicDocInfo(access),
      files: this.listFiles(),
      peers: this.listPeers(),
      preview: this.preview,
      comments: this.listComments(),
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "ping") {
          this.sendToUi(ws, { type: "pong", t: msg.t });
          return;
        }
        if (access !== "edit" || !clientId) return;

        // Simple browser editor Yjs CRDT sync & presence
        if (msg.type === "yjs_subscribe") {
          sub.yjsSubscribed = true;
          const file = typeof msg.file === "string" ? sanitizeRelPath(msg.file) : this.docRecord.entrypoint || "main.typ";
          this.simplePeers.set(clientId, {
            clientId,
            name: String(msg.name || "Guest").slice(0, 32),
            color: String(msg.color || "#5eead4"),
            file,
            line: 0,
            col: 0,
            mode: "simple",
          });
          const fullState = Buffer.from(Y.encodeStateAsUpdate(this.ydoc)).toString("base64");
          this.sendToUi(ws, { type: "yjs_init", state: fullState });
          this.broadcastCursorsForFile(file);
          this.broadcastPeersToUi();
          return;
        }

        if (msg.type === "yjs_unsubscribe") {
          sub.yjsSubscribed = false;
          const prev = this.simplePeers.get(clientId);
          if (prev) {
            this.simplePeers.delete(clientId);
            this.broadcastCursorsForFile(prev.file);
            this.broadcastPeersToUi();
          }
          return;
        }

        if (msg.type === "yjs_update" && typeof msg.update === "string") {
          const bytes = new Uint8Array(Buffer.from(msg.update, "base64"));
          if (bytes.byteLength > 0) {
            Y.applyUpdate(this.ydoc, bytes, clientId);
          }
          return;
        }

        if (msg.type === "simple_cursor" && typeof msg.path === "string") {
          const relPath = sanitizeRelPath(msg.path);
          const existing = this.simplePeers.get(clientId);
          if (existing) {
            const prevFile = existing.file;
            existing.file = relPath;
            existing.line = Math.max(0, Number(msg.line) || 0);
            existing.col = Math.max(0, Number(msg.col) || 0);
            if (typeof msg.name === "string" && msg.name.trim()) {
              existing.name = msg.name.trim().slice(0, 32);
            }
            if (prevFile && prevFile !== relPath) {
              this.broadcastCursorsForFile(prevFile);
              this.broadcastPeersToUi();
            }
            this.broadcastCursorsForFile(relPath);
          }
          return;
        }

        if (msg.type === "simple_save") {
          void this.flushToDiskAndPocketBase().then(() => {
            if (this.compileTimer) {
              clearTimeout(this.compileTimer);
              this.compileTimer = null;
            }
            void this.compilePreviewNow();
            this.sendToUi(ws, { type: "save_ack" });
          });
          return;
        }

        const nvim = this.nvimClients.get(clientId);
        if (!nvim) return;
        if (msg.type === "clipboard_sync" && typeof msg.text === "string") {
          sendJsonLine(nvim.socket, { type: "clipboard_sync", text: msg.text });
        } else if (msg.type === "set_theme" && typeof msg.theme === "string") {
          sendJsonLine(nvim.socket, { type: "set_theme", theme: msg.theme });
        } else if (msg.type === "jump_to" && typeof msg.path === "string") {
          try {
            const relPath = sanitizeRelPath(msg.path);
            sendJsonLine(nvim.socket, {
              type: "jump_to",
              path: relPath,
              line: Math.max(0, Number(msg.line) || 0),
              col: Math.max(0, Number(msg.col) || 0),
            });
          } catch {
            // ignore invalid path
          }
        }
      } catch {
        // ignore malformed client messages
      }
    });

    ws.on("close", () => {
      this.uiSubs.delete(sub);
      if (clientId && this.simplePeers.has(clientId)) {
        const prev = this.simplePeers.get(clientId)!;
        this.simplePeers.delete(clientId);
        this.broadcastCursorsForFile(prev.file);
        this.broadcastPeersToUi();
      }
      this.checkIdle();
    });
  }

  private sendToUi(ws: WebSocket, data: unknown): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(data));
    }
  }

  private broadcastToUi(data: unknown): void {
    const payload = JSON.stringify(data);
    for (const sub of this.uiSubs) {
      if (sub.ws.readyState === 1) {
        sub.ws.send(payload);
      }
    }
  }

  private broadcastPeersToUi(): void {
    this.broadcastToUi({
      type: "peers_changed",
      peers: this.listPeers(),
    });
  }

  publicDocInfo(access: "edit" | "view") {
    return {
      id: this.docRecord.id,
      title: this.docRecord.title,
      entrypoint: this.docRecord.entrypoint,
      access,
      view_token: this.docRecord.view_token,
      ...(access === "edit" ? { edit_token: this.docRecord.edit_token } : {}),
    };
  }

  listFiles(): FileEntry[] {
    return Array.from(this.filesMeta.values()).sort((a, b) => a.path.localeCompare(b.path));
  }

  listPeers(): PeerInfo[] {
    const byId = new Map<string, PeerInfo>();
    for (const c of this.nvimClients.values()) {
      byId.set(c.clientId, {
        clientId: c.clientId,
        name: c.name,
        color: c.color,
        file: c.file,
        line: c.line,
        col: c.col,
        mode: c.mode,
      });
    }
    for (const p of this.simplePeers.values()) {
      if (!byId.has(p.clientId)) {
        byId.set(p.clientId, p);
      }
    }
    return Array.from(byId.values());
  }

  getPreviewState(): PreviewState {
    return { ...this.preview };
  }

  // --- File Operations ---

  async createTextFile(rawPath: string, initialContent = ""): Promise<FileEntry> {
    const relPath = sanitizeRelPath(rawPath);
    const abs = resolveInsideWorkspace(this.workspaceDir, relPath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });

    let ytext = this.yfiles.get(relPath);
    if (!ytext) {
      ytext = new Y.Text();
      this.ydoc.transact(() => {
        this.yfiles.set(relPath, ytext!);
        if (initialContent) {
          ytext!.insert(0, initialContent);
        }
      }, "server-fs");
      this.attachYTextObserver(relPath, ytext);
    }

    const text = ytext.toString();
    await fsp.writeFile(abs, text, "utf8");
    await this.store.upsertTextFile(this.docId, relPath, text);

    const entry: FileEntry = {
      path: relPath,
      kind: "text",
      size: Buffer.byteLength(text, "utf8"),
    };
    this.filesMeta.set(relPath, entry);
    this.broadcastToUi({ type: "files_changed", files: this.listFiles() });
    this.scheduleCompile();
    this.schedulePersist();
    return entry;
  }

  async uploadBinaryFile(rawPath: string, bytes: Buffer, mimeType: string): Promise<FileEntry> {
    const relPath = sanitizeRelPath(rawPath);
    const abs = resolveInsideWorkspace(this.workspaceDir, relPath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });

    // If user uploaded a text file (e.g. .typ or .bib), treat it as editable text in CRDT!
    if (isTextFilePath(relPath) && !relPath.toLowerCase().endsWith(".svg")) {
      return this.createTextFile(relPath, bytes.toString("utf8"));
    }

    await fsp.writeFile(abs, bytes);
    await this.store.upsertBinaryFile(this.docId, relPath, bytes, path.basename(relPath), mimeType);

    const entry: FileEntry = {
      path: relPath,
      kind: "binary",
      size: bytes.byteLength,
    };
    this.filesMeta.set(relPath, entry);
    this.broadcastToUi({ type: "files_changed", files: this.listFiles() });
    this.scheduleCompile();
    return entry;
  }

  async renameFile(rawOldPath: string, rawNewPath: string): Promise<void> {
    const oldPath = sanitizeRelPath(rawOldPath);
    const newPath = sanitizeRelPath(rawNewPath);
    if (oldPath === newPath) return;

    const meta = this.filesMeta.get(oldPath);
    if (!meta) throw new Error(`File not found: ${oldPath}`);
    if (this.filesMeta.has(newPath)) throw new Error(`Target already exists: ${newPath}`);

    const absOld = resolveInsideWorkspace(this.workspaceDir, oldPath);
    const absNew = resolveInsideWorkspace(this.workspaceDir, newPath);
    await fsp.mkdir(path.dirname(absNew), { recursive: true });
    if (fs.existsSync(absOld)) {
      await fsp.rename(absOld, absNew);
    }

    if (meta.kind === "text") {
      const oldYText = this.yfiles.get(oldPath);
      const content = oldYText ? oldYText.toString() : "";
      const newYText = new Y.Text();
      this.ydoc.transact(() => {
        this.yfiles.delete(oldPath);
        this.yfiles.set(newPath, newYText);
        if (content) newYText.insert(0, content);
      }, "server-fs");
      this.observedFiles.delete(oldPath);
      this.lastText.delete(oldPath);
      this.attachYTextObserver(newPath, newYText);
    }

    await this.store.renameFile(this.docId, oldPath, newPath);
    this.filesMeta.delete(oldPath);
    this.filesMeta.set(newPath, { ...meta, path: newPath });

    if (this.docRecord.entrypoint === oldPath) {
      this.docRecord = await this.store.updateDocument(this.docId, { entrypoint: newPath });
    }

    for (const client of this.nvimClients.values()) {
      if (client.openFiles.has(oldPath)) {
        sendJsonLine(client.socket, { type: "open_file", path: newPath });
      }
    }

    // Update any comments anchored to the renamed file
    let commentsUpdated = false;
    for (const rec of this.commentRecords.values()) {
      if (rec.path === oldPath) {
        try {
          const updated = await this.store.updateComment(rec.id, { path: newPath });
          this.commentRecords.set(updated.id, updated);
          commentsUpdated = true;
        } catch {
          // ignore
        }
      }
    }
    if (commentsUpdated) {
      this.broadcastComments();
    }

    this.broadcastToUi({ type: "files_changed", files: this.listFiles() });
    this.scheduleCompile();
    this.schedulePersist();
  }

  async deleteFile(rawPath: string): Promise<void> {
    const relPath = sanitizeRelPath(rawPath);
    if (relPath === this.docRecord.entrypoint) {
      throw new Error("Cannot delete the document entrypoint file");
    }
    const meta = this.filesMeta.get(relPath);
    if (!meta) return;

    const abs = resolveInsideWorkspace(this.workspaceDir, relPath);
    try {
      await fsp.unlink(abs);
    } catch {
      // ignore
    }

    if (meta.kind === "text") {
      this.ydoc.transact(() => {
        this.yfiles.delete(relPath);
      }, "server-fs");
      this.observedFiles.delete(relPath);
      this.lastText.delete(relPath);
      this.dirtyTextFiles.delete(relPath);
    }

    await this.store.deleteFile(this.docId, relPath);
    this.filesMeta.delete(relPath);

    for (const client of this.nvimClients.values()) {
      if (client.openFiles.has(relPath)) {
        client.openFiles.delete(relPath);
        sendJsonLine(client.socket, { type: "file_deleted", path: relPath });
      }
    }

    this.broadcastToUi({ type: "files_changed", files: this.listFiles() });
    this.scheduleCompile();
    this.schedulePersist();
  }

  openFileInClient(clientId: string, rawPath: string): boolean {
    const relPath = sanitizeRelPath(rawPath);
    const client = this.nvimClients.get(clientId);
    if (!client) return false;
    sendJsonLine(client.socket, { type: "open_file", path: relPath });
    return true;
  }

  // --- Document Comments (Yjs-anchored, persisted in PocketBase) ---

  private resolveCommentRecord(rec: CloverCommentRecord): DocumentComment {
    const replies: CloverCommentReply[] = Array.isArray(rec.replies) ? rec.replies : [];
    const ytext = this.yfiles.get(rec.path);
    let startRow = 0;
    let startCol = 0;
    let endRow = 0;
    let endCol = 0;
    let orphaned = false;

    if (!ytext || !rec.start_rel || !rec.end_rel) {
      orphaned = true;
    } else {
      try {
        const startRel = Y.decodeRelativePosition(new Uint8Array(Buffer.from(rec.start_rel, "base64")));
        const endRel = Y.decodeRelativePosition(new Uint8Array(Buffer.from(rec.end_rel, "base64")));
        const startAbs = Y.createAbsolutePositionFromRelativePosition(startRel, this.ydoc);
        const endAbs = Y.createAbsolutePositionFromRelativePosition(endRel, this.ydoc);
        if (!startAbs || !endAbs) {
          orphaned = true;
        } else {
          const text = ytext.toString();
          const sOff = Math.max(0, Math.min(startAbs.index, text.length));
          const eOff = Math.max(sOff, Math.min(endAbs.index, text.length));
          const sPos = utf16OffsetToNvimPos(text, sOff);
          const ePos = utf16OffsetToNvimPos(text, eOff);
          startRow = sPos.row;
          startCol = sPos.col;
          endRow = ePos.row;
          endCol = ePos.col;
          if (eOff === sOff && (rec.quote || "").trim().length > 0) {
            orphaned = true;
          }
        }
      } catch {
        orphaned = true;
      }
    }

    return {
      id: rec.id,
      path: rec.path,
      quote: rec.quote || "",
      author: rec.author,
      color: rec.color || "#5eead4",
      body: rec.body,
      resolved: Boolean(rec.resolved),
      replies,
      created: rec.created,
      updated: rec.updated,
      startRow,
      startCol,
      endRow,
      endCol,
      orphaned,
    };
  }

  listComments(): DocumentComment[] {
    return Array.from(this.commentRecords.values())
      .map((rec) => this.resolveCommentRecord(rec))
      .sort((a, b) => a.created.localeCompare(b.created));
  }

  private sendCommentsToNvimClient(client: NvimClient, relPath: string): void {
    const resolved = this.listComments().filter((c) => c.path === relPath);
    sendJsonLine(client.socket, {
      type: "comments",
      path: relPath,
      comments: resolved.map((c) => ({
        id: c.id,
        author: c.author,
        color: c.color,
        resolved: c.resolved,
        orphaned: c.orphaned,
        startRow: c.startRow,
        startCol: c.startCol,
        endRow: c.endRow,
        endCol: c.endCol,
      })),
    });
  }

  private broadcastComments(): void {
    const all = this.listComments();
    this.broadcastToUi({ type: "comments_changed", comments: all });
    for (const client of this.nvimClients.values()) {
      for (const relPath of client.openFiles) {
        this.sendCommentsToNvimClient(client, relPath);
      }
    }
  }

  private scheduleCommentsSync(): void {
    if (this.commentRecords.size === 0) return;
    if (this.commentsSyncTimer) clearTimeout(this.commentsSyncTimer);
    this.commentsSyncTimer = setTimeout(() => {
      this.commentsSyncTimer = null;
      this.broadcastComments();
    }, 250);
  }

  async createComment(input: {
    path: string;
    startRow: number;
    startCol: number;
    endRow: number;
    endCol: number;
    author: string;
    color: string;
    body: string;
  }): Promise<DocumentComment> {
    const relPath = sanitizeRelPath(input.path);
    const body = input.body.trim();
    if (!body) throw new Error("Comment body cannot be empty");
    const author = (input.author || "Guest").trim().slice(0, 64) || "Guest";
    const color = (input.color || "#5eead4").trim().slice(0, 32);

    const ytext = this.yfiles.get(relPath);
    if (!ytext) throw new Error(`File not found: ${relPath}`);
    const text = ytext.toString();

    const startOff = nvimPosToUtf16Offset(text, Math.max(0, input.startRow), Math.max(0, input.startCol));
    let endOff = nvimPosToUtf16Offset(text, Math.max(0, input.endRow), Math.max(0, input.endCol));
    if (endOff < startOff) endOff = startOff;

    // If selection is empty, anchor to the entire line so the highlight is visible
    let anchorStart = startOff;
    let anchorEnd = endOff;
    if (anchorEnd === anchorStart && text.length > 0) {
      const lineStart = text.lastIndexOf("\n", Math.max(0, anchorStart - 1)) + 1;
      const nextNl = text.indexOf("\n", anchorStart);
      anchorStart = lineStart;
      anchorEnd = nextNl === -1 ? text.length : nextNl;
    }

    const startRel = Buffer.from(
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(ytext, anchorStart))
    ).toString("base64");
    const endRel = Buffer.from(
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(ytext, anchorEnd))
    ).toString("base64");
    const quote = text.slice(anchorStart, anchorEnd).trim().slice(0, 280);

    const rec = await this.store.createComment({
      document: this.docId,
      path: relPath,
      start_rel: startRel,
      end_rel: endRel,
      quote,
      author,
      color,
      body,
    });
    this.commentRecords.set(rec.id, rec);
    this.broadcastComments();
    return this.resolveCommentRecord(rec);
  }

  async addCommentReply(
    commentId: string,
    input: { author: string; color: string; body: string }
  ): Promise<DocumentComment> {
    const existing = this.commentRecords.get(commentId);
    if (!existing) throw new Error("Comment not found");
    const body = input.body.trim();
    if (!body) throw new Error("Reply cannot be empty");

    const replies: CloverCommentReply[] = Array.isArray(existing.replies) ? [...existing.replies] : [];
    replies.push({
      id: crypto.randomBytes(6).toString("hex"),
      author: (input.author || "Guest").trim().slice(0, 64) || "Guest",
      color: (input.color || "#5eead4").trim().slice(0, 32),
      body,
      createdAt: new Date().toISOString(),
    });

    const updated = await this.store.updateComment(commentId, { replies });
    this.commentRecords.set(updated.id, updated);
    this.broadcastComments();
    return this.resolveCommentRecord(updated);
  }

  async setCommentResolved(commentId: string, resolved: boolean): Promise<DocumentComment> {
    const existing = this.commentRecords.get(commentId);
    if (!existing) throw new Error("Comment not found");
    const updated = await this.store.updateComment(commentId, { resolved: Boolean(resolved) });
    this.commentRecords.set(updated.id, updated);
    this.broadcastComments();
    return this.resolveCommentRecord(updated);
  }

  async deleteComment(commentId: string): Promise<void> {
    const existing = this.commentRecords.get(commentId);
    if (!existing) return;
    await this.store.deleteComment(commentId);
    this.commentRecords.delete(commentId);
    this.broadcastComments();
  }

  // --- Typst Compilation ---

  private scheduleCompile(): void {
    if (this.compileTimer) clearTimeout(this.compileTimer);
    // Give multi-page documents a slightly longer pause so fast typing isn't competing with Typst
    const delayMs = this.preview.pageCount >= 6 ? 800 : 400;
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      void this.compilePreviewNow();
    }, delayMs);
  }

  private async syncDirtyTextToDisk(): Promise<void> {
    for (const relPath of Array.from(this.dirtyTextFiles)) {
      const ytext = this.yfiles.get(relPath);
      if (!ytext) continue;
      const abs = resolveInsideWorkspace(this.workspaceDir, relPath);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, ytext.toString(), "utf8");
    }
  }

  async compilePreviewNow(): Promise<void> {
    if (this.disposed) return;
    if (this.compileRunning) {
      this.compileDirty = true;
      return;
    }

    this.compileRunning = true;
    this.compileDirty = false;
    this.preview.compiling = true;

    try {
      await this.syncDirtyTextToDisk();
      const nextVersion = this.preview.version + 1;
      const stageDir = path.join(this.previewDir, `stage-${nextVersion}`);
      await fsp.mkdir(stageDir, { recursive: true });

      const entryAbs = resolveInsideWorkspace(this.workspaceDir, this.docRecord.entrypoint || "main.typ");
      const outPattern = path.join(stageDir, "page-{0p}.svg");

      const result = await this.runTypst([
        "compile",
        "--jobs",
        "1",
        "--root",
        this.workspaceDir,
        "--font-path",
        this.workspaceDir,
        "--font-path",
        config.fontsDir,
        "--format",
        "svg",
        entryAbs,
        outPattern,
      ]);

      if (result.code === 0) {
        const generated = (await fsp.readdir(stageDir))
          .filter((f) => f.endsWith(".svg"))
          .sort();

        // Compute content hash per page so browsers only re-fetch & decode pages that actually changed
        const pageHashes = await Promise.all(
          generated.map(async (fname) => {
            const buf = await fsp.readFile(path.join(stageDir, fname));
            return crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
          })
        );

        const currentDir = path.join(this.previewDir, "current");
        const oldDir = path.join(this.previewDir, `old-${nextVersion}`);
        if (fs.existsSync(currentDir)) {
          await fsp.rename(currentDir, oldDir);
        }
        await fsp.rename(stageDir, currentDir);
        await fsp.rm(oldDir, { recursive: true, force: true });

        this.preview = {
          version: nextVersion,
          pageCount: generated.length,
          pageHashes,
          diagnostics: null,
          compiling: false,
        };
      } else {
        await fsp.rm(stageDir, { recursive: true, force: true });
        this.preview = {
          ...this.preview,
          diagnostics: result.stderr.trim() || "Typst compilation error",
          compiling: false,
        };
      }
    } catch (err) {
      this.preview = {
        ...this.preview,
        diagnostics: err instanceof Error ? err.message : String(err),
        compiling: false,
      };
    } finally {
      this.compileRunning = false;
      this.broadcastToUi({ type: "preview_updated", preview: this.preview });
      if (this.compileDirty && !this.disposed) {
        void this.compilePreviewNow();
      }
    }
  }

  async getPreviewPageSvg(pageNum: number): Promise<Buffer | null> {
    const currentDir = path.join(this.previewDir, "current");
    if (!fs.existsSync(currentDir)) return null;
    const files = (await fsp.readdir(currentDir)).filter((f) => f.endsWith(".svg")).sort();
    const file = files[pageNum - 1];
    if (!file) return null;
    return fsp.readFile(path.join(currentDir, file));
  }

  async compilePdf(): Promise<Buffer> {
    await this.syncDirtyTextToDisk();
    const entryAbs = resolveInsideWorkspace(this.workspaceDir, this.docRecord.entrypoint || "main.typ");
    const result = await this.runTypst(
      [
        "compile",
        "--root",
        this.workspaceDir,
        "--font-path",
        this.workspaceDir,
        "--font-path",
        config.fontsDir,
        "--format",
        "pdf",
        entryAbs,
        "-",
      ],
      true
    );
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || "Failed to compile PDF");
    }
    return result.stdoutBuf;
  }

  private runTypst(
    args: string[],
    captureBinaryStdout = false
  ): Promise<{ code: number; stderr: string; stdoutBuf: Buffer }> {
    return new Promise((resolve) => {
      const proc = spawn(config.typstBin, args, {
        cwd: this.workspaceDir,
        stdio: ["ignore", captureBinaryStdout ? "pipe" : "ignore", "pipe"],
      });
      // Lower Typst priority so Neovim & PTY I/O always preempt background preview compiles
      if (typeof proc.pid === "number") {
        try {
          os.setPriority(proc.pid, 10);
        } catch {
          // ignore if OS restricts priority adjustment
        }
      }
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      if (captureBinaryStdout && proc.stdout) {
        proc.stdout.on("data", (d: Buffer) => outChunks.push(d));
      }
      if (proc.stderr) {
        proc.stderr.on("data", (d: Buffer) => errChunks.push(d));
      }
      proc.on("error", (err) => {
        resolve({ code: 1, stderr: err.message, stdoutBuf: Buffer.alloc(0) });
      });
      proc.on("close", (code) => {
        resolve({
          code: code ?? 1,
          stderr: Buffer.concat(errChunks).toString("utf8"),
          stdoutBuf: Buffer.concat(outChunks),
        });
      });
    });
  }

  // --- Persistence ---

  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushToDiskAndPocketBase();
    }, 2500);
  }

  async flushToDiskAndPocketBase(): Promise<void> {
    if (this.persistInFlight || this.disposed) return;
    this.persistInFlight = true;
    try {
      const toFlush = Array.from(this.dirtyTextFiles);
      this.dirtyTextFiles.clear();

      for (const relPath of toFlush) {
        const ytext = this.yfiles.get(relPath);
        if (!ytext) continue;
        const text = ytext.toString();
        const abs = resolveInsideWorkspace(this.workspaceDir, relPath);
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        await fsp.writeFile(abs, text, "utf8");
        await this.store.upsertTextFile(this.docId, relPath, text);
      }

      if (toFlush.length > 0) {
        const encoded = Y.encodeStateAsUpdate(this.ydoc);
        await this.store.saveYjsState(this.docId, encoded);
      }
    } catch (err) {
      console.error(`[room ${this.docId}] persist error:`, err);
    } finally {
      this.persistInFlight = false;
    }
  }

  // --- Lifecycle ---

  private cancelIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private checkIdle(): void {
    if (this.nvimClients.size > 0 || this.uiSubs.size > 0) return;
    void this.flushToDiskAndPocketBase();
    this.cancelIdle();
    this.idleTimer = setTimeout(() => {
      this.onIdleExpire?.();
    }, 60_000);
  }

  onIdleExpire?: () => void;

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelIdle();
    if (this.compileTimer) clearTimeout(this.compileTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.commentsSyncTimer) clearTimeout(this.commentsSyncTimer);
    await this.flushToDiskAndPocketBase();

    for (const client of this.nvimClients.values()) {
      client.socket.destroy();
    }
    this.nvimClients.clear();

    if (this.unixServer) {
      await new Promise<void>((resolve) => this.unixServer!.close(() => resolve()));
      this.unixServer = null;
    }
    try {
      await fsp.unlink(this.socketPath);
    } catch {
      // ignore
    }
    this.ydoc.destroy();
  }
}

export class RoomManager {
  private rooms = new Map<string, DocumentRoom>();

  constructor(private store: PocketBaseStore) {}

  async getOrOpen(doc: CloverDocumentRecord): Promise<DocumentRoom> {
    let room = this.rooms.get(doc.id);
    if (!room) {
      const createdRoom = new DocumentRoom(doc, this.store);
      room = createdRoom;
      createdRoom.onIdleExpire = () => {
        if (this.rooms.get(doc.id) === createdRoom) {
          this.rooms.delete(doc.id);
          void createdRoom.dispose();
        }
      };
      this.rooms.set(doc.id, room);
    } else {
      room.docRecord = doc;
    }
    await room.ready();
    return room;
  }

  async closeRoom(docId: string): Promise<void> {
    const room = this.rooms.get(docId);
    if (room) {
      this.rooms.delete(docId);
      await room.dispose();
    }
  }

  async disposeAll(): Promise<void> {
    const list = Array.from(this.rooms.values());
    this.rooms.clear();
    await Promise.all(list.map((r) => r.dispose()));
  }
}
