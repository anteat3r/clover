# Clover

Collaborative Typst web studio powered by **real Neovim**, **Tinymist (Typst LSP)**, **Yjs CRDT multi-cursor sync**, and **PocketBase**—packaged as a single self-hosted Docker container.

## Features
- **Simple link-sharing model:** Create an account only to create and manage documents. Every document gets two permanent links usable by anyone without signing in:
  - **Edit link (`/d/<token>`)**: Full collaborative Neovim (`xterm.js` WebGL), multi-user colored cursors, Typst LSP (`tinymist`), file & image sidebar, and live Typst SVG preview + PDF download.
  - **View link (`/v/<token>`)**: Clean live-updating rendered Typst view + PDF download.
- **Per-document filesystem:** Create `.typ`/`.bib` files, organize into folders, and drag-and-drop images/assets (`#image("...")`).
- **PWA-ready:** Install Clover as a browser app (Chrome/Edge/Brave) so `Ctrl+w`, `Ctrl+t`, and `Ctrl+n` pass straight through to Neovim.

## Quick Start (Docker)

```bash
docker compose up -d --build
```

Clover will be available on `http://localhost:3000`. All PocketBase data, CRDT snapshots, and uploaded files are persisted in the `clover_data` volume (`/data`).

### Recommended Reverse Proxy (Caddy — automatic HTTPS + WebSockets)

```caddyfile
clover.yourdomain.com {
    reverse_proxy localhost:3000
}
```

Serving over HTTPS enables OSC 52 clipboard syncing (`"+y` / `"+p`) and PWA installation.

## PocketBase Admin Dashboard & Authorizing Neovim Users

Neovim PTY access is locked by default (`users.nvim_enabled = false`) so strangers on public edit links only run the browser-side Simple editor.

To authorize trusted accounts for Neovim:

1. Tunnel PocketBase's localhost-only port from your server via SSH:
   ```bash
   ssh -L 8090:127.0.0.1:8090 user@your-server
   ```
2. Open **`http://127.0.0.1:8090/_/`** in your local browser.
3. Log in with `PB_ADMIN_EMAIL` (default `admin@clover.local`) and your password (if you didn't set `PB_ADMIN_PASSWORD`, read the auto-generated one with `docker exec clover cat /data/.pb_admin_password`).
4. Open **Collections → `users`**, select a user, toggle **`nvim_enabled`** on, and click **Save**.

## Gemini Typst Helper (Bring Your Own Key)

Click **✦ Typst AI** in the editor top bar (or **✦ Explain / Fix with Gemini** on any Typst compiler error) and paste your own [Google AI Studio](https://aistudio.google.com/apikey) API key and preferred model ID. The key is stored only in your browser's `localStorage` and requests stream directly to Google's API—Clover's server never sees or stores anyone's key.

## Neovim Keybindings Inside Clover
- `<Space>w` — Browser-safe alias for `<C-w>` (window commands)
- `K` — Tinymist LSP hover documentation
- `gd` / `gr` — Go to definition / references
- `<Space>f` — Format Typst buffer (`typstyle`)
- `[d` / `]d` / `<Space>d` — Navigate & inspect diagnostics
- `<C-Space>` (Insert mode) — LSP completion menu
- `:w` — Immediate flush & snapshot save to PocketBase

## Architecture
- **PocketBase (`127.0.0.1:8090`, internal):** Users, auth, documents, permanent share tokens, file metadata, uploaded assets, and CRDT state snapshots.
- **Clover Server (`0.0.0.0:3000`):** Express + WebSockets (`TCP_NODELAY`), Yjs CRDT rooms, per-user Neovim PTYs (`node-pty`) communicating over a local Unix socket (`nvim/lua/clover_collab.lua`), and debounced Typst SVG/PDF compilation.
- **Web Frontend (`web/`):** React + Vite + `@xterm/xterm` (WebGL) + live SVG preview + drag-and-drop file tree.
