import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { Plugin } from "@opencode/plugin";
import { baseURL, record, registerCatalog, sources } from "./catalog.ts";
import { trouter } from "./rpc.ts";
import { registerTelemetry } from "./telemetry.ts";

function served(headers: Headers) {
  const model = headers.get("x-trouter-model");
  if (!model) return;
  const ttl = Number(headers.get("x-trouter-cache-ttl"));
  const windows = (headers.get("x-trouter-quota") ?? "").split(";").flatMap((entry) => {
    const match = /^(\w+)=([\d.]+)@(\d+)$/.exec(entry);
    if (!match) return [];
    const used = Number(match[2]);
    const resetAt = Number(match[3]) * 1000;
    return used >= 0 && used <= 1 && Number.isSafeInteger(resetAt) ? [{ window: match[1], used, resetAt }] : [];
  });
  return { model, account: headers.get("x-trouter-account") ?? undefined, windows, ttl: ttl > 0 && Number.isFinite(ttl) ? ttl : undefined, at: Date.now() };
}

const shared = globalThis as typeof globalThis & { __trouterPluginServed?: Map<string, NonNullable<ReturnType<typeof served>>> };
const last = shared.__trouterPluginServed ??= new Map();

export default Plugin.define({
  id: "@tasarren/trouter-opencode",
  async setup(ctx) {
    const providers = sources(ctx.options);
    await registerCatalog(ctx, providers);
    const options = record(record(ctx.options).telemetry);
    const url = baseURL(options.baseURL) ?? (options.baseURL === undefined ? providers[0]?.url : undefined);
    const keyEnv = options.keyEnv ?? "TROUTER_TELEMETRY_KEY";
    // keyFile wins: the background service may be spawned by a client whose environment predates the key.
    const keyFile = typeof options.keyFile === "string" ? options.keyFile.replace(/^~(?=\/)/, homedir()) : undefined;
    const fromFile = keyFile ? await readFile(keyFile, "utf8").then((text) => text.trim(), () => undefined) : undefined;
    const key = fromFile || (typeof keyEnv === "string" && /^[A-Z_][A-Z0-9_]*$/.test(keyEnv) ? process.env[keyEnv]?.trim() : undefined);
    const registration = await ctx.rpc.register(trouter, {
      last: async (input) => last.get(String(record(input).sessionID ?? "")) ?? {},
      quota: async (_input, context) => {
        if (!url || !key) return { available: false };
        try {
          const response = await fetch(`${url}/trouter/usage/quota-summary`, {
            headers: { Authorization: `Bearer ${key}` }, redirect: "error",
            signal: AbortSignal.any([context.signal, AbortSignal.timeout(3000)]),
          });
          if (response.ok) {
            const { accounts, google } = record(await response.json());
            return { available: true, accounts, google };
          }
        } catch { /* TUI readout is optional. */ }
        return { available: false };
      },
    });
    const hook = await ctx.session.hook("http.response", ({ sessionID, response }) => {
      const value = served(response.headers);
      if (!value) return;
      last.delete(sessionID);
      last.set(sessionID, value);
      const oldest = last.keys().next();
      if (last.size > 256 && !oldest.done) last.delete(oldest.value);
    });
    // Every OpenCode provider that points at TRouter (ours or hand-configured) is routed traffic, never direct.
    const routerURLs = [...providers.map((provider) => provider.url), ...(url ? [url] : [])];
    const routerProviders = new Set<string>(providers.map((provider) => provider.id));
    await ctx.provider.transform((editor) => {
      for (const { provider } of editor.list()) {
        const target = baseURL(record(provider.settings).baseURL);
        if (target && routerURLs.includes(target)) routerProviders.add(provider.id);
      }
    });
    // Google AI Ultra pilot sign-in: OpenCode labels the connection with the Google email. Send only
    // its SHA-256 so TRouter can match the Antigravity account with the same email.
    const providerAccounts = new Map<string, string>();
    const refreshGoogle = async () => {
      try {
        const connection = await ctx.integration.connection.active("google-ai-plan");
        const label = connection?.type === "credential" ? connection.label.trim().toLowerCase() : "";
        if (label.includes("@")) providerAccounts.set("google-ai-plan", createHash("sha256").update(label).digest("hex"));
        else providerAccounts.delete("google-ai-plan");
      } catch { /* No sign-in or older OpenCode: Google rows stay unmatched. */ }
    };
    await refreshGoogle();
    const googleTimer = setInterval(refreshGoogle, 5 * 60_000);
    googleTimer.unref?.();
    const telemetry = url && key && options.enabled === true
      ? await registerTelemetry(ctx, { baseURL: url, key, routerURLs, routerProviders, providerAccounts })
      : undefined;
    return async () => {
      clearInterval(googleTimer);
      if (typeof telemetry === "function") await telemetry();
      await Promise.all([registration.dispose(), hook.dispose()]);
    };
  },
});
