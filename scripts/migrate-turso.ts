import "dotenv/config";
import * as fs from "node:fs";
import * as path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { eq, inArray } from "drizzle-orm";
import * as schema from "../src/db/schema";

const PROJECT_ROOT = path.resolve(__dirname, "..");

function getTursoCredentials(): { url: string; authToken: string } {
  let url = process.env.TURSO_DATABASE_URL || "";
  let authToken = process.env.TURSO_AUTH_TOKEN || "";

  // Fallback to process.env.DATABASE_URL if pointing to remote
  if (!url && process.env.DATABASE_URL?.startsWith("libsql:")) {
    url = process.env.DATABASE_URL;
    authToken = process.env.DATABASE_AUTH_TOKEN || "";
  }

  // If still not resolved, scan .env file directly
  if (!url || !authToken) {
    const envPath = path.resolve(PROJECT_ROOT, ".env");
    if (fs.existsSync(envPath)) {
      const envContent = fs.readFileSync(envPath, "utf-8");
      const urlMatch = envContent.match(/^(?:TURSO_)?DATABASE_URL=(libsql:\/\/[^\r\n]+)/m);
      const tokenMatch = envContent.match(/^(?:TURSO_)?(?:DATABASE_)?AUTH_TOKEN=([^\r\n]+)/m);
      if (urlMatch) url = urlMatch[1].trim();
      if (tokenMatch) authToken = tokenMatch[1].trim();
    }
  }

  if (!url || (!url.startsWith("libsql:") && !url.startsWith("https:"))) {
    throw new Error(
      "Turso database URL not found! Please ensure TURSO_DATABASE_URL or DATABASE_URL (libsql://...) is configured in .env"
    );
  }

  return { url, authToken };
}

async function runTursoMigration() {
  const { url, authToken } = getTursoCredentials();
  console.log(`\n======================================================`);
  console.log(`Connecting to Turso Database:`);
  console.log(`URL: ${url}`);
  console.log(`======================================================\n`);

  const client = createClient({
    url,
    authToken,
  });

  const db = drizzle(client, { schema });

  try {
    // 1. Run pending migrations
    console.log("[Migration] Applying pending Drizzle migrations to Turso...");
    const migrationsFolder = path.resolve(PROJECT_ROOT, "src/db/migrations");
    await migrate(db, { migrationsFolder });
    console.log("✓ All pending migrations successfully applied to Turso!\n");

    // 2. Seed advertising permissions into Turso
    console.log("[Permissions] Verifying advertising permissions on Turso...");
    const NEW_PERMISSIONS = [
      { code: "advertising:view", name: "View Advertising", description: "Access advertising dashboard, campaigns, and incoming leads" },
      { code: "advertising:manage", name: "Manage Advertising", description: "Connect/disconnect platforms, configure ad assets and settings" },
      { code: "advertising:import", name: "Import Spreadsheet Leads", description: "Upload and process CSV and Excel lead files" },
      { code: "advertising:assign", name: "Manage Lead Assignments", description: "Configure campaign assignment rules and distribution percentages" },
    ];

    const existingPerms = await db.select().from(schema.permissions);
    const existingCodes = new Set(existingPerms.map((p) => p.code));
    let maxId = existingPerms.reduce((max, p) => Math.max(max, p.id), 0);

    for (const p of NEW_PERMISSIONS) {
      if (!existingCodes.has(p.code)) {
        maxId++;
        console.log(`  + Inserting permission: ${p.code} (ID: ${maxId})`);
        await db.insert(schema.permissions).values({
          id: maxId,
          code: p.code,
          name: p.name,
          description: p.description,
        });
      }
    }

    // Refresh permissions
    const allPerms = await db.select().from(schema.permissions);
    const adPerms = allPerms.filter((p) => p.code.startsWith("advertising:"));

    // Map to super_admin and sales_manager
    const targetRoles = await db
      .select()
      .from(schema.roles)
      .where(inArray(schema.roles.code, ["super_admin", "sales_manager"]));

    for (const role of targetRoles) {
      const currentRolePerms = await db
        .select()
        .from(schema.rolePermissions)
        .where(eq(schema.rolePermissions.roleId, role.id));

      const assignedPermIds = new Set(currentRolePerms.map((rp) => rp.permissionId));

      for (const perm of adPerms) {
        if (!assignedPermIds.has(perm.id)) {
          console.log(`  + Assigning ${perm.code} to role '${role.code}'`);
          await db.insert(schema.rolePermissions).values({
            roleId: role.id,
            permissionId: perm.id,
          });
        }
      }
    }
    console.log("✓ Advertising permissions verified on Turso!\n");

    // 3. Verify created tables in Turso
    console.log("[Verification] Inspecting remote database tables in Turso...");
    const tablesRes = await client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ad_%' ORDER BY name;"
    );

    const tableNames = tablesRes.rows.map((r) => r.name as string);
    console.log(`Discovered ${tableNames.length} advertising tables in Turso:`);
    tableNames.forEach((t) => console.log(`  - ${t}`));

    // Check migration journal record
    const migRes = await client.execute(
      "SELECT id, hash, datetime(created_at/1000, 'unixepoch') as applied_at FROM __drizzle_migrations ORDER BY id DESC LIMIT 5;"
    );
    console.log("\nLatest migrations recorded in Turso __drizzle_migrations:");
    migRes.rows.forEach((r) => console.log(`  - Migration #${r.id}: hash=${r.hash} at ${r.applied_at}`));

    console.log("\n======================================================");
    console.log("✓ Turso database migration and setup successfully completed!");
    console.log("======================================================\n");
    client.close();
    process.exit(0);
  } catch (error) {
    console.error("Turso migration failed:", error);
    client.close();
    process.exit(1);
  }
}

runTursoMigration();
