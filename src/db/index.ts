import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { logger } from "@/lib/logger";
import * as schema from "./schema";

const url = process.env.DATABASE_URL || "file:dev.db";

const authToken = process.env.DATABASE_AUTH_TOKEN;

export const client = createClient({
  url,
  authToken,
});

export const db = drizzle(client, { schema });

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = typeof db | DbTransaction;

// Enable SQLite Write-Ahead Logging (WAL) and foreign keys enforcement locally for development
if (url.startsWith("file:")) {
  (async () => {
    try {
      await client.execute("PRAGMA journal_mode = WAL;");
      await client.execute("PRAGMA foreign_keys = ON;");
      await client.execute("PRAGMA busy_timeout = 5000;");
    } catch (err) {
      logger.error(
        {
          event: "SQLITE_PRAGMA_ERROR",
          err: err instanceof Error ? err.message : String(err),
        },
        "Failed to enable SQLite WAL / foreign_keys mode"
      );
    }
  })();
}
