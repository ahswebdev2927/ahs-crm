import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { validateCronSecret, CRON_RESPONSE_HEADERS } from "@/lib/cron-auth";
import { executeStaleImportRecovery } from "@/features/advertising/services/import-processing.service";

async function handleImportRecoveryCron(request: NextRequest) {
  validateCronSecret(request);
  const startTime = Date.now();
  const recovery = await executeStaleImportRecovery();

  return NextResponse.json(
    {
      success: true,
      message: "Stale import recovery completed.",
      data: {
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
        ...recovery,
      },
    },
    {
      status: 200,
      headers: CRON_RESPONSE_HEADERS,
    }
  );
}

export const GET = withErrorHandling(handleImportRecoveryCron);
export const POST = withErrorHandling(handleImportRecoveryCron);
