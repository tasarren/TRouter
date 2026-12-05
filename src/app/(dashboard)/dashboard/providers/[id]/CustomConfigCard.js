"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Card, Badge } from "@/shared/components";
import RequestProfileEditor, { profileErrors } from "@/shared/components/RequestProfileEditor";
import { useNotificationStore } from "@/store/notificationStore";
import { EMPTY_PROFILE, isEmptyProfile } from "open-sse/providers/requestProfile.js";

// Claude gets the guided fields (presets, beta flags, body options); every other
// provider gets plain header rows.
const GUIDED_PROVIDERS = new Set(["claude"]);

export default function CustomConfigCard({ providerId }) {
  const notify = useNotificationStore();
  const [expanded, setExpanded] = useState(false);
  const [builtin, setBuiltin] = useState({});
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [legacyHeaders, setLegacyHeaders] = useState({});
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/providers/${providerId}/overrides`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setBuiltin(data.builtinHeaders || {});
        // Older saves kept raw headers outside the profile; show them as profile headers.
        const legacy = data.headers || {};
        setLegacyHeaders(legacy);
        const base = data.profile || EMPTY_PROFILE;
        setProfile({ ...EMPTY_PROFILE, ...base, headers: { ...legacy, ...base.headers } });
        setSaved(!isEmptyProfile(data.profile) || Object.keys(legacy).length > 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const save = useCallback(async () => {
    const errors = profileErrors(profile);
    if (errors.length) {
      notify.error(errors[0]);
      return;
    }
    setSaving(true);
    try {
      // Everything now lives in the profile; legacy raw headers are folded in and cleared.
      const res = await fetch(`/api/providers/${providerId}/overrides`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headers: {}, profile }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify.error(data.error || "Failed to save");
        return;
      }
      setLegacyHeaders({});
      setSaved(!isEmptyProfile(data.profile));
      notify.success("Request settings saved");
    } finally {
      setSaving(false);
    }
  }, [profile, providerId, notify]);

  if (Object.keys(builtin).length === 0 && !saved) return null;

  return (
    <Card padding="xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[20px]">tune</span>
          <span className="text-sm font-semibold">Request headers &amp; identity</span>
          {saved && <Badge variant="success" size="sm">Active</Badge>}
        </div>
        <span className="material-symbols-outlined text-text-muted">{expanded ? "expand_less" : "expand_more"}</span>
      </button>

      {expanded && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="mb-3 text-xs text-text-muted">
            Applies to every account of this provider. An account can override any field in its Edit dialog.
            Empty fields keep the built-in value.
          </p>
          <RequestProfileEditor
            value={profile}
            onChange={setProfile}
            inheritedHeaders={builtin}
            level="provider"
            showClaudeFields={GUIDED_PROVIDERS.has(providerId) || providerId === "cc"}
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setProfile(EMPTY_PROFILE)}
              className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-black/[0.03] disabled:opacity-50 dark:hover:bg-white/[0.03]"
            >
              Reset all
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={save}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : Object.keys(legacyHeaders).length ? "Save (migrates old headers)" : "Save"}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

CustomConfigCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};
