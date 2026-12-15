import Link from "next/link";
import { getMachineId } from "@/shared/utils/machine";
import EndpointPageClient from "../endpoint/EndpointPageClient";
import GeneralSettings from "./GeneralSettings";

const SECTIONS = [
  { id: "general", label: "General", icon: "tune" },
  { id: "endpoint", label: "Endpoint & Key", icon: "api" },
];

// Settings with section tabs. ?section=endpoint shows the endpoint and API keys view.
export default async function SettingsPage({ searchParams }) {
  const { section } = await searchParams;
  const active = SECTIONS.some((s) => s.id === section) ? section : "general";
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label="Settings sections" className="flex gap-1 self-start rounded-lg border border-border bg-bg-subtle p-1">
        {SECTIONS.map((s) => (
          <Link
            key={s.id}
            href={`/dashboard/profile?section=${s.id}`}
            aria-current={active === s.id ? "page" : undefined}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${active === s.id ? "bg-primary text-white shadow-sm" : "text-text-muted hover:bg-bg-hover hover:text-text-main"}`}
          >
            <span className="material-symbols-outlined text-[16px]">{s.icon}</span>
            {s.label}
          </Link>
        ))}
      </nav>
      {active === "endpoint" ? <EndpointPageClient machineId={await getMachineId()} /> : <GeneralSettings />}
    </div>
  );
}
