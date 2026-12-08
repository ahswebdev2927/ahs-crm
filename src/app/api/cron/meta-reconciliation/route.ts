import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { CRON_RESPONSE_HEADERS, validateCronSecret } from "@/lib/cron-auth";
import { runMetaReconciliation } from "@/features/advertising/services/meta-recovery.service";

async function handleMetaReconciliationCron(request: NextRequest) {
  validateCronSecret(request);
  const startTime = Date.now();
  const summary = await runMetaReconciliation({ source: "cron" });

  return NextResponse.json(
    {
      success: true,
      message: "Meta reconciliation completed.",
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

export const GET = withErrorHandling(handleMetaReconciliationCron);
export const POST = withErrorHandling(handleMetaReconciliationCron);
