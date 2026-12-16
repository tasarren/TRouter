import { getExternalQuotaSummary } from "@/lib/db/repos/externalUsageRepo.js";
import { authorizeTelemetry, telemetryErrorResponse } from "@/lib/telemetryRequest.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    authorizeTelemetry(request);
    return Response.json(await getExternalQuotaSummary(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return telemetryErrorResponse(error);
  }
}
