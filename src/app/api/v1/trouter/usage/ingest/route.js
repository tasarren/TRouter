import { ingestExternalUsage } from "@/lib/db/repos/externalUsageRepo.js";
import { readTelemetryBatch, telemetryErrorResponse } from "@/lib/telemetryRequest.js";

export async function POST(request) {
  try {
    const events = await readTelemetryBatch(request);
    return Response.json(await ingestExternalUsage(events));
  } catch (error) {
    return telemetryErrorResponse(error);
  }
}
