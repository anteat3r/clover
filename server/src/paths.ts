import path from "node:path";

const TEXT_EXTENSIONS = new Set([
  ".typ",
  ".bib",
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".toml",
  ".yaml",
  ".yml",
  ".xml",
  ".csl",
  ".tex",
  ".sty",
  ".cls",
  ".svg",
]);

/**
 * Normalizes and validates a document-relative POSIX path.
 * Throws if the path attempts traversal, uses invalid characters, or targets hidden internals.
 */
export function sanitizeRelPath(rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw new Error("Invalid file path");
  }
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!normalized || normalized.length > 400) {
    throw new Error("Invalid file path length");
  }
  if (/[\0-\x1f\x7f]/.test(normalized)) {
    throw new Error("File path contains control characters");
  }

  const segments = normalized.split("/");
  const clean: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`Invalid path segment: "${seg}"`);
    }
    if (seg === ".git" || seg === ".clover") {
      throw new Error(`Reserved path segment: "${seg}"`);
    }
    clean.push(seg);
  }
  return clean.join("/");
}

/**
 * Resolves a validated relative path strictly within workspaceDir.
 */
export function resolveInsideWorkspace(workspaceDir: string, relPath: string): string {
  const safeRel = sanitizeRelPath(relPath);
  const absWs = path.resolve(workspaceDir);
  const resolved = path.resolve(absWs, safeRel);
  if (resolved !== absWs && !resolved.startsWith(absWs + path.sep)) {
    throw new Error("Path escapes workspace directory");
  }
  return resolved;
}

export function isTextFilePath(relPath: string): boolean {
  const ext = path.extname(relPath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}
