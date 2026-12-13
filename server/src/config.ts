import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function resolveExisting(envVal: string | undefined, candidates: string[]): string {
  if (envVal) return path.resolve(envVal);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(REPO_ROOT, "data"));

export const config = {
  port: parseInt(process.env.PORT || "3000", 10),
  pocketbaseUrl: (process.env.POCKETBASE_URL || "http://127.0.0.1:8090").replace(/\/$/, ""),
  pbAdminEmail: process.env.PB_ADMIN_EMAIL || "admin@clover.local",
  pbAdminPassword: process.env.PB_ADMIN_PASSWORD || "clover-admin-secret-change-me",
  dataDir: DATA_DIR,
  fontsDir: path.resolve(process.env.FONTS_DIR || path.join(DATA_DIR, "fonts")),
  socketDir: path.resolve(process.env.CLOVER_SOCKET_DIR || path.join(os.tmpdir(), "clover-sockets")),
  nvimConfigDir: resolveExisting(process.env.NVIM_CONFIG_DIR, [
    "/app/nvim",
    path.join(REPO_ROOT, "nvim"),
  ]),
  webDistDir: resolveExisting(process.env.WEB_DIST_DIR, [
    "/app/web/dist",
    path.join(REPO_ROOT, "web/dist"),
  ]),
  nvimBin: process.env.NVIM_BIN || "nvim",
  typstBin: process.env.TYPST_BIN || "typst",
  maxFileSizeBytes: 20 * 1024 * 1024, // 20 MB per file
};

export function ensureRuntimeDirs() {
  fs.mkdirSync(path.join(config.dataDir, "workspaces"), { recursive: true });
  fs.mkdirSync(path.join(config.dataDir, "previews"), { recursive: true });
  fs.mkdirSync(config.fontsDir, { recursive: true });
  fs.mkdirSync(config.socketDir, { recursive: true });
}
