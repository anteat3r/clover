import type { ITheme } from "@xterm/xterm";

export interface EditorThemeOption {
  id: string;
  label: string;
  bg: string;
  footerBg: string;
  footerText: string;
  xterm: ITheme;
}

export const EDITOR_THEMES: EditorThemeOption[] = [
  {
    id: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    bg: "#1e1e2e",
    footerBg: "#181825",
    footerText: "#a6adc8",
    xterm: {
      background: "#1e1e2e",
      foreground: "#cdd6f4",
      cursor: "#f5e0dc",
      cursorAccent: "#1e1e2e",
      selectionBackground: "#585b70",
      black: "#45475a",
      red: "#f38ba8",
      green: "#a6e3a1",
      yellow: "#f9e2af",
      blue: "#89b4fa",
      magenta: "#f5c2e7",
      cyan: "#94e2d5",
      white: "#bac2de",
      brightBlack: "#585b70",
      brightRed: "#f38ba8",
      brightGreen: "#a6e3a1",
      brightYellow: "#f9e2af",
      brightBlue: "#89b4fa",
      brightMagenta: "#f5c2e7",
      brightCyan: "#94e2d5",
      brightWhite: "#a6adc8",
    },
  },
  {
    id: "catppuccin-macchiato",
    label: "Catppuccin Macchiato",
    bg: "#24273a",
    footerBg: "#1e2030",
    footerText: "#a5adcb",
    xterm: {
      background: "#24273a",
      foreground: "#cad3f5",
      cursor: "#f4dbd6",
      cursorAccent: "#24273a",
      selectionBackground: "#5b6078",
      black: "#494d64",
      red: "#ed8796",
      green: "#a6da95",
      yellow: "#eed49f",
      blue: "#8aadf4",
      magenta: "#f5bde6",
      cyan: "#8bd5ca",
      white: "#b8c0e0",
      brightBlack: "#5b6078",
      brightRed: "#ed8796",
      brightGreen: "#a6da95",
      brightYellow: "#eed49f",
      brightBlue: "#8aadf4",
      brightMagenta: "#f5bde6",
      brightCyan: "#8bd5ca",
      brightWhite: "#a5adcb",
    },
  },
  {
    id: "catppuccin-frappe",
    label: "Catppuccin Frappé",
    bg: "#303446",
    footerBg: "#292c3c",
    footerText: "#a5adce",
    xterm: {
      background: "#303446",
      foreground: "#c6d0f5",
      cursor: "#f2d5cf",
      cursorAccent: "#303446",
      selectionBackground: "#626880",
      black: "#51576d",
      red: "#e78284",
      green: "#a6d189",
      yellow: "#e5c890",
      blue: "#8caaee",
      magenta: "#f4b8e4",
      cyan: "#81c8be",
      white: "#b5bfe2",
      brightBlack: "#626880",
      brightRed: "#e78284",
      brightGreen: "#a6d189",
      brightYellow: "#e5c890",
      brightBlue: "#8caaee",
      brightMagenta: "#f4b8e4",
      brightCyan: "#81c8be",
      brightWhite: "#a5adce",
    },
  },
  {
    id: "catppuccin-latte",
    label: "Catppuccin Latte",
    bg: "#eff1f5",
    footerBg: "#e6e9ef",
    footerText: "#5c5f77",
    xterm: {
      background: "#eff1f5",
      foreground: "#4c4f69",
      cursor: "#dc8a78",
      cursorAccent: "#eff1f5",
      selectionBackground: "#acb0be",
      black: "#5c5f77",
      red: "#d20f39",
      green: "#40a02b",
      yellow: "#df8e1d",
      blue: "#1e66f5",
      magenta: "#ea76cb",
      cyan: "#179299",
      white: "#acb0be",
      brightBlack: "#6c6f85",
      brightRed: "#d20f39",
      brightGreen: "#40a02b",
      brightYellow: "#df8e1d",
      brightBlue: "#1e66f5",
      brightMagenta: "#ea76cb",
      brightCyan: "#179299",
      brightWhite: "#bcc0cc",
    },
  },
  {
    id: "clover-dark",
    label: "Clover Dark",
    bg: "#111518",
    footerBg: "#13191f",
    footerText: "#8b9bb0",
    xterm: {
      background: "#111518",
      foreground: "#e6edf3",
      cursor: "#5eead4",
      cursorAccent: "#111518",
      selectionBackground: "rgba(94, 234, 212, 0.25)",
    },
  },
];

const THEME_KEY = "clover_editor_theme";
const FONT_SIZE_KEY = "clover_editor_font_size";

export function getThemeById(id: string): EditorThemeOption {
  return EDITOR_THEMES.find((t) => t.id === id) || EDITOR_THEMES[0];
}

export function loadSavedTheme(): string {
  return localStorage.getItem(THEME_KEY) || "catppuccin-mocha";
}

export function saveTheme(id: string): void {
  localStorage.setItem(THEME_KEY, id);
}

export function loadSavedFontSize(): number {
  const raw = parseInt(localStorage.getItem(FONT_SIZE_KEY) || "14", 10);
  if (!Number.isFinite(raw)) return 14;
  return Math.max(10, Math.min(26, raw));
}

export function saveFontSize(size: number): void {
  localStorage.setItem(FONT_SIZE_KEY, String(size));
}
