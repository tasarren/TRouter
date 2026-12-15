import { redirect } from "next/navigation";

// Endpoint & Key lives in Settings now; keep old links working.
export default function EndpointPage() {
  redirect("/dashboard/profile?section=endpoint");
}
