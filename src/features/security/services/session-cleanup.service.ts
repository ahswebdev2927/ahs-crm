import { and, isNotNull, lt, or } from "drizzle-orm";
import { db } from "@/db";
import { oauthStates } from "@/db/schema";
import { deleteExpiredSessions } from "@/features/auth/repositories/auth.repository";
import { logger } from "@/lib/logger";

const CONSUMED_OAUTH_STATE_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface SessionCleanupResult {
  deletedCount: number;
  deletedOAuthStatesCount: number;
  timestamp: number;
}

/**
 * Purges expired sessions and expired/old consumed OAuth state nonces from the database.
 */
export async function executeSessionCleanup(): Promise<SessionCleanupResult> {
  const now = Date.now();
  const result = await deleteExpiredSessions(now);
  const resultObj = result as unknown as { rowsAffected?: number; changes?: number };
  const deletedCount = resultObj.rowsAffected ?? resultObj.changes ?? 0;

  const consumedCutoff = now - CONSUMED_OAUTH_STATE_RETENTION_MS;
  const oauthStateResult = await db
    .delete(oauthStates)
    .where(
      or(
        lt(oauthStates.expiresAt, now),
        and(isNotNull(oauthStates.consumedAt), lt(oauthStates.createdAt, consumedCutoff))
      )
    );
  const oauthResultObj = oauthStateResult as unknown as {
    rowsAffected?: number;
    changes?: number;
  };
  const deletedOAuthStatesCount = oauthResultObj.rowsAffected ?? oauthResultObj.changes ?? 0;

  logger.info(
    {
      event: "CRON_CLEANUP_SESSIONS",
      deletedCount,
      deletedOAuthStatesCount,
      timestamp: now,
    },
    `Cron session cleanup completed: ${deletedCount} expired sessions and ${deletedOAuthStatesCount} OAuth states purged`
  );

  return {
    deletedCount,
    deletedOAuthStatesCount,
    timestamp: now,
  };
}
