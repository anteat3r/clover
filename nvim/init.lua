-- Clover Neovim configuration: minimal, Typst-focused, CRDT-synced, LSP-ready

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
opt.clipboard = "unnamedplus"
opt.completeopt = { "menu", "menuone", "noselect" }
opt.swapfile = false
opt.backup = false
opt.writebackup = false
opt.undofile = false
opt.laststatus = 2
opt.showmode = true
opt.splitright = true
opt.splitbelow = true
opt.shell = "/bin/false"
opt.secure = true

-- Use OSC 52 clipboard so yanks/pastes work cleanly in xterm.js over HTTPS
local ok_osc52, osc52 = pcall(require, "vim.ui.clipboard.osc52")
if ok_osc52 then
  vim.g.clipboard = {
    name = "OSC 52",
    copy = {
      ["+"] = osc52.copy("+"),
      ["*"] = osc52.copy("*"),
    },
    paste = {
      ["+"] = osc52.paste("+"),
      ["*"] = osc52.paste("*"),
    },
  }
end

-- Clean dark colorscheme tuned for Clover
vim.cmd.colorscheme("habamax")
vim.api.nvim_set_hl(0, "Normal", { bg = "#111518", fg = "#e6edf3" })
vim.api.nvim_set_hl(0, "NormalFloat", { bg = "#181e23", fg = "#e6edf3" })
vim.api.nvim_set_hl(0, "FloatBorder", { bg = "#181e23", fg = "#2f3b45" })
vim.api.nvim_set_hl(0, "SignColumn", { bg = "#111518" })
vim.api.nvim_set_hl(0, "LineNr", { fg = "#52606d", bg = "#111518" })
vim.api.nvim_set_hl(0, "CursorLineNr", { fg = "#5eead4", bold = true, bg = "#111518" })
vim.api.nvim_set_hl(0, "StatusLine", { bg = "#182026", fg = "#cbd5e1" })
vim.api.nvim_set_hl(0, "StatusLineNC", { bg = "#14191d", fg = "#64748b" })
vim.api.nvim_set_hl(0, "Pmenu", { bg = "#1a2229", fg = "#e2e8f0" })
vim.api.nvim_set_hl(0, "PmenuSel", { bg = "#1f3a3d", fg = "#5eead4", bold = true })

-- Register .typ filetype
vim.filetype.add({
  extension = {
    typ = "typst",
  },
})

-- Restrict opening files outside the workspace directory
local workspace = vim.env.CLOVER_WORKSPACE
if workspace and workspace ~= "" then
  local real_ws = vim.uv.fs_realpath(workspace) or workspace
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

-- Helpful LSP keymaps
vim.api.nvim_create_autocmd("LspAttach", {
  callback = function(ev)
    local opts = { buffer = ev.buf, silent = true }
    vim.bo[ev.buf].omnifunc = "v:lua.vim.lsp.omnifunc"
    vim.keymap.set("n", "K", vim.lsp.buf.hover, opts)
    vim.keymap.set("n", "gd", vim.lsp.buf.definition, opts)
    vim.keymap.set("n", "gr", vim.lsp.buf.references, opts)
    vim.keymap.set("n", "<leader>rn", vim.lsp.buf.rename, opts)
    vim.keymap.set("n", "<leader>ca", vim.lsp.buf.code_action, opts)
    vim.keymap.set("n", "<leader>f", function()
      vim.lsp.buf.format({ async = true })
    end, opts)
    vim.keymap.set("n", "[d", vim.diagnostic.goto_prev, opts)
    vim.keymap.set("n", "]d", vim.diagnostic.goto_next, opts)
    vim.keymap.set("n", "<leader>d", vim.diagnostic.open_float, opts)
    vim.keymap.set("i", "<C-Space>", "<C-x><C-o>", opts)
  end,
})

vim.diagnostic.config({
  virtual_text = { prefix = "●", spacing = 2 },
  signs = true,
  underline = true,
  update_in_insert = false,
  severity_sort = true,
})

-- Configure tinymist Typst LSP if available
if vim.fn.executable("tinymist") == 1 then
  local root_dir = (workspace and workspace ~= "") and (vim.uv.fs_realpath(workspace) or workspace) or vim.fn.getcwd()
  if vim.lsp.config and vim.lsp.enable then
    vim.lsp.config("tinymist", {
      cmd = { "tinymist" },
      filetypes = { "typst" },
      root_dir = root_dir,
      settings = {
        formatterMode = "typstyle",
        exportPdf = "never",
      },
    })
    vim.lsp.enable("tinymist")
  else
    vim.api.nvim_create_autocmd("FileType", {
      pattern = "typst",
      callback = function()
        vim.lsp.start({
          name = "tinymist",
          cmd = { "tinymist" },
          root_dir = root_dir,
          settings = {
            formatterMode = "typstyle",
            exportPdf = "never",
          },
        })
      end,
    })
  end
end

-- Ergonomic window navigation alternatives for browsers that intercept Ctrl+w
vim.keymap.set("n", "<leader>w", "<C-w>", { desc = "Window commands (browser-safe Ctrl-w)" })
vim.keymap.set({ "i", "v", "s", "x" }, "<Esc>", "<Esc>", { noremap = true, desc = "Exit mode cleanly" })
vim.keymap.set("n", "<Esc>", "<cmd>nohlsearch<CR>", { silent = true })

-- Load Clover realtime CRDT collaboration bridge
local ok_collab, collab = pcall(require, "clover_collab")
if ok_collab then
  collab.setup()
end
