/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createSignal, onCleanup, onMount } from "solid-js";
import { trouter } from "./rpc.ts";

const object = (value: unknown) => value && typeof value === "object" ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const label = (value: unknown) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 100) : "";
function windowText(value: unknown) {
  const { window, used, resetAt } = object(value);
  if (typeof used !== "number" || used < 0 || used > 1) return "";
  const reset = typeof resetAt === "number" && resetAt > Date.now() ? ` (resets ${new Date(resetAt).toLocaleString()})` : "";
  return `${label(window)} ${Math.round((1 - used) * 100)}% left${reset}`;
}

export default Plugin.define({
  id: "trouter.tui",
  setup(ctx) {
    const location = () => ctx.location ?? ctx.data.location.default();
    const footer = ctx.ui.slot({
      append: "prompt.footer.status",
      render(input) {
        const [line, setLine] = createSignal("");
        let pending = false;
        let disposed = false;
        const refresh = async () => {
          if (!input.sessionID || pending || disposed) return;
          pending = true;
          try {
            const row = object(await ctx.client.rpc(trouter).last({ sessionID: input.sessionID }, { location: location() }));
            if (!disposed) setLine([label(row.model), label(row.account), ...array(row.windows).map(windowText)].filter(Boolean).join(" · "));
          } catch { if (!disposed) setLine(""); }
          finally { pending = false; }
        };
        onMount(() => {
          void refresh();
          const timer = setInterval(refresh, 5000);
          onCleanup(() => { disposed = true; clearInterval(timer); });
        });
        return <text fg={ctx.theme.text.base}>{line()}</text>;
      },
    });
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "trouter.quota", title: "Show TRouter quota", palette: true, slash: { name: "trouter-quota" },
        async run() {
          let message = "Quota summary unavailable. Check TRouter telemetry settings.";
          try {
            const summary = object(await ctx.client.rpc(trouter).quota({}, { location: location() }));
            if (summary.available) {
              const lines = array(summary.accounts).map((value) => {
                const account = object(value);
                return `${label(account.name) || label(account.provider)}: ${array(account.windows).map(windowText).filter(Boolean).join(" · ") || "No quota data"}`;
              });
              const google = object(summary.google);
              if (typeof google.input === "number" && typeof google.output === "number") {
                lines.push(`Google AI Ultra (OpenCode): ${google.input.toLocaleString()} input / ${google.output.toLocaleString()} output this month. Remaining % unavailable.`);
                const limit = object(google.limit);
                if (limit.kind === "allowance" || limit.kind === "burst") {
                  const reset = typeof limit.resetAt === "number" && limit.resetAt > Date.now() ? `; resets ${new Date(limit.resetAt).toLocaleString()}` : "";
                  lines.push(`${limit.kind === "allowance" ? "Monthly allowance reached" : "Burst limit observed"}${reset}`);
                }
              }
              message = lines.join("\n") || "No quota observations yet.";
            }
          } catch { /* No effect on prompts. */ }
          await ctx.ui.dialog.alert({ title: "TRouter quota", message });
        },
      }],
    }));
    return footer;
  },
});
