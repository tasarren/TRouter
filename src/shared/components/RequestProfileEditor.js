"use client";

// Edits a request profile (headers, beta flags, body options) for a provider or an
// account. Guided mode limits choices to known values; Free editing turns every
// header into an editable row and the beta list into one text field. The parent
// owns loading and saving; this component only edits the `value` it is given.
// Field vocabulary, presets and validation live in open-sse/providers/requestProfile.js.
// Layout: responsive grids so wide screens use the width instead of one long column.

import { useState } from "react";
import PropTypes from "prop-types";
import Toggle from "./Toggle";
import Select from "./Select";
import SegmentedControl from "./SegmentedControl";
import { cn } from "@/shared/utils/cn";
import {
  CLAUDE_BETA_FLAGS, CLAUDE_PRESETS, ENTRYPOINTS, EMPTY_PROFILE, BLOCKED_HEADERS, HEADER_NAME_RE,
} from "open-sse/providers/requestProfile.js";

const BETA_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "always", label: "On" },
  { value: "never", label: "Off" },
];

// Guided identity/platform header fields with their allowed choices (no choices = free input).
const GUIDED_HEADERS = [
  { name: "User-Agent", wide: true, hint: "claude-cli/<version> (external, <entrypoint>)" },
  { name: "X-Stainless-Package-Version" },
  { name: "X-Stainless-Runtime-Version" },
  { name: "X-Stainless-Os", choices: ["MacOS", "Linux", "Windows"] },
  { name: "X-Stainless-Arch", choices: ["arm64", "x64"] },
  { name: "X-App", choices: ["cli"] },
  { name: "X-Stainless-Helper-Method", choices: ["stream", ""], labels: { "": "Not sent" } },
];

const BODY_SWITCHES = [
  { key: "billingLine", label: "Billing line", description: "x-anthropic-billing-header in the system prompt" },
  { key: "fakeUserId", label: "Rebuild metadata.user_id", description: "Device and account IDs per account" },
  { key: "toolSuffix", label: "Tool name suffix", description: "Renames client tools, e.g. bash → bash_ide" },
  { key: "requestCleanup", label: "Request cleanup", description: "Drops top_k, invalid top_p, forced tool_choice with thinking" },
];

const BODY_DEFAULTS = { billingLine: true, fakeUserId: true, toolSuffix: true, requestCleanup: true, cch: "random", entrypoint: "sdk-cli" };

function headerError(name) {
  if (!name) return null;
  if (!HEADER_NAME_RE.test(name)) return "Letters, digits and hyphens only";
  if (BLOCKED_HEADERS.has(name.toLowerCase())) return "This header cannot be overridden";
  return null;
}

/** Validation for the parent's Save button; mirrors the server gate (UX only). */
export function profileErrors(profile) {
  return Object.keys(profile?.headers || {}).map(headerError).filter(Boolean);
}

const inputClass = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm focus:border-primary focus:outline-none";

function Section({ title, hint, children }) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h4>
        {hint && <span className="text-[11px] text-text-muted">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

Section.propTypes = { title: PropTypes.string.isRequired, hint: PropTypes.string, children: PropTypes.node };

// One compact field: label + source line, control beside it when it fits (below it when
// `stacked` or narrow), reset button next to the label.
function Field({ label, source, overridden, onReset, stacked = false, className, children }) {
  return (
    <div className={cn(
      "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2",
      overridden ? "border-primary/40 bg-primary/[0.04]" : "border-border",
      className,
    )}>
      <div className="flex min-w-0 flex-1 basis-28 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm leading-snug text-text-main">{label}</div>
          <div className="truncate text-[11px] text-text-muted" title={source}>{source}</div>
        </div>
        {onReset && (
          <button
            type="button"
            title="Reset to inherited value"
            aria-label={`Reset ${label}`}
            onClick={onReset}
            className="shrink-0 text-text-muted hover:text-text-main"
          >
            <span className="material-symbols-outlined text-[16px]">restart_alt</span>
          </button>
        )}
      </div>
      <div className={cn("min-w-0 max-w-full overflow-x-auto", stacked && "basis-full")}>{children}</div>
    </div>
  );
}

Field.propTypes = {
  label: PropTypes.string.isRequired,
  source: PropTypes.string,
  overridden: PropTypes.bool,
  onReset: PropTypes.func,
  stacked: PropTypes.bool,
  className: PropTypes.string,
  children: PropTypes.node,
};

export default function RequestProfileEditor({ value, onChange, inheritedHeaders = {}, inheritedProfile = null, level = "provider", showClaudeFields = true }) {
  const profile = value || EMPTY_PROFILE;
  const [freeEditing, setFreeEditing] = useState(false);
  const [newHeader, setNewHeader] = useState({ name: "", value: "" });
  const parentLabel = level === "account" ? "provider" : "built-in";

  const update = (patch) => onChange({ ...EMPTY_PROFILE, ...profile, ...patch });
  const setHeader = (name, v) => update({ headers: { ...profile.headers, [name]: v } });
  const clearHeader = (name) => {
    const { [name]: _removed, ...rest } = profile.headers;
    update({ headers: rest });
  };
  const setBeta = (flag, mode) => {
    const { [flag]: _old, ...rest } = profile.betas;
    update({ betas: mode === "auto" ? rest : { ...rest, [flag]: mode } });
  };
  const setBody = (key, v) => update({ body: { ...profile.body, [key]: v } });
  const clearBody = (key) => {
    const { [key]: _removed, ...rest } = profile.body;
    update({ body: rest });
  };

  // Inherited value for a header: the parent layer's profile, then the registry header.
  const inherited = (name) => {
    const fromParent = inheritedProfile?.headers?.[name];
    if (fromParent !== undefined) return fromParent;
    const key = Object.keys(inheritedHeaders).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? inheritedHeaders[key] : undefined;
  };
  const inheritedBody = (key) => inheritedProfile?.body?.[key] ?? BODY_DEFAULTS[key];
  const inheritedBeta = (flag) => inheritedProfile?.betas?.[flag] || "auto";
  const source = (set) => (set ? "set here" : `from ${parentLabel}`);

  const guidedNames = new Set(GUIDED_HEADERS.map((h) => h.name.toLowerCase()));
  const otherHeaders = Object.keys(profile.headers).filter((n) => !guidedNames.has(n.toLowerCase()));
  const rawHeaderRows = freeEditing
    ? [...new Set([...Object.keys(inheritedHeaders), ...Object.keys(profile.headers)])]
    : otherHeaders;

  const applyPreset = (key) => {
    const preset = CLAUDE_PRESETS[key];
    if (preset) onChange(structuredClone({ ...EMPTY_PROFILE, ...preset.profile }));
  };

  const overriddenCount = Object.keys(profile.headers).length + Object.keys(profile.betas).length
    + Object.keys(profile.body).length + (profile.betaExtra ? 1 : 0);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {showClaudeFields && (
          <Select
            className="w-full sm:w-80"
            placeholder="Apply a preset…"
            value=""
            onChange={(e) => applyPreset(e.target.value)}
            options={Object.entries(CLAUDE_PRESETS).map(([k, p]) => ({ value: k, label: p.label }))}
          />
        )}
        <span className="text-xs text-text-muted">
          {overriddenCount ? `${overriddenCount} field${overriddenCount === 1 ? "" : "s"} set here` : `Everything inherited from ${parentLabel}`}
        </span>
        <Toggle
          className="sm:ml-auto"
          size="sm"
          checked={freeEditing}
          onChange={setFreeEditing}
          label="Free editing"
          description="Every header and the beta list become plain text"
        />
      </div>

      {/* Headers */}
      <Section title="Headers" hint={freeEditing ? "All headers as text. An empty value removes the header." : undefined}>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 2xl:grid-cols-4">
          {!freeEditing && showClaudeFields && GUIDED_HEADERS.map((field) => {
            const set = field.name in profile.headers;
            const shown = (set ? profile.headers[field.name] : inherited(field.name)) ?? "";
            return (
              <Field
                key={field.name}
                label={field.name}
                source={source(set)}
                overridden={set}
                onReset={set ? () => clearHeader(field.name) : undefined}
                stacked={!field.choices}
                className={field.wide ? "md:col-span-2" : undefined}
              >
                {field.choices ? (
                  <SegmentedControl
                    size="sm"
                    value={shown}
                    onChange={(v) => setHeader(field.name, v)}
                    options={[...new Set([...field.choices, shown])].map((c) => ({ value: c, label: field.labels?.[c] ?? (c || "Not sent") }))}
                  />
                ) : (
                  <input
                    className={inputClass}
                    value={shown}
                    placeholder={field.hint || ""}
                    spellCheck={false}
                    onChange={(e) => setHeader(field.name, e.target.value)}
                  />
                )}
              </Field>
            );
          })}

          {rawHeaderRows.map((name) => {
            const set = name in profile.headers;
            return (
              <Field key={name} label={name} source={source(set)} overridden={set} stacked onReset={set ? () => clearHeader(name) : undefined}>
                <input
                  className={inputClass}
                  value={set ? profile.headers[name] : inherited(name) ?? ""}
                  spellCheck={false}
                  onChange={(e) => setHeader(name, e.target.value)}
                />
              </Field>
            );
          })}
        </div>

        {/* Add header */}
        <div className="mt-2 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <input
            className={cn(inputClass, "sm:w-56 sm:flex-none")}
            placeholder="Header-Name"
            aria-label="New header name"
            value={newHeader.name}
            spellCheck={false}
            onChange={(e) => setNewHeader({ ...newHeader, name: e.target.value })}
          />
          <input
            className={cn(inputClass, "sm:flex-1")}
            placeholder="Value (empty removes the header)"
            aria-label="New header value"
            value={newHeader.value}
            spellCheck={false}
            onChange={(e) => setNewHeader({ ...newHeader, value: e.target.value })}
          />
          <button
            type="button"
            disabled={!newHeader.name || Boolean(headerError(newHeader.name))}
            title={headerError(newHeader.name) || "Add header"}
            onClick={() => { setHeader(newHeader.name, newHeader.value); setNewHeader({ name: "", value: "" }); }}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-black/[0.03] disabled:opacity-40 dark:hover:bg-white/[0.03]"
          >
            Add header
          </button>
        </div>
        {newHeader.name && headerError(newHeader.name) && (
          <p className="mt-1 text-xs text-red-500">{headerError(newHeader.name)}</p>
        )}
      </Section>

      {/* Beta flags */}
      {showClaudeFields && (
        <Section title="Anthropic beta flags" hint="Auto keeps 9router's rule for each request. On always sends the flag, Off never sends it.">
          {freeEditing ? (
            <input
              className={inputClass}
              aria-label="Beta flags to always send"
              placeholder="Comma-separated flags to always send"
              spellCheck={false}
              value={[...Object.entries(profile.betas).filter(([, m]) => m === "always").map(([f]) => f), ...(profile.betaExtra ? [profile.betaExtra] : [])].join(",")}
              onChange={(e) => {
                const flags = e.target.value.split(",").map((f) => f.trim()).filter(Boolean);
                const known = new Set(CLAUDE_BETA_FLAGS.map((b) => b.flag));
                const betas = Object.fromEntries(Object.entries(profile.betas).filter(([, m]) => m === "never"));
                for (const f of flags.filter((f) => known.has(f))) betas[f] = "always";
                update({ betas, betaExtra: flags.filter((f) => !known.has(f)).join(",") });
              }}
            />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {CLAUDE_BETA_FLAGS.map(({ flag, label }) => {
                  const mode = profile.betas[flag];
                  return (
                    <Field
                      key={flag}
                      label={label}
                      source={mode ? `${flag} · set here` : `${flag} · ${inheritedBeta(flag)}`}
                      overridden={Boolean(mode)}
                      onReset={mode ? () => setBeta(flag, "auto") : undefined}
                    >
                      <SegmentedControl size="sm" value={mode || "auto"} onChange={(m) => setBeta(flag, m)} options={BETA_OPTIONS} />
                    </Field>
                  );
                })}
              </div>
              <div className="mt-2">
                <Field
                  label="Extra flags"
                  stacked
                  source="Comma-separated, always sent. For flags not in the list."
                  overridden={Boolean(profile.betaExtra)}
                  onReset={profile.betaExtra ? () => update({ betaExtra: "" }) : undefined}
                >
                  <input className={inputClass} spellCheck={false} value={profile.betaExtra} onChange={(e) => update({ betaExtra: e.target.value })} />
                </Field>
              </div>
            </>
          )}
        </Section>
      )}

      {/* Body */}
      {showClaudeFields && (
        <Section title="Request body" hint="OAuth accounts only">
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 2xl:grid-cols-3">
            {BODY_SWITCHES.map(({ key, label, description }) => {
              const set = key in profile.body;
              return (
                <Field key={key} label={label} source={`${description} · ${source(set)}`} overridden={set} onReset={set ? () => clearBody(key) : undefined}>
                  <Toggle size="sm" checked={set ? profile.body[key] : inheritedBody(key)} onChange={(v) => setBody(key, v)} ariaLabel={label} />
                </Field>
              );
            })}
            <Field label="Billing cch" source={source("cch" in profile.body)} overridden={"cch" in profile.body} onReset={"cch" in profile.body ? () => clearBody("cch") : undefined}>
              <SegmentedControl
                size="sm"
                value={profile.body.cch ?? inheritedBody("cch")}
                onChange={(v) => setBody("cch", v)}
                options={[{ value: "random", label: "Random (today)" }, { value: "none", label: "None (real client)" }]}
              />
            </Field>
            <Field label="Billing entrypoint" source={source("entrypoint" in profile.body)} overridden={"entrypoint" in profile.body} onReset={"entrypoint" in profile.body ? () => clearBody("entrypoint") : undefined}>
              <SegmentedControl
                size="sm"
                value={profile.body.entrypoint ?? inheritedBody("entrypoint")}
                onChange={(v) => setBody("entrypoint", v)}
                options={ENTRYPOINTS.map((e) => ({ value: e, label: e }))}
              />
            </Field>
          </div>
        </Section>
      )}
    </div>
  );
}

RequestProfileEditor.propTypes = {
  value: PropTypes.shape({
    headers: PropTypes.object,
    betas: PropTypes.object,
    betaExtra: PropTypes.string,
    body: PropTypes.object,
  }),
  onChange: PropTypes.func.isRequired,
  inheritedHeaders: PropTypes.object,
  inheritedProfile: PropTypes.object,
  level: PropTypes.oneOf(["provider", "account"]),
  showClaudeFields: PropTypes.bool,
};
