-- Built-in Neovim color palettes matching Clover web terminal themes
-- Includes Catppuccin (Mocha, Macchiato, Frappe, Latte) and Clover Dark

local M = {}

local PALETTES = {
  ["catppuccin-mocha"] = {
    bg_mode = "dark",
    base = "#1e1e2e",
    mantle = "#181825",
    crust = "#11111b",
    surface0 = "#313244",
    surface1 = "#45475a",
    surface2 = "#585b70",
    overlay0 = "#6c7086",
    overlay1 = "#7f849c",
    subtext0 = "#a6adc8",
    text = "#cdd6f4",
    rosewater = "#f5e0dc",
    mauve = "#cba6f7",
    red = "#f38ba8",
    peach = "#fab387",
    yellow = "#f9e2af",
    green = "#a6e3a1",
    teal = "#94e2d5",
    sky = "#89dceb",
    blue = "#89b4fa",
    lavender = "#b4befe",
  },
  ["catppuccin-macchiato"] = {
    bg_mode = "dark",
    base = "#24273a",
    mantle = "#1e2030",
    crust = "#181926",
    surface0 = "#363a4f",
    surface1 = "#494d64",
    surface2 = "#5b6078",
    overlay0 = "#6e738d",
    overlay1 = "#8087a2",
    subtext0 = "#a5adcb",
    text = "#cad3f5",
    rosewater = "#f4dbd6",
    mauve = "#c6a0f6",
    red = "#ed8796",
    peach = "#f5a97f",
    yellow = "#eed49f",
    green = "#a6da95",
    teal = "#8bd5ca",
    sky = "#91d7e3",
    blue = "#8aadf4",
    lavender = "#b7bdf8",
  },
  ["catppuccin-frappe"] = {
    bg_mode = "dark",
    base = "#303446",
    mantle = "#292c3c",
    crust = "#232634",
    surface0 = "#414559",
    surface1 = "#51576d",
    surface2 = "#626880",
    overlay0 = "#737994",
    overlay1 = "#838ba7",
    subtext0 = "#a5adce",
    text = "#c6d0f5",
    rosewater = "#f2d5cf",
    mauve = "#ca9ee6",
    red = "#e78284",
    peach = "#ef9f76",
    yellow = "#e5c890",
    green = "#a6d189",
    teal = "#81c8be",
    sky = "#99d1db",
    blue = "#8caaee",
    lavender = "#babbf1",
  },
  ["catppuccin-latte"] = {
    bg_mode = "light",
    base = "#eff1f5",
    mantle = "#e6e9ef",
    crust = "#dce0e8",
    surface0 = "#ccd0da",
    surface1 = "#bcc0cc",
    surface2 = "#acb0be",
    overlay0 = "#9ca0b0",
    overlay1 = "#8c8fa1",
    subtext0 = "#6c6f85",
    text = "#4c4f69",
    rosewater = "#dc8a78",
    mauve = "#8839ef",
    red = "#d20f39",
    peach = "#fe640b",
    yellow = "#df8e1d",
    green = "#40a02b",
    teal = "#179299",
    sky = "#04a5e5",
    blue = "#1e66f5",
    lavender = "#7287fd",
  },
  ["clover-dark"] = {
    bg_mode = "dark",
    base = "#111518",
    mantle = "#151c23",
    crust = "#0c1014",
    surface0 = "#1f2933",
    surface1 = "#2d3a46",
    surface2 = "#3e4e5c",
    overlay0 = "#52606d",
    overlay1 = "#6b7c8c",
    subtext0 = "#9aa8b8",
    text = "#e6edf3",
    rosewater = "#fda4af",
    mauve = "#c084fc",
    red = "#f87171",
    peach = "#fb923c",
    yellow = "#facc15",
    green = "#4ade80",
    teal = "#5eead4",
    sky = "#38bdf8",
    blue = "#60a5fa",
    lavender = "#a5b4fc",
  },
}

function M.apply(name)
  local p = PALETTES[name] or PALETTES["catppuccin-mocha"]
  vim.o.background = p.bg_mode
  vim.cmd("highlight clear")
  if vim.fn.exists("syntax_on") == 1 then
    vim.cmd("syntax reset")
  end

  local hl = function(group, spec)
    vim.api.nvim_set_hl(0, group, spec)
  end

  -- Editor chrome
  hl("Normal", { fg = p.text, bg = p.base })
  hl("NormalNC", { fg = p.text, bg = p.base })
  hl("NormalFloat", { fg = p.text, bg = p.mantle })
  hl("FloatBorder", { fg = p.blue, bg = p.mantle })
  hl("FloatTitle", { fg = p.lavender, bg = p.mantle, bold = true })
  hl("CursorLine", { bg = p.surface0 })
  hl("CursorColumn", { bg = p.surface0 })
  hl("Visual", { bg = p.surface1, bold = true })
  hl("Search", { fg = p.base, bg = p.yellow })
  hl("IncSearch", { fg = p.base, bg = p.peach, bold = true })
  hl("CurSearch", { fg = p.base, bg = p.peach, bold = true })
  hl("MatchParen", { fg = p.peach, bg = p.surface1, bold = true })

  hl("SignColumn", { fg = p.surface1, bg = p.base })
  hl("LineNr", { fg = p.overlay0, bg = p.base })
  hl("CursorLineNr", { fg = p.lavender, bg = p.base, bold = true })
  hl("EndOfBuffer", { fg = p.base })
  hl("NonText", { fg = p.overlay0 })
  hl("VertSplit", { fg = p.crust })
  hl("WinSeparator", { fg = p.surface0 })

  hl("StatusLine", { fg = p.text, bg = p.mantle })
  hl("StatusLineNC", { fg = p.overlay0, bg = p.crust })
  hl("TabLine", { fg = p.overlay1, bg = p.mantle })
  hl("TabLineSel", { fg = p.base, bg = p.mauve, bold = true })
  hl("TabLineFill", { bg = p.crust })

  -- Completion popup menu
  hl("Pmenu", { fg = p.text, bg = p.mantle })
  hl("PmenuSel", { fg = p.base, bg = p.blue, bold = true })
  hl("PmenuSbar", { bg = p.surface0 })
  hl("PmenuThumb", { bg = p.overlay0 })
  hl("PmenuKind", { fg = p.mauve, bg = p.mantle })
  hl("PmenuExtra", { fg = p.subtext0, bg = p.mantle })

  -- Messages & prompts
  hl("ErrorMsg", { fg = p.red, bold = true })
  hl("WarningMsg", { fg = p.yellow, bold = true })
  hl("ModeMsg", { fg = p.teal, bold = true })
  hl("MoreMsg", { fg = p.blue })
  hl("Question", { fg = p.blue })
  hl("Directory", { fg = p.blue, bold = true })

  -- Diagnostics
  hl("DiagnosticError", { fg = p.red })
  hl("DiagnosticWarn", { fg = p.yellow })
  hl("DiagnosticInfo", { fg = p.sky })
  hl("DiagnosticHint", { fg = p.teal })
  hl("DiagnosticUnderlineError", { undercurl = true, sp = p.red })
  hl("DiagnosticUnderlineWarn", { undercurl = true, sp = p.yellow })
  hl("DiagnosticUnderlineInfo", { undercurl = true, sp = p.sky })
  hl("DiagnosticUnderlineHint", { undercurl = true, sp = p.teal })

  -- Standard & Typst syntax groups
  hl("Comment", { fg = p.overlay1, italic = true })
  hl("Title", { fg = p.blue, bold = true })
  hl("String", { fg = p.green })
  hl("Character", { fg = p.teal })
  hl("Number", { fg = p.peach })
  hl("Boolean", { fg = p.peach })
  hl("Constant", { fg = p.peach })
  hl("Identifier", { fg = p.lavender })
  hl("Function", { fg = p.blue })
  hl("Statement", { fg = p.mauve })
  hl("Keyword", { fg = p.mauve, bold = true })
  hl("Operator", { fg = p.sky })
  hl("PreProc", { fg = p.teal })
  hl("Type", { fg = p.yellow })
  hl("Special", { fg = p.peach })
  hl("Delimiter", { fg = p.subtext0 })
  hl("Bold", { bold = true })
  hl("Italic", { italic = true })
  hl("Underlined", { underline = true })

  -- Typst specific accents
  hl("typstHeading", { fg = p.mauve, bold = true })
  hl("typstMath", { fg = p.peach })
  hl("typstKeyword", { fg = p.mauve, bold = true })
  hl("typstFunction", { fg = p.blue })
  hl("typstString", { fg = p.green })
  hl("typstRawBlock", { fg = p.green })
  hl("typstRawInline", { fg = p.green })
  hl("typstLabel", { fg = p.yellow })
  hl("typstRef", { fg = p.sky })
  hl("typstListMarker", { fg = p.teal, bold = true })
  hl("typstBold", { fg = p.rosewater, bold = true })
  hl("typstItalic", { fg = p.rosewater, italic = true })

  -- LSP semantic tokens (exact tinymist v0.15 tokenTypes & tokenModifiers!)
  hl("@lsp.type.heading", { fg = p.mauve, bold = true })
  hl("@lsp.type.raw", { fg = p.teal })
  hl("@lsp.type.link", { fg = p.sky, underline = true })
  hl("@lsp.type.label", { fg = p.yellow })
  hl("@lsp.type.ref", { fg = p.sky })
  hl("@lsp.type.function", { fg = p.blue })
  hl("@lsp.type.keyword", { fg = p.mauve, bold = true })
  hl("@lsp.type.string", { fg = p.green })
  hl("@lsp.type.number", { fg = p.peach })
  hl("@lsp.type.bool", { fg = p.peach })
  hl("@lsp.type.comment", { fg = p.overlay1, italic = true })
  hl("@lsp.type.operator", { fg = p.sky })
  hl("@lsp.type.punct", { fg = p.subtext0 })
  hl("@lsp.type.delim", { fg = p.teal, bold = true })
  hl("@lsp.type.marker", { fg = p.teal, bold = true })
  hl("@lsp.type.term", { fg = p.lavender, bold = true })
  hl("@lsp.type.escape", { fg = p.rosewater })
  hl("@lsp.type.decorator", { fg = p.yellow })
  hl("@lsp.type.type", { fg = p.yellow })
  hl("@lsp.type.namespace", { fg = p.lavender })
  hl("@lsp.type.pol", { fg = p.lavender })
  hl("@lsp.type.error", { fg = p.red, bold = true })

  -- tinymist emits strong (*bold*), emph (_italic_), and math ($...$) as MODIFIERS!
  hl("@lsp.mod.strong", { fg = p.red, bold = true })
  hl("@lsp.typemod.text.strong", { fg = p.red, bold = true })
  hl("@lsp.typemod.punct.strong", { fg = p.overlay1, bold = true })

  hl("@lsp.mod.emph", { fg = p.yellow, italic = true })
  hl("@lsp.typemod.text.emph", { fg = p.yellow, italic = true })
  hl("@lsp.typemod.punct.emph", { fg = p.overlay1, italic = true })

  hl("@lsp.mod.math", { fg = p.peach })
  hl("@lsp.typemod.text.math", { fg = p.peach })
  hl("@lsp.typemod.pol.math", { fg = p.peach })
  hl("@lsp.typemod.operator.math", { fg = p.sky })
  hl("@lsp.typemod.delim.math", { fg = p.teal, bold = true })
  hl("@lsp.typemod.function.math", { fg = p.blue })
  hl("@lsp.typemod.number.math", { fg = p.peach })
  hl("@lsp.typemod.string.math", { fg = p.green })
end

return M
