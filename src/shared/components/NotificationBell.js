"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 60 * 1000;
const timeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const ICONS = { "quota.early_reset": "restart_alt", "quota.auto_reset": "bolt", "quota.spike": "trending_up" };

/** Header bell: persistent notifications that stay until marked read. */
export default function NotificationBell() {
  const [state, setState] = useState({ unread: 0, items: [] });
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  const load = useCallback(() => {
    fetch("/api/notifications", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setState(d))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const markRead = (read) => {
    fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ read }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setState(d))
      .catch(() => {});
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => { setOpen((o) => !o); if (!open) load(); }}
        aria-label={state.unread ? `Notifications, ${state.unread} unread` : "Notifications"}
        aria-expanded={open}
        className="relative flex size-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-black/5 hover:text-text-main dark:hover:bg-white/5"
      >
        <span className="material-symbols-outlined text-[20px]">notifications</span>
        {state.unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white">
            {state.unread > 99 ? "99+" : state.unread}
          </span>
        )}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 top-10 z-50 flex max-h-[70vh] w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2.5">
            <span className="text-sm font-semibold text-text-main">Notifications</span>
            {state.unread > 0 && (
              <button type="button" onClick={() => markRead("all")} className="text-xs text-primary hover:underline">Mark all read</button>
            )}
          </div>
          <div className="flex-1 overflow-y-auto">
            {!state.items.length && <p className="px-4 py-8 text-center text-sm text-text-muted">No notifications</p>}
            {state.items.map((n) => (
              <div key={n.id} className={`flex gap-3 border-b border-border-subtle/60 px-4 py-3 ${n.readAt ? "opacity-60" : ""}`}>
                <span className={`material-symbols-outlined mt-0.5 text-[18px] ${n.readAt ? "text-text-muted" : "text-primary"}`}>{ICONS[n.kind] || "info"}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium text-text-main">{n.title}</span>
                  {n.body && <span className="text-xs text-text-muted">{n.body}</span>}
                  {n.data?.link?.startsWith("/dashboard/") && (
                    <a href={n.data.link} onClick={() => setOpen(false)} className="text-xs text-primary hover:underline">View these requests</a>
                  )}
                  <span className="text-[11px] text-text-muted">{timeFmt.format(new Date(n.createdAt))}</span>
                </div>
                {!n.readAt && (
                  <button type="button" onClick={() => markRead([n.id])} className="h-fit shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-text-main hover:bg-black/5 dark:hover:bg-white/5">
                    Mark read
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
