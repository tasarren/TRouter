import { verifyDashboardAuthToken } from "@/lib/auth/dashboardSession.js";
import { getExternalGoogleSummary } from "@/lib/db/repos/externalUsageRepo.js";
import { telemetryErrorResponse } from "@/lib/telemetryRequest.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    if (!(await verifyDashboardAuthToken(request.cookies.get("auth_token")?.value))) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return Response.json(await getExternalGoogleSummary(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return telemetryErrorResponse(error);
  }
}
