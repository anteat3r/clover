-- Clover Neovim configuration: minimal, Typst-focused, CRDT-synced, Tinymist LSP + live autocomplete

vim.g.mapleader = " "
vim.g.maplocalleader = " "

local opt = vim.opt
opt.termguicolors = true
opt.number = true
opt.signcolumn = "yes"
opt.mouse = "a"
opt.wrap = true
opt.linebreak = true
opt.breakindent = true
opt.expandtab = true
opt.shiftwidth = 2
opt.tabstop = 2
opt.softtabstop = 2
opt.ignorecase = true
opt.smartcase = true
opt.incsearch = true
opt.hlsearch = true
opt.scrolloff = 5
opt.updatetime = 200
opt.ttimeout = true
opt.ttimeoutlen = 10
opt.synmaxcol = 400
opt.redrawtime = 500
opt.clipboard = "unnamedplus"
opt.completeopt = { "menu", "menuone", "noinsert", "popup" }
opt.pumheight = 12
opt.swapfile = false
opt.backup = false
opt.writebackup = false
opt.undofile = false
opt.laststatus = 2
opt.showmode = true
opt.splitright = true
opt.splitbelow = true
opt.shell = "/bin/false"
opt.keywordprg = ""
opt.secure = true

-- Apply initial Clover / Catppuccin theme
local ok_themes, themes = pcall(require, "clover_themes")
if ok_themes then
  themes.apply(vim.env.CLOVER_THEME or "catppuccin-mocha")
end

-- Register .typ filetype
vim.filetype.add({
  extension = {
    typ = "typst",
  },
})

-- Restrict opening files outside the workspace directory
local workspace = vim.env.CLOVER_WORKSPACE
local real_ws = (workspace and workspace ~= "") and (vim.uv.fs_realpath(workspace) or workspace) or vim.fn.getcwd()
if workspace and workspace ~= "" then
  vim.cmd.cd(real_ws)

  vim.api.nvim_create_autocmd({ "BufReadPre", "BufNewFile" }, {
    callback = function(args)
      local name = vim.api.nvim_buf_get_name(args.buf)
      if name == "" then
        return
      end
      local abs = vim.fn.fnamemodify(name, ":p")
      if not vim.startswith(abs, real_ws .. "/") and abs ~= real_ws then
        vim.schedule(function()
          vim.notify("Clover: access outside the document workspace is disabled", vim.log.levels.WARN)
          if vim.api.nvim_buf_is_valid(args.buf) then
            pcall(vim.api.nvim_buf_delete, args.buf, { force = true })
          end
        end)
      end
    end,
  })
end

-- Disable interactive shell/terminal escape commands inside Clover
for _, cmd in ipairs({ "terminal", "term", "shell", "sh" }) do
  pcall(vim.api.nvim_create_user_command, cmd, function()
    vim.notify("Clover: shell commands are disabled", vim.log.levels.WARN)
  end, { nargs = "*" })
end

-- Ergonomic completion popup navigation
vim.keymap.set("i", "<Tab>", function()
  return vim.fn.pumvisible() == 1 and "<C-n>" or "<Tab>"
end, { expr = true, silent = true })

vim.keymap.set("i", "<S-Tab>", function()
  return vim.fn.pumvisible() == 1 and "<C-p>" or "<S-Tab>"
end, { expr = true, silent = true })

vim.keymap.set("i", "<CR>", function()
  if vim.fn.pumvisible() == 1 and vim.fn.complete_info({ "selected" }).selected ~= -1 then
    return "<C-y>"
  end
  return "<CR>"
end, { expr = true, silent = true })

-- Helpful LSP keymaps + native Neovim 0.12 live autocomplete
vim.api.nvim_create_autocmd("LspAttach", {
  callback = function(ev)
    local opts = { buffer = ev.buf, silent = true }
    local client = vim.lsp.get_client_by_id(ev.data.client_id)

    vim.bo[ev.buf].omnifunc = "v:lua.vim.lsp.omnifunc"

    -- Enable native auto-triggered LSP completion as you type
    if vim.lsp.completion and client and client:supports_method("textDocument/completion") then
      vim.lsp.completion.enable(true, client.id, ev.buf, { autotrigger = true })
    end

    -- When tinymist provides async semantic tokens, switch from full regex syntax
    -- to ultra-lightweight `typst_raw` (only `...` and ```...```, which tinymist emits as plain text)
    if client and client:supports_method("textDocument/semanticTokens/full") then
      vim.bo[ev.buf].syntax = "typst_raw"
    end

    vim.keymap.set("n", "K", function()
      vim.lsp.buf.hover({ border = "rounded" })
    end, opts)
    vim.keymap.set("n", "gd", vim.lsp.buf.definition, opts)
    vim.keymap.set("n", "gr", vim.lsp.buf.references, opts)
    vim.keymap.set("n", "<leader>rn", vim.lsp.buf.rename, opts)
    vim.keymap.set("n", "<leader>ca", vim.lsp.buf.code_action, opts)
    vim.keymap.set("n", "<leader>f", function()
      vim.lsp.buf.format({ async = true })
    end, opts)
    vim.keymap.set("n", "[d", function()
      vim.diagnostic.jump({ count = -1, float = true })
    end, opts)
    vim.keymap.set("n", "]d", function()
      vim.diagnostic.jump({ count = 1, float = true })
    end, opts)
    vim.keymap.set("n", "<leader>d", function()
      vim.diagnostic.open_float({ border = "rounded" })
    end, opts)
    vim.keymap.set("i", "<C-Space>", function()
      if vim.lsp.completion and vim.lsp.completion.get then
        vim.lsp.completion.get()
      else
        vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<C-x><C-o>", true, false, true), "n", false)
      end
    end, opts)
  end,
})

vim.diagnostic.config({
  virtual_text = { prefix = "●", spacing = 2 },
  signs = true,
  underline = true,
  update_in_insert = false,
  severity_sort = true,
})

-- Attach tinymist directly via vim.lsp.start() so it works even on `buftype = "acwrite"` buffers
-- (Neovim's vim.lsp.enable() skips non-empty buftype buffers!)
local function attach_tinymist(bufnr)
  if vim.fn.executable("tinymist") ~= 1 then
    return
  end
  if not vim.api.nvim_buf_is_valid(bufnr) then
    return
  end
  local ft = vim.bo[bufnr].filetype
  local name = vim.api.nvim_buf_get_name(bufnr)
  if ft ~= "typst" and not name:match("%.typ$") then
    return
  end
  if ft ~= "typst" then
    vim.bo[bufnr].filetype = "typst"
  end

  -- Avoid duplicate attachment
  local existing = vim.lsp.get_clients({ bufnr = bufnr, name = "tinymist" })
  if #existing > 0 then
    return
  end

  local font_paths = { real_ws }
  local global_fonts = vim.env.CLOVER_FONTS_DIR
  if global_fonts and global_fonts ~= "" then
    table.insert(font_paths, global_fonts)
  end

  vim.lsp.start({
    name = "tinymist",
    cmd = { "tinymist", "lsp" },
    root_dir = real_ws,
    settings = {
      formatterMode = "typstyle",
      exportPdf = "never",
      fontPaths = font_paths,
    },
  }, {
    bufnr = bufnr,
    reuse_client = function(client, cfg)
      return client.name == cfg.name and client.config.root_dir == cfg.root_dir
    end,
  })
end

vim.api.nvim_create_autocmd({ "FileType", "BufEnter", "BufReadPost" }, {
  pattern = { "typst", "*.typ" },
  callback = function(ev)
    attach_tinymist(ev.buf)
  end,
})

-- Ergonomic window navigation & clean mode exit
vim.keymap.set("n", "<leader>w", "<C-w>", { desc = "Window commands (browser-safe Ctrl-w)" })
vim.keymap.set({ "i", "v", "s", "x" }, "<Esc>", "<Esc>", { noremap = true, desc = "Exit mode cleanly" })
vim.keymap.set("n", "<Esc>", "<cmd>nohlsearch<CR>", { silent = true })

-- Load Clover realtime CRDT collaboration + side-channel clipboard bridge
local ok_collab, collab = pcall(require, "clover_collab")
if ok_collab then
  collab.setup()
end

-- Attach tinymist on initial startup buffer as well
vim.schedule(function()
  attach_tinymist(vim.api.nvim_get_current_buf())
end)
