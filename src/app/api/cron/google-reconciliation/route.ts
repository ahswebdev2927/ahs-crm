import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { CRON_RESPONSE_HEADERS, validateCronSecret } from "@/lib/cron-auth";
import { runGoogleReconciliation } from "@/features/advertising/services/google-recovery.service";

async function handleGoogleReconciliationCron(request: NextRequest) {
  validateCronSecret(request);
  const startTime = Date.now();
  const summary = await runGoogleReconciliation({ source: "cron" });

  return NextResponse.json(
    {
      success: true,
      message: "Google reconciliation completed.",
      data: {
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
        ...summary,
      },
    },
    {
      status: 200,
      headers: CRON_RESPONSE_HEADERS,
    }
  );
}

export const GET = withErrorHandling(handleGoogleReconciliationCron);
export const POST = withErrorHandling(handleGoogleReconciliationCron);
