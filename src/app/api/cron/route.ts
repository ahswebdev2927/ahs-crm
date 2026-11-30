import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { validateCronSecret, CRON_RESPONSE_HEADERS } from "@/lib/cron-auth";
import { executeNotificationCron } from "@/features/notifications/services/notification-cron.service";
import { executeRateLimitCleanup } from "@/features/security/services/rate-limit-cleanup.service";
import { executeSessionCleanup } from "@/features/security/services/session-cleanup.service";
import { executeStaleImportRecovery } from "@/features/advertising/services/import-processing.service";

/**
 * Consolidated master cron handler for Cron-job.org and remote schedulers.
 * Executes all periodic maintenance in a single ping:
 * 1. 30m appointment reminders
 * 2. Overdue task alerts
 * 3. Overdue follow-up alerts
 * 4. 60-day read notifications auto-purge
 * 5. Expired rate limits cleanup
 * 6. Expired sessions cleanup
 */
async function handleMasterCron(request: NextRequest) {
  validateCronSecret(request);
  const startTime = Date.now();

  const [notifications, rateLimits, sessions, importRecovery] = await Promise.all([
    executeNotificationCron(),
    executeRateLimitCleanup(),
    executeSessionCleanup(),
    executeStaleImportRecovery(),
  ]);

  const durationMs = Date.now() - startTime;

  return NextResponse.json(
    {
      success: true,
      message: "Master cron execution completed successfully.",
      data: {
        durationMs,
        timestamp: new Date().toISOString(),
        notifications,
        rateLimits,
        sessions,
        importRecovery,
      },
    },
    {
      status: 200,
      headers: CRON_RESPONSE_HEADERS,
    }
  );
}

export const GET = withErrorHandling(handleMasterCron);
export const POST = withErrorHandling(handleMasterCron);
