import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/db";
import { users, adImportBatches, adImportRows } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import {
  createDraftImportBatch,
  lockBatchForUpload,
  stageUnifiedRowsInChunks,
  saveBatchColumnMapping,
  runAndPersistBatchValidation,
} from "../repositories/import.repository";
import {
  listImportHistory,
  getImportBatchDetailForUser,
  listImportBatchRowsForUser,
  generateBatchErrorReportCsv,
  formatSafeCsvCell,
  type ImportHistoryActor,
} from "./import-history.service";
import { ADVERTISING_PERMISSIONS } from "../constants";

describe("Phase 1.7 & 1.8 — Import History, Reporting & Security Tests", async () => {
  const activeUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, "active"))
    .limit(2);

  const ownerId = activeUsers[0]?.id || "test-owner";
  const otherUserId = activeUsers[1]?.id || "test-other-user";

  const ownerActor: ImportHistoryActor = {
    id: ownerId,
    role: { code: "sales_rep" },
    permissions: [ADVERTISING_PERMISSIONS.IMPORT],
  };

  const otherImportActor: ImportHistoryActor = {
    id: otherUserId === ownerId ? "different-import-user-id" : otherUserId,
    role: { code: "sales_rep" },
    permissions: [ADVERTISING_PERMISSIONS.IMPORT],
  };

  const managerActor: ImportHistoryActor = {
    id: "manager-actor-id",
    role: { code: "sales_manager" },
    permissions: [ADVERTISING_PERMISSIONS.MANAGE],
  };

  const superAdminActor: ImportHistoryActor = {
    id: "super-admin-actor-id",
    role: { code: "super_admin" },
    permissions: [],
  };

  const createdBatchIds: string[] = [];

  after(async () => {
    if (createdBatchIds.length > 0) {
      await db.delete(adImportRows).where(inArray(adImportRows.batchId, createdBatchIds));
      await db.delete(adImportBatches).where(inArray(adImportBatches.id, createdBatchIds));
    }
  });

  it("1. Enforces RBAC visibility: import user sees own batches only; manager/super_admin sees all", async () => {
    const batch = await createDraftImportBatch({
      fileName: "rbac-history-test.csv",
      fileSize: 512,
      userId: ownerId,
    });
    createdBatchIds.push(batch.id);
    await lockBatchForUpload(batch.id, ownerId, 512, "rbac-history-test.csv");
    await stageUnifiedRowsInChunks(
      batch.id,
      [
        {
          sheetName: "Sheet1",
          rowNumber: 2,
          rawData: { Name: "Valid Lead", Phone: "+919844001122" },
        },
        {
          sheetName: "Sheet1",
          rowNumber: 3,
          rawData: { Name: "=CMD|'/C calc'!A0", Phone: "" },
        },
      ],
      { selectedSheet: "Sheet1", headerRowNumber: 1 }
    );
    await saveBatchColumnMapping(batch.id, ownerId, true, {
      mappings: { Name: "name", Phone: "phone" },
    });
    await runAndPersistBatchValidation(batch.id, ownerId, true);

    // Owner can list, inspect, and export
    const ownerList = await listImportHistory(ownerActor, {
      search: "rbac-history-test.csv",
    });
    assert.ok(ownerList.batches.some((b) => b.id === batch.id));

    const detail = await getImportBatchDetailForUser(ownerActor, batch.id);
    assert.equal(detail.invalidCount, 1);

    // Different import-only user cannot see it in list or inspect it
    const otherList = await listImportHistory(otherImportActor, {
      search: "rbac-history-test.csv",
    });
    assert.equal(otherList.batches.some((b) => b.id === batch.id), false);

    await assert.rejects(
      () => getImportBatchDetailForUser(otherImportActor, batch.id),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 403
    );
    await assert.rejects(
      () => listImportBatchRowsForUser(otherImportActor, batch.id, {}),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 403
    );
    await assert.rejects(
      () => generateBatchErrorReportCsv(otherImportActor, batch.id),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 403
    );

    // Manager and SuperAdmin can inspect & export
    const mgrDetail = await getImportBatchDetailForUser(managerActor, batch.id);
    assert.equal(mgrDetail.id, batch.id);

    const adminDetail = await getImportBatchDetailForUser(superAdminActor, batch.id);
    assert.equal(adminDetail.id, batch.id);
  });

  it("2. Generates UTF-8 BOM CSV error report with source row numbers, reasons, and formula-injection protection", async () => {
    assert.equal(formatSafeCsvCell("=1+1"), "'=1+1");
    assert.equal(formatSafeCsvCell("+SUM(A1)"), "'+SUM(A1)");
    assert.equal(formatSafeCsvCell("-2+3"), "'-2+3");
    assert.equal(formatSafeCsvCell("@cmd"), "'@cmd");

    const batchId = createdBatchIds[0];
    assert.ok(batchId);

    const report = await generateBatchErrorReportCsv(ownerActor, batchId);
    assert.equal(report.rowCount, 1);
    assert.ok(report.csvContent.startsWith("\uFEFF"));
    assert.ok(report.csvContent.includes("Sheet1,3,Validation Rejected"));
    assert.ok(report.csvContent.includes("'=CMD|'/C calc'!A0"));
    assert.ok(report.filename.startsWith("import-errors-rbac-history-test"));
  });

  it("3. Rejects invalid batch IDs and out-of-range query parameters via Zod", async () => {
    await assert.rejects(() => getImportBatchDetailForUser(ownerActor, "not-a-uuid"));
    await assert.rejects(() =>
      listImportHistory(ownerActor, { limit: 999 })
    );
    await assert.rejects(() =>
      listImportBatchRowsForUser(ownerActor, createdBatchIds[0], {
        filter: "invalid_filter_value",
      })
    );
  });
});
