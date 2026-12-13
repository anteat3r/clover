import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import express from "express";
import multer from "multer";
import { WebSocketServer, type WebSocket } from "ws";
import pty from "node-pty";
import { config, ensureRuntimeDirs } from "./config.js";
import { PocketBaseStore, type CloverUser } from "./pb.js";
import { RoomManager } from "./room.js";
import { sanitizeRelPath, resolveInsideWorkspace } from "./paths.js";

const PEER_COLORS = [
  "#5eead4",
  "#f472b6",
  "#60a5fa",
  "#facc15",
  "#c084fc",
  "#fb923c",
  "#4ade80",
  "#f87171",
];

function pickColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PEER_COLORS[h % PEER_COLORS.length];
}

function extractBearer(req: express.Request): string {
  const header = req.headers.authorization || "";
  if (header.toLowerCase().startsWith("bearer ")) {
    return header.slice(7).trim();
  }
  return "";
}

async function main() {
  ensureRuntimeDirs();

  const store = new PocketBaseStore();
  console.log(`[clover] connecting to PocketBase at ${config.pocketbaseUrl}...`);
  await store.connectWithRetry();
  console.log("[clover] connected to PocketBase.");

  const rooms = new RoomManager(store);

  const app = express();
  app.use(express.json({ limit: "2mb" }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxFileSizeBytes },
  });

  // Auth middleware for account-only routes (document creation & dashboard)
  async function requireUser(
    req: express.Request,
    res: express.Response
  ): Promise<CloverUser | null> {
    const token = extractBearer(req);
    const user = await store.verifyUserToken(token);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    return user;
  }

  // --- Health ---
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // --- Auth (Account only needed to create/manage documents) ---
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, password, name } = req.body || {};
      if (!email || !password || String(password).length < 8) {
        res.status(400).json({ error: "Valid email and password (min 8 chars) required" });
        return;
      }
      const result = await store.registerUser(String(email).trim(), String(password), String(name || ""));
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.response?.message || err?.message || "Registration failed" });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        res.status(400).json({ error: "Email and password required" });
        return;
      }
      const result = await store.loginUser(String(email).trim(), String(password));
      res.json(result);
    } catch (err: any) {
      res.status(401).json({ error: err?.response?.message || "Invalid email or password" });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    res.json({ user });
  });

  // --- Owner Document Management ---
  app.get("/api/documents", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const docs = await store.listUserDocuments(user.id);
    res.json({ documents: docs });
  });

  app.post("/api/documents", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const title = String(req.body?.title || "Untitled Document");
      const doc = await store.createDocument(user.id, title);
      res.status(201).json({ document: doc });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Could not create document" });
    }
  });

  app.patch("/api/documents/:id", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const existing = await store.getDocumentById(req.params.id);
    if (!existing || existing.owner !== user.id) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const updated = await store.updateDocument(existing.id, {
      title: req.body?.title,
      entrypoint: req.body?.entrypoint,
      rotateEdit: Boolean(req.body?.rotateEdit),
      rotateView: Boolean(req.body?.rotateView),
    });
    res.json({ document: updated });
  });

  app.delete("/api/documents/:id", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const existing = await store.getDocumentById(req.params.id);
    if (!existing || existing.owner !== user.id) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    await rooms.closeRoom(existing.id);
    await store.deleteDocument(existing.id);
    await fsp.rm(path.join(config.dataDir, "workspaces", existing.id), { recursive: true, force: true });
    await fsp.rm(path.join(config.dataDir, "previews", existing.id), { recursive: true, force: true });
    res.json({ ok: true });
  });

  // --- Link-based Document Access (No Account Needed!) ---
  app.get("/api/doc/:token", async (req, res) => {
    const found = await store.getDocumentByToken(req.params.token);
    if (!found) {
      res.status(404).json({ error: "Document link not found" });
      return;
    }
    const room = await rooms.getOrOpen(found.doc);
    res.json({
      document: room.publicDocInfo(found.access),
      files: room.listFiles(),
      peers: room.listPeers(),
      preview: room.getPreviewState(),
      comments: room.listComments(),
    });
  });

  app.get("/api/doc/:token/preview/:page", async (req, res) => {
    const found = await store.getDocumentByToken(req.params.token);
    if (!found) {
      res.status(404).send("Not found");
      return;
    }
    const pageNum = parseInt(req.params.page, 10);
    if (!Number.isFinite(pageNum) || pageNum < 1) {
      res.status(400).send("Invalid page");
      return;
    }
    const room = await rooms.getOrOpen(found.doc);
    const svg = await room.getPreviewPageSvg(pageNum);
    if (!svg) {
      res.status(404).send("Page not found");
      return;
    }
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    const reqHash = typeof req.query.h === "string" ? req.query.h : "";
    const curHash = room.getPreviewState().pageHashes[pageNum - 1];
    if (reqHash && reqHash === curHash) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      res.setHeader("Cache-Control", "no-store");
    }
    res.send(svg);
  });

  app.get("/api/doc/:token/pdf", async (req, res) => {
    const found = await store.getDocumentByToken(req.params.token);
    if (!found) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    try {
      const room = await rooms.getOrOpen(found.doc);
      const pdf = await room.compilePdf();
      const safeFilename = (found.doc.title || "document").replace(/[^a-zA-Z0-9._-]+/g, "_") + ".pdf";
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
      res.send(pdf);
    } catch (err: any) {
      res.status(422).json({ error: err?.message || "PDF compilation failed" });
    }
  });

  app.get("/api/doc/:token/file", async (req, res) => {
    const found = await store.getDocumentByToken(req.params.token);
    if (!found) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    try {
      const rel = sanitizeRelPath(String(req.query.path || ""));
      const room = await rooms.getOrOpen(found.doc);
      const abs = resolveInsideWorkspace(room.workspaceDir, rel);
      if (!fs.existsSync(abs)) {
        res.status(404).json({ error: "File not found" });
        return;
      }
      res.sendFile(abs);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Invalid path" });
    }
  });

  // --- Edit-Link-Only File Mutations ---
  async function requireEditRoom(req: express.Request, res: express.Response) {
    const found = await store.getDocumentByToken(String(req.params.token || ""));
    if (!found) {
      res.status(404).json({ error: "Document link not found" });
      return null;
    }
    if (found.access !== "edit") {
      res.status(403).json({ error: "View-only link cannot modify files" });
      return null;
    }
    return rooms.getOrOpen(found.doc);
  }

  app.post("/api/doc/:token/files/text", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const rel = sanitizeRelPath(String(req.body?.path || ""));
      const content = typeof req.body?.content === "string" ? req.body.content : "";
      const file = await room.createTextFile(rel, content);
      res.status(201).json({ file });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to create file" });
    }
  });

  app.post("/api/doc/:token/files/upload", upload.single("file"), async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const uploaded = req.file;
      if (!uploaded) {
        res.status(400).json({ error: "No file provided" });
        return;
      }
      const dir = typeof req.body?.dir === "string" ? req.body.dir.trim().replace(/^\/+|\/+$/g, "") : "";
      const targetPath = typeof req.body?.path === "string" && req.body.path.trim()
        ? req.body.path.trim()
        : dir
          ? `${dir}/${uploaded.originalname}`
          : uploaded.originalname;

      const file = await room.uploadBinaryFile(targetPath, uploaded.buffer, uploaded.mimetype);
      res.status(201).json({ file });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Upload failed" });
    }
  });

  app.post("/api/doc/:token/files/rename", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      await room.renameFile(String(req.body?.oldPath || ""), String(req.body?.newPath || ""));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Rename failed" });
    }
  });

  app.delete("/api/doc/:token/files", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      await room.deleteFile(String(req.query.path || ""));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Delete failed" });
    }
  });

  app.post("/api/doc/:token/open", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!user.nvim_enabled) {
      res.status(403).json({ error: "Neovim access is not enabled for this account" });
      return;
    }
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const ok = room.openFileInClient(String(req.body?.clientId || ""), String(req.body?.path || ""));
      res.json({ ok });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Could not open file" });
    }
  });

  // --- Edit-Link-Only Comment Mutations (View links can only read via GET /api/doc/:token & /ws/doc) ---
  app.post("/api/doc/:token/comments", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const comment = await room.createComment({
        path: String(req.body?.path || ""),
        startRow: Number(req.body?.startRow) || 0,
        startCol: Number(req.body?.startCol) || 0,
        endRow: Number(req.body?.endRow) || 0,
        endCol: Number(req.body?.endCol) || 0,
        author: String(req.body?.author || "Guest"),
        color: String(req.body?.color || "#5eead4"),
        body: String(req.body?.body || ""),
      });
      res.status(201).json({ comment });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to create comment" });
    }
  });

  app.post("/api/doc/:token/comments/:commentId/replies", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const comment = await room.addCommentReply(String(req.params.commentId || ""), {
        author: String(req.body?.author || "Guest"),
        color: String(req.body?.color || "#5eead4"),
        body: String(req.body?.body || ""),
      });
      res.status(201).json({ comment });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to add reply" });
    }
  });

  app.patch("/api/doc/:token/comments/:commentId", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      const comment = await room.setCommentResolved(
        String(req.params.commentId || ""),
        Boolean(req.body?.resolved)
      );
      res.json({ comment });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to update comment" });
    }
  });

  app.delete("/api/doc/:token/comments/:commentId", async (req, res) => {
    const room = await requireEditRoom(req, res);
    if (!room) return;
    try {
      await room.deleteComment(String(req.params.commentId || ""));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to delete comment" });
    }
  });

  // --- Static Frontend (SPA) ---
  if (fs.existsSync(config.webDistDir)) {
    app.use(express.static(config.webDistDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(config.webDistDir, "index.html"));
    });
  }

  // --- HTTP + WebSocket Server ---
  const server = http.createServer(app);
  server.on("connection", (socket) => {
    socket.setNoDelay(true);
  });

  const docWss = new WebSocketServer({ noServer: true });
  const ptyWss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
      socket.setNoDelay(true);
    }
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (url.pathname === "/ws/doc") {
      const token = url.searchParams.get("token") || "";
      const clientId = url.searchParams.get("clientId") || undefined;
      const found = await store.getDocumentByToken(token);
      if (!found) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      const room = await rooms.getOrOpen(found.doc);
      docWss.handleUpgrade(req, socket, head, (ws) => {
        room.addUiSubscriber(ws, found.access, clientId);
      });
      return;
    }

    if (url.pathname === "/ws/pty") {
      const token = url.searchParams.get("token") || "";
      const authToken = url.searchParams.get("authToken") || "";
      const [found, authedUser] = await Promise.all([
        store.getDocumentByToken(token),
        store.verifyUserToken(authToken),
      ]);
      if (!found || found.access !== "edit") {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!authedUser || !authedUser.nvim_enabled) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }

      const room = await rooms.getOrOpen(found.doc);
      const clientId = (url.searchParams.get("clientId") || crypto.randomBytes(6).toString("hex")).slice(0, 32);
      const userName = (url.searchParams.get("name") || `Guest-${clientId.slice(0, 4)}`).slice(0, 28);
      const userColor = url.searchParams.get("color") || pickColor(clientId);
      const themeName = (url.searchParams.get("theme") || "catppuccin-mocha").slice(0, 32);
      const cols = Math.max(20, Math.min(300, parseInt(url.searchParams.get("cols") || "100", 10) || 100));
      const rows = Math.max(10, Math.min(120, parseInt(url.searchParams.get("rows") || "35", 10) || 35));

      ptyWss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        const entryAbs = resolveInsideWorkspace(room.workspaceDir, room.docRecord.entrypoint || "main.typ");
        const initLua = path.join(config.nvimConfigDir, "init.lua");
        const nvimArgs = ["--cmd", `set rtp^=${config.nvimConfigDir}`, "-u", initLua, entryAbs];

        const ptyProc = pty.spawn(config.nvimBin, nvimArgs, {
          name: "xterm-256color",
          cols,
          rows,
          cwd: room.workspaceDir,
          env: {
            ...process.env,
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
            NVIM_NOTTYFAST: "1",
            CLOVER_SOCKET: room.socketPath,
            CLOVER_WORKSPACE: room.workspaceDir,
            CLOVER_FONTS_DIR: config.fontsDir,
            CLOVER_CLIENT_ID: clientId,
            CLOVER_USER_NAME: userName,
            CLOVER_USER_COLOR: userColor,
            CLOVER_THEME: themeName,
          },
        });

        ptyProc.onData((data) => {
          if (ws.readyState === 1) {
            ws.send(data);
          }
        });

        const keepalive = setInterval(() => {
          if (ws.readyState === 1) {
            ws.ping();
          }
        }, 15_000);

        ptyProc.onExit(() => {
          clearInterval(keepalive);
          if (ws.readyState === 1) {
            ws.close(1000, "Neovim exited");
          }
        });

        ws.on("message", (raw) => {
          const str = raw.toString("utf8");
          try {
            const msg = JSON.parse(str);
            if (msg.type === "input" && typeof msg.data === "string") {
              ptyProc.write(msg.data);
            } else if (msg.type === "resize") {
              const c = Math.max(20, Math.min(300, Number(msg.cols) || 80));
              const r = Math.max(10, Math.min(120, Number(msg.rows) || 24));
              ptyProc.resize(c, r);
            }
          } catch {
            // Raw keystroke fallback
            ptyProc.write(str);
          }
        });

        ws.on("close", () => {
          clearInterval(keepalive);
          try {
            ptyProc.kill();
          } catch {
            // ignore
          }
        });
      });
      return;
    }

    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
  });

  const shutdown = async () => {
    console.log("[clover] shutting down...");
    await rooms.disposeAll();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.listen(config.port, "0.0.0.0", () => {
    console.log(`[clover] listening on http://0.0.0.0:${config.port}`);
  });
}

main().catch((err) => {
  console.error("[clover] fatal startup error:", err);
  process.exit(1);
});
