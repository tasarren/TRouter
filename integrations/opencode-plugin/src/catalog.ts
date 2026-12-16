import type { Plugin } from "@opencode/plugin";

type Editor = Parameters<Parameters<Plugin.Context["provider"]["transform"]>[0]>[0];
type Model = Parameters<Editor["add"]>[0]["models"][number];
type Provider = Parameters<Editor["add"]>[0]["info"];

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
export const configText = (value: unknown) => {
  const raw = text(value);
  if (!raw) return;
  const expanded = raw.replace(/\{env:([\w]+)\}|\$\{([\w]+)\}/g, (_, a, b) => process.env[a || b] ?? "");
  return text(expanded);
};
export const baseURL = (value: unknown) => {
  try {
    const url = new URL(configText(value) ?? "");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash) return;
    return url.href.replace(/\/+$/, "");
  } catch { return; }
};
const limit = (...values: unknown[]) => values.find((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0);
const matches = (glob: string, value: string) => new RegExp(`^${glob.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(value);

export function projectModels(body: unknown, providerID: Provider["id"], overrides: unknown): Model[] {
  const rows = record(body).data;
  if (!Array.isArray(rows)) return [];
  const rules = Object.entries(record(overrides));
  const models = new Map<string, Model>();
  for (const raw of rows.slice(0, 1000)) {
    const row = record(raw);
    const id = text(row.id) as Model["id"] | undefined;
    if (!id || id.includes("#")) continue;
    const caps = record(row.capabilities);
    const matching = [...rules.filter(([glob]) => glob.includes("*") && matches(glob, id)), ...rules.filter(([glob]) => glob === id)];
    const limits = Object.assign({}, ...matching.map(([, rule]) => record(record(rule).limit)));
    const levels = Array.isArray(row.thinking_levels) && caps.reasoning !== false ? row.thinking_levels : [];
    models.set(id, {
      id, modelID: id, providerID, name: text(row.name) ?? id, time: { released: 0 }, cost: [], status: "active", enabled: true,
      capabilities: {
        tools: caps.tools !== false,
        input: ["text", ...Object.entries({ vision: "image", pdf: "pdf", audioInput: "audio", videoInput: "video" }).flatMap(([flag, mode]) => caps[flag] === true ? [mode] : [])],
        output: ["text", ...Object.entries({ imageOutput: "image", audioOutput: "audio" }).flatMap(([flag, mode]) => caps[flag] === true ? [mode] : [])],
      },
      variants: [...new Set(levels)].flatMap((level) => typeof level === "string" && /^[a-z][a-z0-9_-]*$/.test(level) && !(level === "none" && caps.thinkingCanDisable === false)
        ? [{ id: level as Model["variants"][number]["id"], settings: { reasoningEffort: level === "thinking" ? "auto" : level } }] : []),
      limit: { context: limit(limits.context, row.context_length, caps.contextWindow) ?? 0, output: limit(limits.output, row.max_completion_tokens, row.max_output_tokens, caps.maxOutput) ?? 0, input: limit(limits.input, row.max_input_tokens) },
    });
  }
  return [...models.values()];
}

export function sources(options: unknown) {
  const entries = record(options).providers;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    const row = record(entry);
    const id = text(row.id);
    const url = baseURL(row.baseURL);
    return id && url ? [{ id: id as Provider["id"], url, name: text(row.name) ?? id, key: configText(row.apiKey), overrides: row.overrides }] : [];
  });
}

export async function registerCatalog(ctx: Plugin.Context, providers: ReturnType<typeof sources>) {
  const found = await Promise.all(providers.map(async (source) => {
    try {
      const response = await fetch(`${source.url}/models`, {
        headers: source.key ? { Authorization: `Bearer ${source.key}` } : {}, redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return { source, models: projectModels(await response.json(), source.id, source.overrides) };
    } catch { /* Leave existing OpenCode providers alone if TRouter is unavailable. */ }
  }));
  await ctx.provider.transform((editor) => {
    for (const result of found) {
      if (!result?.models.length) continue;
      const { source, models } = result;
      const settings = { baseURL: source.url, ...(source.key ? { apiKey: source.key } : {}) };
      const existing = editor.get(source.id);
      if (!existing) {
        editor.add({ info: { id: source.id, name: source.name, activation: "enabled", package: "@opencode-ai/ai/providers/openai-compatible", settings }, models });
        continue;
      }
      editor.update(source.id, (draft) => {
        const existingSettings = draft.settings ?? {};
        const sameDestination = existingSettings.baseURL === undefined || baseURL(existingSettings.baseURL) === source.url;
        draft.settings = { ...(sameDestination ? settings : {}), ...existingSettings };
      });
      const replaced = new Set(models.map((model) => model.id));
      editor.models.set(source.id, [...existing.models.values()].filter((model) => !replaced.has(model.id)).concat(models));
    }
  });
}
