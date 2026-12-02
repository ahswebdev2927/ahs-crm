import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./users";
import { customers } from "./customers";

export const rateLimits = sqliteTable('rate_limits', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull(),
  timestamp: integer('timestamp').notNull(), // epoch ms
  expiresAt: integer('expires_at').notNull(), // epoch ms
}, (t) => [
  index('rate_limits_key_timestamp_idx').on(t.key, t.timestamp),
  index('rate_limits_expires_at_idx').on(t.expiresAt),
]);

/**
 * Short-lived OAuth state nonces for atomic one-time consumption and replay protection.
 * Stores only SHA-256 hashes of raw nonces, bound to user and ownership scope.
 */
export const oauthStates = sqliteTable(
  "oauth_states",
  {
    id: text("id").primaryKey(), // UUID
    provider: text("provider", { enum: ["meta", "google"] }).notNull(),
    nonceHash: text("nonce_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at").notNull(), // epoch ms
    consumedAt: integer("consumed_at"), // epoch ms
    createdAt: integer("created_at").notNull(), // epoch ms
  },
  (t) => [
    uniqueIndex("oauth_states_nonce_hash_uidx").on(t.nonceHash),
    index("oauth_states_expires_at_idx").on(t.expiresAt),
  ]
);
