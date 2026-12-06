export interface ChatMessage {
  id: string;
  role: "user" | "model";
  text: string;
}

export const GEMINI_PRESET_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { id: "gemini-3.7-flash", label: "Gemini 3.7 Flash" },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
];

const API_KEY_STORAGE = "clover_gemini_api_key";
const MODEL_STORAGE = "clover_gemini_model";

export function loadGeminiApiKey(): string {
  return localStorage.getItem(API_KEY_STORAGE) || "";
}

export function saveGeminiApiKey(key: string): void {
  const clean = key.trim();
  if (clean) localStorage.setItem(API_KEY_STORAGE, clean);
  else localStorage.removeItem(API_KEY_STORAGE);
}

export function loadGeminiModel(): string {
  return localStorage.getItem(MODEL_STORAGE) || GEMINI_PRESET_MODELS[0].id;
}

export function saveGeminiModel(model: string): void {
  const clean = model.trim();
  if (clean) localStorage.setItem(MODEL_STORAGE, clean);
}

const TYPST_SYSTEM_INSTRUCTION = `You are a concise Typst 0.15 syntax, layout, styling, and math assistant embedded inside the Clover editor.
Rules:
- Focus strictly on Typst syntax, #set/#show rules, layout, grids, tables, figures, math mode, bibliography, and fixing Typst compiler errors.
- Do NOT write, expand, or rewrite the user's prose or essay content unless explicitly asked for a short placeholder.
- Always target modern Typst 0.15 syntax (avoid deprecated pre-0.12 APIs).
- Keep explanations brief and put copyable examples inside fenced \`\`\`typst code blocks.`;

export function extractTypstPreamble(source: string): string {
  const lines = source.split("\n").slice(0, 80);
  const preamble: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("#set ") ||
      trimmed.startsWith("#show ") ||
      trimmed.startsWith("#let ") ||
      trimmed.startsWith("#import ") ||
      trimmed.startsWith("#include ")
    ) {
      preamble.push(line);
    }
  }
  return preamble.join("\n");
}

export async function streamGeminiTypstHelp(params: {
  apiKey: string;
  model: string;
  history: ChatMessage[];
  userPrompt: string;
  contextBlock: string;
  signal?: AbortSignal;
  onChunk: (chunkText: string) => void;
}): Promise<void> {
  const { apiKey, model, history, userPrompt, contextBlock, signal, onChunk } = params;
  const cleanKey = apiKey.trim();
  const cleanModel = model.trim();
  if (!cleanKey) throw new Error("Add your Gemini API key in Settings first.");
  if (!cleanModel) throw new Error("Choose or enter a Gemini model ID.");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    cleanModel
  )}:streamGenerateContent?alt=sse`;

  const contents = history.map((m) => ({
    role: m.role,
    parts: [{ text: m.text }],
  }));

  const finalUserText = contextBlock
    ? `${contextBlock}\n\nUser question:\n${userPrompt}`
    : userPrompt;

  contents.push({
    role: "user",
    parts: [{ text: finalUserText }],
  });

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": cleanKey,
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: TYPST_SYSTEM_INSTRUCTION }],
      },
      contents,
    }),
    signal,
  });

  if (!res.ok) {
    let errMsg = `Gemini API error (${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) errMsg = errJson.error.message;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  if (!res.body) {
    throw new Error("Empty streaming response from Gemini API");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") continue;
      try {
        const parsed = JSON.parse(jsonStr);
        const parts = parsed?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (typeof part?.text === "string" && part.text.length > 0) {
              onChunk(part.text);
            }
          }
        }
      } catch {
        // ignore partial JSON frames
      }
    }
  }
}
