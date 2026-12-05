"use client";

// Edits a request profile (headers, beta flags, body options) for a provider or an
// account. Guided mode limits choices to known values; Free editing turns every
// header into an editable row and the beta list into one text field. The parent
// owns loading and saving; this component only edits the `value` it is given.
// Field vocabulary, presets and validation live in open-sse/providers/requestProfile.js.

import { useMemo, useState } from "react";
import PropTypes from "prop-types";
import Toggle from "./Toggle";
import Select from "./Select";
import SegmentedControl from "./SegmentedControl";
import {
  CLAUDE_BETA_FLAGS, CLAUDE_PRESETS, ENTRYPOINTS, EMPTY_PROFILE, BLOCKED_HEADERS, HEADER_NAME_RE,
} from "open-sse/providers/requestProfile.js";

const BETA_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "always", label: "Always" },
  { value: "never", label: "Never" },
];

// Guided identity/platform header fields with their allowed choices (null = free input).
const GUIDED_HEADERS = [
  { name: "User-Agent", hint: "claude-cli/<version> (external, <entrypoint>). Empty keeps the live npm version." },
  { name: "X-App", choices: ["cli"] },
  { name: "X-Stainless-Os", choices: ["MacOS", "Linux", "Windows"] },
  { name: "X-Stainless-Arch", choices: ["arm64", "x64"] },
  { name: "X-Stainless-Package-Version" },
  { name: "X-Stainless-Runtime-Version" },
  { name: "X-Stainless-Helper-Method", choices: ["stream", ""], labels: { "": "Not sent" } },
];

const BODY_SWITCHES = [
  { key: "billingLine", label: "Billing line", description: "x-anthropic-billing-header in the system prompt" },
  { key: "fakeUserId", label: "Rebuild metadata.user_id", description: "Device and account IDs per account" },
  { key: "toolSuffix", label: "Tool name suffix", description: "Renames client tools, for example bash to bash_ide" },
  { key: "requestCleanup", label: "Request cleanup", description: "Drops top_k, invalid top_p and forced tool_choice with thinking" },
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

function Row({ label, inherited, onReset, children }) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <div className="w-52 shrink-0">
        <div className="text-sm text-text-main">{label}</div>
        {inherited && <div className="text-[11px] text-text-muted">{inherited}</div>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
      <button
        type="button"
        title="Reset to inherited value"
        aria-label={`Reset ${label}`}
        onClick={onReset}
        className={`shrink-0 text-text-muted hover:text-text-main ${onReset ? "" : "invisible"}`}
      >
        <span className="material-symbols-outlined text-[18px]">restart_alt</span>
      </button>
    </div>
  );
}

Row.propTypes = {
  label: PropTypes.string.isRequired,
  inherited: PropTypes.string,
  onReset: PropTypes.func,
  children: PropTypes.node,
};

const inputClass = "w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus:border-primary focus:outline-none";

export default function RequestProfileEditor({ value, onChange, inheritedHeaders = {}, inheritedProfile = null, level = "provider", showClaudeFields = true }) {
  const profile = value || EMPTY_PROFILE;
  const [freeEditing, setFreeEditing] = useState(false);
  const [newHeader, setNewHeader] = useState({ name: "", value: "" });
  const sourceLabel = level === "account" ? "provider" : "built-in";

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

  const guidedNames = new Set(GUIDED_HEADERS.map((h) => h.name.toLowerCase()));
  const otherHeaders = useMemo(
    () => Object.keys(profile.headers).filter((n) => !guidedNames.has(n.toLowerCase())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile.headers],
  );

  const applyPreset = (key) => {
    const preset = CLAUDE_PRESETS[key];
    if (preset) onChange(structuredClone({ ...EMPTY_PROFILE, ...preset.profile }));
  };

  const rawHeaderRows = freeEditing
    ? [...new Set([...Object.keys(inheritedHeaders), ...Object.keys(profile.headers)])]
    : otherHeaders;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {showClaudeFields && (
          <Select
            className="min-w-64"
            placeholder="Apply a preset…"
            value=""
            onChange={(e) => applyPreset(e.target.value)}
            options={Object.entries(CLAUDE_PRESETS).map(([k, p]) => ({ value: k, label: p.label }))}
          />
        )}
        <Toggle
          size="sm"
          checked={freeEditing}
          onChange={setFreeEditing}
          label="Free editing"
          description="Every header and the beta list become plain text"
        />
      </div>

      {/* Headers */}
      <section>
        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">Headers</h4>
        {!freeEditing && showClaudeFields && GUIDED_HEADERS.map((field) => {
          const set = field.name in profile.headers;
          const current = set ? profile.headers[field.name] : inherited(field.name);
          const shown = current ?? "";
          return (
            <Row
              key={field.name}
              label={field.name}
              inherited={set ? "overridden here" : `from ${sourceLabel}`}
              onReset={set ? () => clearHeader(field.name) : undefined}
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
            </Row>
          );
        })}

        {rawHeaderRows.map((name) => {
          const set = name in profile.headers;
          return (
            <Row key={name} label={name} inherited={set ? "overridden here" : `from ${sourceLabel}`} onReset={set ? () => clearHeader(name) : undefined}>
              <input
                className={inputClass}
                value={set ? profile.headers[name] : inherited(name) ?? ""}
                spellCheck={false}
                onChange={(e) => setHeader(name, e.target.value)}
              />
            </Row>
          );
        })}

        <div className="mt-2 flex items-center gap-2">
          <input
            className={`${inputClass} w-48 flex-none`}
            placeholder="Header-Name"
            value={newHeader.name}
            spellCheck={false}
            onChange={(e) => setNewHeader({ ...newHeader, name: e.target.value })}
          />
          <input
            className={inputClass}
            placeholder="Value (empty removes the header)"
            value={newHeader.value}
            spellCheck={false}
            onChange={(e) => setNewHeader({ ...newHeader, value: e.target.value })}
          />
          <button
            type="button"
            disabled={!newHeader.name || Boolean(headerError(newHeader.name))}
            title={headerError(newHeader.name) || "Add header"}
            onClick={() => { setHeader(newHeader.name, newHeader.value); setNewHeader({ name: "", value: "" }); }}
            className="shrink-0 rounded-md border border-border px-2 py-1.5 text-xs hover:bg-black/[0.03] disabled:opacity-40 dark:hover:bg-white/[0.03]"
          >
            Add
          </button>
        </div>
        {newHeader.name && headerError(newHeader.name) && (
          <p className="mt-1 text-xs text-red-500">{headerError(newHeader.name)}</p>
        )}
      </section>

      {/* Beta flags */}
      {showClaudeFields && (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">Anthropic beta flags</h4>
          {freeEditing ? (
            <Row label="Always add" inherited="comma-separated">
              <input
                className={inputClass}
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
            </Row>
          ) : (
            <>
              {CLAUDE_BETA_FLAGS.map(({ flag, label }) => {
                const mode = profile.betas[flag];
                return (
                  <Row
                    key={flag}
                    label={label}
                    inherited={mode ? `${flag} · set here` : `${flag} · ${inheritedBeta(flag)} from ${sourceLabel === "built-in" ? "9router rules" : sourceLabel}`}
                    onReset={mode ? () => setBeta(flag, "auto") : undefined}
                  >
                    <SegmentedControl size="sm" value={mode || "auto"} onChange={(m) => setBeta(flag, m)} options={BETA_OPTIONS} />
                  </Row>
                );
              })}
              <Row label="Extra flags" inherited="comma-separated, always added" onReset={profile.betaExtra ? () => update({ betaExtra: "" }) : undefined}>
                <input className={inputClass} spellCheck={false} value={profile.betaExtra} onChange={(e) => update({ betaExtra: e.target.value })} />
              </Row>
            </>
          )}
        </section>
      )}

      {/* Body */}
      {showClaudeFields && (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">Request body (OAuth accounts)</h4>
          {BODY_SWITCHES.map(({ key, label, description }) => {
            const set = key in profile.body;
            return (
              <Row key={key} label={label} inherited={set ? "set here" : `from ${sourceLabel}`} onReset={set ? () => clearBody(key) : undefined}>
                <Toggle size="sm" checked={set ? profile.body[key] : inheritedBody(key)} onChange={(v) => setBody(key, v)} description={description} />
              </Row>
            );
          })}
          <Row label="Billing cch" inherited={"cch" in profile.body ? "set here" : `from ${sourceLabel}`} onReset={"cch" in profile.body ? () => clearBody("cch") : undefined}>
            <SegmentedControl
              size="sm"
              value={profile.body.cch ?? inheritedBody("cch")}
              onChange={(v) => setBody("cch", v)}
              options={[{ value: "random", label: "Random (today)" }, { value: "none", label: "None (real client)" }]}
            />
          </Row>
          <Row label="Billing entrypoint" inherited={"entrypoint" in profile.body ? "set here" : `from ${sourceLabel}`} onReset={"entrypoint" in profile.body ? () => clearBody("entrypoint") : undefined}>
            <SegmentedControl
              size="sm"
              value={profile.body.entrypoint ?? inheritedBody("entrypoint")}
              onChange={(v) => setBody("entrypoint", v)}
              options={ENTRYPOINTS.map((e) => ({ value: e, label: e }))}
            />
          </Row>
        </section>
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
