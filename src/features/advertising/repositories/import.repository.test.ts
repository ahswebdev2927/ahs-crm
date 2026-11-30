import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/db";
import { users, adImportBatches, adImportRows } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  createDraftImportBatch,
  lockBatchForUpload,
  stageUnifiedRowsInChunks,
  getActiveImportSession,
  cancelImportBatch,
  markBatchFailed,
  getBatchMappingContext,
  saveBatchColumnMapping,
  runAndPersistBatchValidation,
  getBatchPreviewPage,
  getBatchRowInspection,
  updateBatchImportRules,
  updateBatchRowDisposition,
} from "./import.repository";
import { IMPORT_BATCH_STATUS } from "../constants";

describe("Phase 1.1 - Import Repository & Staging Unit Tests", async () => {
  // Retrieve an active user for test operations
  const activeUser = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, "active"))
    .limit(1)
    .get();

  const userId = activeUser?.id || "test-user-system";

  it("creates a draft import batch with initialized progress metadata", async () => {
    const batch = await createDraftImportBatch({
      fileName: "leads_q4.csv",
      fileSize: 10240,
      userId,
    });

    assert.ok(batch.id);
    assert.equal(batch.status, IMPORT_BATCH_STATUS.DRAFT);
    assert.equal(batch.fileName, "leads_q4.csv");

    const meta = JSON.parse(batch.progressMetadata || "{}");
    assert.equal(meta.stage, "initialized");
  });

  it("locks draft batch for upload and rejects concurrent upload attempts", async () => {
    const batch = await createDraftImportBatch({
      fileName: "concurrent_test.csv",
      fileSize: 5000,
      userId,
    });

    // First lock should succeed
    const locked = await lockBatchForUpload(batch.id, userId, 5000, "concurrent_test.csv");
    assert.equal(locked.status, IMPORT_BATCH_STATUS.STAGING);

    // Second lock attempt on same batch must throw 409 Conflict
    await assert.rejects(
      async () => {
        await lockBatchForUpload(batch.id, userId, 5000, "concurrent_test.csv");
      },
      (err: unknown) => (err as { errorCode?: string })?.errorCode === "BATCH_ALREADY_STAGING"
    );
  });

  it("stages rows into ad_import_rows in chunks with accurate cumulative counts", async () => {
    const batch = await createDraftImportBatch({
      fileName: "chunk_test.csv",
      fileSize: 20000,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 20000, "chunk_test.csv");

    // Create 500 test rows across 2 sheets (requires 3 chunks: 220, 220, 60)
    const testRows = [];
    for (let i = 1; i <= 300; i++) {
      testRows.push({
        sheetName: "Sheet1",
        rowNumber: i + 1,
        rawData: { Name: `User ${i}`, Phone: `+91980000${String(i).padStart(4, "0")}` },
      });
    }
    for (let i = 1; i <= 200; i++) {
      testRows.push({
        sheetName: "Sheet2",
        rowNumber: i + 1,
        rawData: { Name: `Customer ${i}`, Phone: `+91990000${String(i).padStart(4, "0")}` },
      });
    }

    const stagedBatch = await stageUnifiedRowsInChunks(batch.id, testRows);

    assert.equal(stagedBatch.status, IMPORT_BATCH_STATUS.STAGED);
    assert.equal(stagedBatch.totalRows, 500);

    const meta = JSON.parse(stagedBatch.progressMetadata || "{}");
    assert.equal(meta.currentChunk, 3);
    assert.equal(meta.totalChunks, 3);
    assert.equal(meta.stagedRows, 500, "Accurate cumulative row count even on partial final chunk");

    // Verify rows in database
    const savedRows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch.id));

    assert.equal(savedRows.length, 500);
  });

  it("idempotency check: identical retry succeeds without duplicating records", async () => {
    const batch = await createDraftImportBatch({
      fileName: "idempotent_test.csv",
      fileSize: 1000,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 1000, "idempotent_test.csv");

    const rows = [
      { sheetName: "default", rowNumber: 2, rawData: { Name: "Karan", Phone: "+919876543210" } },
      { sheetName: "default", rowNumber: 3, rawData: { Name: "Simran", Phone: "+919876543211" } },
    ];

    // First staging
    await stageUnifiedRowsInChunks(batch.id, rows);

    // Retry identical rows
    const retriedBatch = await stageUnifiedRowsInChunks(batch.id, rows);
    assert.equal(retriedBatch.status, IMPORT_BATCH_STATUS.STAGED);

    const savedRows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch.id));

    assert.equal(savedRows.length, 2, "Must not create duplicate rows on identical retry");
  });

  it("idempotency conflict detection: mismatch on existing row triggers STAGING_DATA_MISMATCH", async () => {
    const batch = await createDraftImportBatch({
      fileName: "conflict_test.csv",
      fileSize: 1000,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 1000, "conflict_test.csv");

    const originalRows = [
      { sheetName: "default", rowNumber: 2, rawData: { Name: "Karan", Phone: "+919876543210" } },
    ];
    await stageUnifiedRowsInChunks(batch.id, originalRows);

    const alteredRows = [
      { sheetName: "default", rowNumber: 2, rawData: { Name: "Different Karan", Phone: "+919876543210" } },
    ];

    await assert.rejects(
      async () => {
        await stageUnifiedRowsInChunks(batch.id, alteredRows);
      },
      (err: unknown) => (err as { errorCode?: string })?.errorCode === "STAGING_DATA_MISMATCH"
    );
  });

  it("cancelling a batch marks status as cancelled and retains audit metadata", async () => {
    const batch = await createDraftImportBatch({
      fileName: "cancel_test.csv",
      fileSize: 1000,
      userId,
    });

    const cancelled = await cancelImportBatch(batch.id, userId);
    assert.equal(cancelled.status, IMPORT_BATCH_STATUS.CANCELLED);

    const fetched = await db
      .select()
      .from(adImportBatches)
      .where(eq(adImportBatches.id, batch.id))
      .get();

    assert.equal(fetched?.status, IMPORT_BATCH_STATUS.CANCELLED);
  });

  it("markBatchFailed sets status to failed with diagnostic metadata", async () => {
    const batch = await createDraftImportBatch({
      fileName: "fail_test.csv",
      fileSize: 1000,
      userId,
    });

    await markBatchFailed(batch.id, {
      message: "Corrupted ZIP archive",
      code: "INVALID_XLSX_SIGNATURE",
    });

    const fetched = await db
      .select()
      .from(adImportBatches)
      .where(eq(adImportBatches.id, batch.id))
      .get();

    assert.equal(fetched?.status, IMPORT_BATCH_STATUS.FAILED);
    const meta = JSON.parse(fetched?.progressMetadata || "{}");
    assert.equal(meta.stage, "failed");
    assert.equal(meta.errorCode, "INVALID_XLSX_SIGNATURE");
  });

  it("getActiveImportSession identifies resumable staged sessions", async () => {
    const batch = await createDraftImportBatch({
      fileName: "active_recovery.csv",
      fileSize: 2000,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 2000, "active_recovery.csv");
    await stageUnifiedRowsInChunks(batch.id, [
      { sheetName: "default", rowNumber: 2, rawData: { Name: "Recovery User", Phone: "9876543210" } },
    ]);

    const active = await getActiveImportSession(userId);
    assert.ok(active);
    assert.equal(active.canResume, true);
    assert.equal(active.requiresReupload, false);
    assert.equal(active.batch.id, batch.id);
  });

  it("getBatchMappingContext and saveBatchColumnMapping persist and validate column mappings", async () => {
    const batch = await createDraftImportBatch({
      fileName: "mapping_test.csv",
      fileSize: 2500,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 2500, "mapping_test.csv");
    await stageUnifiedRowsInChunks(batch.id, [
      {
        sheetName: "default",
        rowNumber: 2,
        rawData: { "Customer Name": "Priya Verma", Mobile: "9876501234", City: "Bengaluru" },
      },
      {
        sheetName: "default",
        rowNumber: 3,
        rawData: { "Customer Name": "Rohan Das", Mobile: "9876505678", City: "Mumbai" },
      },
    ]);

    const initialCtx = await getBatchMappingContext(batch.id, userId, false);
    assert.deepEqual(initialCtx.headers, ["Customer Name", "Mobile", "City"]);
    assert.equal(initialCtx.sampleRows.length, 2);
    assert.equal(initialCtx.savedMapping, null);

    // Reject mapping with unknown header
    await assert.rejects(
      async () => {
        await saveBatchColumnMapping(batch.id, userId, false, {
          mappings: { "Unknown Column": "name", Mobile: "phone" },
        });
      },
      (err: unknown) => (err as { errorCode?: string })?.errorCode === "INVALID_COLUMN_MAPPING"
    );

    // Save valid mapping
    const saved = await saveBatchColumnMapping(batch.id, userId, false, {
      mappings: { "Customer Name": "name", Mobile: "phone", City: "city" },
      defaults: { campaignName: "Q4 Solar", sourceDetails: "CSV Upload" },
    });

    assert.equal(saved.batchId, batch.id);
    assert.equal(saved.columnMapping.mappings["Customer Name"], "name");

    // Verify persistence on reload
    const reloadedCtx = await getBatchMappingContext(batch.id, userId, false);
    assert.equal(reloadedCtx.savedMapping?.mappings["Customer Name"], "name");
    assert.equal(reloadedCtx.savedMapping?.defaults?.campaignName, "Q4 Solar");

    // Unauthorized user without manage permission cannot access
    await assert.rejects(
      async () => {
        await getBatchMappingContext(batch.id, "other-user-id", false);
      },
      (err: unknown) => (err as { errorCode?: string })?.errorCode === "FORBIDDEN"
    );
  });

  it("runAndPersistBatchValidation, getBatchPreviewPage, getBatchRowInspection, and mapping-change invalidation work end-to-end", async () => {
    const batch = await createDraftImportBatch({
      fileName: "validation_preview_test.csv",
      fileSize: 3200,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 3200, "validation_preview_test.csv");
    await stageUnifiedRowsInChunks(batch.id, [
      {
        sheetName: "default",
        rowNumber: 2,
        rawData: { Name: "Ananya Sharma", Phone: "9876543101", Email: "ananya@example.com", Priority: "high" },
      },
      {
        sheetName: "default",
        rowNumber: 3,
        rawData: { Name: "Ananya Duplicate", Phone: "+91 9876543101", Email: "dup@example.com", Priority: "high" },
      },
      {
        sheetName: "default",
        rowNumber: 4,
        rawData: { Name: "Bad Email User", Phone: "9876543102", Email: "not-an-email", Priority: "medium" },
      },
      {
        sheetName: "default",
        rowNumber: 5,
        rawData: { Name: "Warn Priority User", Phone: "9876543103", Email: "warn@example.com", Priority: "Urgent" },
      },
      {
        sheetName: "default",
        rowNumber: 6,
        rawData: { Name: "Bad Phone User", Phone: "123", Email: "badphone@example.com", Priority: "medium" },
      },
    ]);

    await saveBatchColumnMapping(batch.id, userId, false, {
      mappings: { Name: "name", Phone: "phone", Email: "email", Priority: "priority" },
    });

    // First validation run persists snapshot
    const firstRun = await runAndPersistBatchValidation(batch.id, userId, false, false);
    assert.equal(firstRun.cached, false);
    assert.equal(firstRun.validationSummary.validCount, 1);
    assert.equal(firstRun.validationSummary.duplicateCount, 1);
    assert.equal(firstRun.validationSummary.invalidCount, 1);
    assert.equal(firstRun.validationSummary.warningCount, 2);
    assert.equal(firstRun.validationSummary.importableCount, 3);

    // Second run without force returns cached snapshot
    const secondRun = await runAndPersistBatchValidation(batch.id, userId, false, false);
    assert.equal(secondRun.cached, true);

    // Preview pagination & status filter
    const invalidPage = await getBatchPreviewPage(batch.id, userId, false, true, {
      page: 1,
      limit: 25,
      status: "invalid",
      disposition: "all",
      search: "",
    });
    assert.equal(invalidPage.rows.length, 1);
    assert.equal(invalidPage.rows[0].mapped.name, "Bad Phone User");

    // Per-row override: warning row (invalid email) can be toggled Reject / Allow; invalid (phone) row cannot
    const warningPage = await getBatchPreviewPage(batch.id, userId, false, true, {
      page: 1,
      limit: 25,
      status: "warning",
      disposition: "all",
      search: "",
    });
    const badEmailRow = warningPage.rows.find((r) => r.mapped.name === "Bad Email User")!;
    assert.equal(badEmailRow.disposition, "import");

    const rejectedOverride = await updateBatchRowDisposition(
      batch.id,
      badEmailRow.id,
      userId,
      false,
      "reject"
    );
    assert.equal(rejectedOverride.disposition, "reject");
    assert.equal(rejectedOverride.validationSummary.importableCount, 2);

    const allowedOverride = await updateBatchRowDisposition(
      batch.id,
      badEmailRow.id,
      userId,
      false,
      "allow"
    );
    assert.equal(allowedOverride.disposition, "import");
    assert.equal(allowedOverride.validationSummary.importableCount, 3);

    await assert.rejects(
      () => updateBatchRowDisposition(batch.id, invalidPage.rows[0].id, userId, false, "allow"),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 400
    );
    assert.equal(invalidPage.rows[0].disposition, "reject");

    // Search filter across name/phone/email
    const searchPage = await getBatchPreviewPage(batch.id, userId, false, true, {
      page: 1,
      limit: 25,
      status: "all",
      disposition: "all",
      search: "warn@example.com",
    });
    assert.equal(searchPage.rows.length, 1);
    assert.equal(searchPage.rows[0].validationStatus, "warning");
    assert.equal(searchPage.rows[0].disposition, "import");

    // Disposition filter
    const skipPage = await getBatchPreviewPage(batch.id, userId, false, true, {
      page: 1,
      limit: 25,
      status: "all",
      disposition: "skip",
      search: "",
    });
    assert.equal(skipPage.rows.length, 1);
    assert.equal(skipPage.rows[0].disposition, "skip");

    // Update import rules (e.g. switch possibleDuplicateAction -> skip)
    const rulesUpdated = await updateBatchImportRules(batch.id, userId, false, {
      repeatedExternalIdAction: "skip",
      inFileDuplicateAction: "skip",
      possibleDuplicateAction: "skip",
      nonCriticalValidationAction: "allow",
      overwriteExistingLeads: false,
    });
    assert.equal(rulesUpdated.importRules.possibleDuplicateAction, "skip");
    assert.deepEqual(rulesUpdated.validationSummary.dispositionSummary, {
      willImport: 3,
      willFlag: 0,
      willSkip: 1,
      willReject: 1,
    });

    // Switch nonCriticalValidationAction -> reject
    const rejectWarnRules = await updateBatchImportRules(batch.id, userId, false, {
      repeatedExternalIdAction: "skip",
      inFileDuplicateAction: "skip",
      possibleDuplicateAction: "skip",
      nonCriticalValidationAction: "reject",
      overwriteExistingLeads: false,
    });
    assert.deepEqual(rejectWarnRules.validationSummary.dispositionSummary, {
      willImport: 1,
      willFlag: 0,
      willSkip: 1,
      willReject: 3,
    });

    // Switch back to allow so row inspection sees disposition = "import"
    await updateBatchImportRules(batch.id, userId, false, {
      repeatedExternalIdAction: "skip",
      inFileDuplicateAction: "skip",
      possibleDuplicateAction: "skip",
      nonCriticalValidationAction: "allow",
      overwriteExistingLeads: false,
    });

    // Row inspection
    const inspected = await getBatchRowInspection(batch.id, searchPage.rows[0].id, userId, false, true);
    assert.equal(inspected.rowNumber, 5);
    assert.equal(inspected.disposition, "import");
    assert.equal(inspected.rawData.Priority, "Urgent");
    assert.ok(inspected.issues.some((i) => i.code === "UNSUPPORTED_PRIORITY"));

    // Updating mapping invalidates previous validation snapshot
    await saveBatchColumnMapping(batch.id, userId, false, {
      mappings: { Name: "name", Phone: "phone", Email: "email" },
    });

    const thirdRun = await runAndPersistBatchValidation(batch.id, userId, false, false);
    assert.equal(thirdRun.cached, false);
    assert.equal(thirdRun.validationSummary.warningCount, 1);
    assert.equal(thirdRun.validationSummary.validCount, 2);
  });
});
