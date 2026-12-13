local M = {}

local uv = vim.uv or vim.loop
local ns_cursors = vim.api.nvim_create_namespace("clover_cursors")
local ns_comments = vim.api.nvim_create_namespace("clover_comments")

local state = {
  pipe = nil,
  connected = false,
  read_buf = "",
  workspace = nil,
  client_id = nil,
  user_name = "Guest",
  user_color = "#5eead4",
  attached_bufs = {}, -- bufnr -> rel_path
  applying_remote = {}, -- bufnr -> boolean
  pending_queue = {},
  hl_cache = {},
  -- Side-channel clipboard cache (avoids blocking PTY stream with OSC 52)
  clipboard_lines = { "" },
  clipboard_regtype = "v",
  -- Cursor throttle
  cursor_timer = nil,
  last_cursor_key = "",
}

local function normalize_rel_path(bufnr)
  if not state.workspace then
    return nil
  end
  local name = vim.api.nvim_buf_get_name(bufnr)
  if name == "" then
    return nil
  end
  local abs = vim.fn.fnamemodify(name, ":p")
  local prefix = state.workspace .. "/"
  if not vim.startswith(abs, prefix) then
    return nil
  end
  return abs:sub(#prefix + 1)
end

local function send_msg(tbl)
  local ok, line = pcall(vim.json.encode, tbl)
  if not ok then
    return
  end
  local payload = line .. "\n"
  if state.connected and state.pipe and not state.pipe:is_closing() then
    pcall(function()
      state.pipe:write(payload)
    end)
  else
    table.insert(state.pending_queue, payload)
  end
end

local function flush_pending()
  if not state.connected or not state.pipe or state.pipe:is_closing() then
    return
  end
  for _, payload in ipairs(state.pending_queue) do
    pcall(function()
      state.pipe:write(payload)
    end)
  end
  state.pending_queue = {}
end

local function find_buf_by_rel(rel_path)
  for bufnr, p in pairs(state.attached_bufs) do
    if p == rel_path and vim.api.nvim_buf_is_valid(bufnr) then
      return bufnr
    end
  end
  return nil
end

local function ensure_peer_hl(peer)
  local safe_id = tostring(peer.clientId):gsub("[^%w_]", "_")
  local cursor_hl = "CloverPeerCursor_" .. safe_id
  local label_hl = "CloverPeerLabel_" .. safe_id
  local color = peer.color or "#5eead4"
  if state.hl_cache[safe_id] ~= color then
    vim.api.nvim_set_hl(0, cursor_hl, { bg = color, fg = "#0d1117", bold = true })
    vim.api.nvim_set_hl(0, label_hl, { bg = color, fg = "#0d1117", italic = true })
    state.hl_cache[safe_id] = color
  end
  return cursor_hl, label_hl
end

local function ensure_comment_hl()
  vim.api.nvim_set_hl(0, "CloverCommentHighlight", { bg = "#3b3526", underline = true })
  vim.api.nvim_set_hl(0, "CloverCommentSign", { fg = "#facc15", bold = true })
end

local function utf8_char_len(line_text, col0)
  if col0 >= #line_text then
    return 0
  end
  local byte_val = string.byte(line_text, col0 + 1)
  if not byte_val then
    return 0
  end
  if byte_val >= 240 then
    return 4
  elseif byte_val >= 224 then
    return 3
  elseif byte_val >= 192 then
    return 2
  end
  return 1
end

local function render_comments(rel_path, comments)
  local bufnr = find_buf_by_rel(rel_path)
  if not bufnr then
    return
  end
  ensure_comment_hl()
  vim.api.nvim_buf_clear_namespace(bufnr, ns_comments, 0, -1)
  local line_count = vim.api.nvim_buf_line_count(bufnr)
  if line_count == 0 then
    return
  end

  for _, c in ipairs(comments or {}) do
    if not c.resolved and not c.orphaned then
      local sr = math.max(0, math.min(tonumber(c.startRow) or 0, line_count - 1))
      local er = math.max(sr, math.min(tonumber(c.endRow) or sr, line_count - 1))
      local sline = vim.api.nvim_buf_get_lines(bufnr, sr, sr + 1, false)[1] or ""
      local eline = vim.api.nvim_buf_get_lines(bufnr, er, er + 1, false)[1] or ""
      local sc = math.max(0, math.min(tonumber(c.startCol) or 0, #sline))
      local ec = math.max(0, math.min(tonumber(c.endCol) or 0, #eline))
      if er == sr and ec <= sc then
        sc = 0
        ec = #eline
      end
      pcall(vim.api.nvim_buf_set_extmark, bufnr, ns_comments, sr, sc, {
        end_row = er,
        end_col = ec,
        hl_group = "CloverCommentHighlight",
        sign_text = "▎",
        sign_hl_group = "CloverCommentSign",
        priority = 120,
      })
    end
  end
end

function M.start_comment(visual)
  local bufnr = vim.api.nvim_get_current_buf()
  local rel = state.attached_bufs[bufnr]
  if not rel then
    vim.notify("Clover: open a document file to add a comment", vim.log.levels.WARN)
    return
  end

  local line_count = vim.api.nvim_buf_line_count(bufnr)
  if line_count == 0 then
    return
  end

  local sr, sc, er, ec
  if visual then
    local mode = vim.fn.mode()
    local p1 = vim.fn.getpos("v")
    local p2 = vim.fn.getpos(".")
    local r1, c1 = p1[2] - 1, p1[3] - 1
    local r2, c2 = p2[2] - 1, p2[3] - 1
    if r1 > r2 or (r1 == r2 and c1 > c2) then
      r1, r2 = r2, r1
      c1, c2 = c2, c1
    end
    sr = math.max(0, math.min(r1, line_count - 1))
    er = math.max(sr, math.min(r2, line_count - 1))
    local sline = vim.api.nvim_buf_get_lines(bufnr, sr, sr + 1, false)[1] or ""
    local eline = vim.api.nvim_buf_get_lines(bufnr, er, er + 1, false)[1] or ""
    if mode == "V" then
      sc = 0
      ec = #eline
    else
      sc = math.max(0, math.min(c1, #sline))
      local c2_clamped = math.max(0, math.min(c2, #eline))
      ec = math.min(c2_clamped + utf8_char_len(eline, c2_clamped), #eline)
    end
    local esc = vim.api.nvim_replace_termcodes("<Esc>", true, false, true)
    vim.api.nvim_feedkeys(esc, "nx", false)
  else
    local pos = vim.api.nvim_win_get_cursor(0)
    sr = math.max(0, math.min(pos[1] - 1, line_count - 1))
    er = sr
    local line_text = vim.api.nvim_buf_get_lines(bufnr, sr, sr + 1, false)[1] or ""
    sc = 0
    ec = #line_text
  end

  send_msg({
    type = "comment_start",
    path = rel,
    startRow = sr,
    startCol = sc,
    endRow = er,
    endCol = ec,
  })
end

local function render_cursors(rel_path, peers)
  local bufnr = find_buf_by_rel(rel_path)
  if not bufnr then
    return
  end
  vim.api.nvim_buf_clear_namespace(bufnr, ns_cursors, 0, -1)
  local line_count = vim.api.nvim_buf_line_count(bufnr)
  if line_count == 0 then
    return
  end

  for _, peer in ipairs(peers or {}) do
    if peer.clientId ~= state.client_id then
      local row = math.max(0, math.min(tonumber(peer.line) or 0, line_count - 1))
      local line_text = vim.api.nvim_buf_get_lines(bufnr, row, row + 1, false)[1] or ""
      local col = math.max(0, math.min(tonumber(peer.col) or 0, #line_text))
      local cursor_hl, label_hl = ensure_peer_hl(peer)
      local label = " " .. (peer.name or "Peer") .. " "

      if col < #line_text then
        local byte_val = string.byte(line_text, col + 1)
        local char_len = 1
        if byte_val >= 240 then
          char_len = 4
        elseif byte_val >= 224 then
          char_len = 3
        elseif byte_val >= 192 then
          char_len = 2
        end
        local end_col = math.min(col + char_len, #line_text)
        pcall(vim.api.nvim_buf_set_extmark, bufnr, ns_cursors, row, col, {
          end_row = row,
          end_col = end_col,
          hl_group = cursor_hl,
          priority = 200,
        })
        pcall(vim.api.nvim_buf_set_extmark, bufnr, ns_cursors, row, end_col, {
          virt_text = { { label, label_hl } },
          virt_text_pos = "inline",
          priority = 201,
        })
      else
        pcall(vim.api.nvim_buf_set_extmark, bufnr, ns_cursors, row, #line_text, {
          virt_text = {
            { " ", cursor_hl },
            { label, label_hl },
          },
          virt_text_pos = "inline",
          priority = 200,
        })
      end
    end
  end
end

local function apply_snapshot(rel_path, content)
  local bufnr = find_buf_by_rel(rel_path)
  if not bufnr then
    return
  end
  local lines = vim.split(content or "", "\n", { plain = true })
  state.applying_remote[bufnr] = true
  local ok, err = pcall(function()
    local view = vim.fn.winsaveview()
    vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
    vim.bo[bufnr].modified = false
    if vim.api.nvim_get_current_buf() == bufnr then
      pcall(vim.fn.winrestview, view)
    end
  end)
  state.applying_remote[bufnr] = false
  if not ok then
    vim.notify("Clover snapshot error: " .. tostring(err), vim.log.levels.ERROR)
  end
end

local function apply_remote_edits(rel_path, edits)
  local bufnr = find_buf_by_rel(rel_path)
  if not bufnr then
    return
  end
  state.applying_remote[bufnr] = true
  local ok = pcall(function()
    for _, e in ipairs(edits or {}) do
      local lines = vim.split(e.text or "", "\n", { plain = true })
      local line_count = vim.api.nvim_buf_line_count(bufnr)
      local sr = math.max(0, math.min(e.startRow, line_count - 1))
      local er = math.max(sr, math.min(e.endRow, line_count - 1))
      local sline = vim.api.nvim_buf_get_lines(bufnr, sr, sr + 1, false)[1] or ""
      local eline = vim.api.nvim_buf_get_lines(bufnr, er, er + 1, false)[1] or ""
      local sc = math.max(0, math.min(e.startCol, #sline))
      local ec = math.max(0, math.min(e.endCol, #eline))
      vim.api.nvim_buf_set_text(bufnr, sr, sc, er, ec, lines)
    end
  end)
  state.applying_remote[bufnr] = false
  if not ok then
    send_msg({ type = "open", path = rel_path })
  end
end

local function handle_message(msg)
  if not msg or type(msg) ~= "table" then
    return
  end
  if msg.type == "snapshot" then
    apply_snapshot(msg.path, msg.content)
  elseif msg.type == "remote_edits" then
    apply_remote_edits(msg.path, msg.edits)
  elseif msg.type == "cursors" then
    render_cursors(msg.path, msg.peers)
  elseif msg.type == "comments" then
    render_comments(msg.path, msg.comments)
  elseif msg.type == "open_file" and msg.path then
    local target = state.workspace .. "/" .. msg.path
    vim.cmd.edit(vim.fn.fnameescape(target))
  elseif msg.type == "jump_to" and msg.path then
    local target = state.workspace .. "/" .. msg.path
    local cur_buf = vim.api.nvim_get_current_buf()
    if state.attached_bufs[cur_buf] ~= msg.path then
      vim.cmd.edit(vim.fn.fnameescape(target))
    end
    vim.schedule(function()
      local b = vim.api.nvim_get_current_buf()
      local lc = math.max(1, vim.api.nvim_buf_line_count(b))
      local row1 = math.max(1, math.min((tonumber(msg.line) or 0) + 1, lc))
      local ltxt = vim.api.nvim_buf_get_lines(b, row1 - 1, row1, false)[1] or ""
      local col0 = math.max(0, math.min(tonumber(msg.col) or 0, math.max(0, #ltxt - 1)))
      pcall(vim.api.nvim_win_set_cursor, 0, { row1, col0 })
      pcall(vim.cmd, "normal! zz")
    end)
  elseif msg.type == "save_ack" and msg.path then
    local bufnr = find_buf_by_rel(msg.path)
    if bufnr then
      vim.bo[bufnr].modified = false
    end
  elseif msg.type == "file_deleted" and msg.path then
    local bufnr = find_buf_by_rel(msg.path)
    if bufnr then
      vim.notify("Clover: file deleted: " .. msg.path, vim.log.levels.INFO)
      pcall(vim.api.nvim_buf_delete, bufnr, { force = true })
    end
  elseif msg.type == "clipboard_sync" and type(msg.text) == "string" then
    state.clipboard_lines = vim.split(msg.text, "\n", { plain = true })
    state.clipboard_regtype = "v"
  elseif msg.type == "set_theme" and type(msg.theme) == "string" then
    local ok_t, themes = pcall(require, "clover_themes")
    if ok_t then
      themes.apply(msg.theme)
      state.hl_cache = {}
      ensure_comment_hl()
    end
  end
end

local function send_cursor_now(bufnr)
  if not vim.api.nvim_buf_is_valid(bufnr) then
    return
  end
  local rel = state.attached_bufs[bufnr]
  if not rel then
    return
  end
  if vim.api.nvim_get_current_buf() ~= bufnr then
    return
  end
  local pos = vim.api.nvim_win_get_cursor(0)
  local mode = vim.api.nvim_get_mode().mode
  local key = rel .. ":" .. pos[1] .. ":" .. pos[2] .. ":" .. mode
  if key == state.last_cursor_key then
    return
  end
  state.last_cursor_key = key
  send_msg({
    type = "cursor",
    path = rel,
    line = pos[1] - 1,
    col = pos[2],
    mode = mode,
  })
end

local function schedule_cursor(bufnr)
  if not state.cursor_timer then
    state.cursor_timer = uv.new_timer()
  end
  state.cursor_timer:stop()
  state.cursor_timer:start(60, 0, function()
    vim.schedule(function()
      send_cursor_now(bufnr)
    end)
  end)
end

local function attach_buffer(bufnr)
  if state.attached_bufs[bufnr] then
    return
  end
  local rel = normalize_rel_path(bufnr)
  if not rel then
    return
  end

  state.attached_bufs[bufnr] = rel
  vim.bo[bufnr].buftype = "acwrite"
  vim.bo[bufnr].swapfile = false

  vim.api.nvim_buf_attach(bufnr, false, {
    on_lines = function(_, b, _, firstline, lastline, new_lastline)
      if state.applying_remote[b] then
        return
      end
      local r = state.attached_bufs[b]
      if not r then
        return
      end
      local new_lines = vim.api.nvim_buf_get_lines(b, firstline, new_lastline, false)
      send_msg({
        type = "edit",
        path = r,
        firstLine = firstline,
        oldEndLine = lastline,
        newLines = new_lines,
      })
    end,
    on_detach = function(_, b)
      state.attached_bufs[b] = nil
      state.applying_remote[b] = nil
    end,
  })

  send_msg({ type = "open", path = rel })
  vim.schedule(function()
    if vim.api.nvim_buf_is_valid(bufnr) then
      send_cursor_now(bufnr)
    end
  end)
end

local function connect_socket(sock_path)
  local pipe = uv.new_pipe(false)
  state.pipe = pipe

  pipe:connect(sock_path, function(err)
    if err then
      vim.schedule(function()
        vim.defer_fn(function()
          connect_socket(sock_path)
        end, 500)
      end)
      return
    end

    state.connected = true
    vim.schedule(function()
      send_msg({
        type = "hello",
        clientId = state.client_id,
        name = state.user_name,
        color = state.user_color,
      })
      flush_pending()

      local cur = vim.api.nvim_get_current_buf()
      if state.attached_bufs[cur] then
        send_msg({ type = "open", path = state.attached_bufs[cur] })
      else
        attach_buffer(cur)
      end
    end)

    pipe:read_start(function(rerr, chunk)
      if rerr or not chunk then
        state.connected = false
        if not pipe:is_closing() then
          pipe:close()
        end
        vim.schedule(function()
          vim.defer_fn(function()
            connect_socket(sock_path)
          end, 1000)
        end)
        return
      end

      state.read_buf = state.read_buf .. chunk
      while true do
        local nl = state.read_buf:find("\n", 1, true)
        if not nl then
          break
        end
        local line = state.read_buf:sub(1, nl - 1)
        state.read_buf = state.read_buf:sub(nl + 1)
        if line ~= "" then
          vim.schedule(function()
            local ok, msg = pcall(vim.json.decode, line)
            if ok then
              handle_message(msg)
            end
          end)
        end
      end
    end)
  end)
end

local function setup_clipboard()
  local function copy_fn(lines, regtype)
    state.clipboard_lines = lines
    state.clipboard_regtype = regtype or "v"
    send_msg({
      type = "clipboard_set",
      text = table.concat(lines, "\n"),
    })
  end

  local function paste_fn()
    return { state.clipboard_lines, state.clipboard_regtype }
  end

  vim.g.clipboard = {
    name = "CloverClipboard",
    copy = {
      ["+"] = copy_fn,
      ["*"] = copy_fn,
    },
    paste = {
      ["+"] = paste_fn,
      ["*"] = paste_fn,
    },
  }
end

function M.setup()
  local sock = vim.env.CLOVER_SOCKET
  local ws = vim.env.CLOVER_WORKSPACE
  if not sock or sock == "" or not ws or ws == "" then
    return
  end

  state.workspace = uv.fs_realpath(ws) or ws
  state.client_id = vim.env.CLOVER_CLIENT_ID or tostring(vim.fn.getpid())
  state.user_name = vim.env.CLOVER_USER_NAME or "Guest"
  state.user_color = vim.env.CLOVER_USER_COLOR or "#5eead4"

  setup_clipboard()

  local group = vim.api.nvim_create_augroup("CloverCollab", { clear = true })

  vim.api.nvim_create_autocmd({ "BufReadPost", "BufNewFile", "BufEnter" }, {
    group = group,
    callback = function(ev)
      attach_buffer(ev.buf)
    end,
  })

  vim.api.nvim_create_autocmd({ "CursorMoved", "CursorMovedI", "ModeChanged" }, {
    group = group,
    callback = function(ev)
      schedule_cursor(ev.buf)
    end,
  })

  vim.api.nvim_create_autocmd("BufWriteCmd", {
    group = group,
    callback = function(ev)
      local rel = state.attached_bufs[ev.buf]
      if rel then
        send_msg({ type = "save", path = rel })
        vim.bo[ev.buf].modified = false
      end
    end,
  })

  vim.keymap.set("x", "<leader>c", function()
    M.start_comment(true)
  end, { desc = "Clover: comment on selection" })

  vim.keymap.set("n", "<leader>cm", function()
    M.start_comment(false)
  end, { desc = "Clover: comment on current line" })

  connect_socket(sock)
end

return M
