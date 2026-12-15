import { redirect } from "next/navigation";

// Default view: usage Overview.
export default function DashboardPage() {
  redirect("/dashboard/usage");
}
