import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/db";
import { users, leads, adImportRows, adCampaigns } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  createDraftImportBatch,
  lockBatchForUpload,
  stageUnifiedRowsInChunks,
  saveBatchColumnMapping,
  runAndPersistBatchValidation,
  getImportBatchById,
  lockBatchForProcessing,
  resetRowsForRetry,
  getActionableImportRows,
} from "../repositories/import.repository";
import {
  confirmAndStartImport,
  retryFailedImportRows,
  runImportBatchProcessing,
} from "./import-processing.service";
import { ingestLead } from "./lead-intake.service";
import { IMPORT_BATCH_STATUS, IMPORT_ROW_STATUS } from "../constants";

describe("Phase 1.6 - Import Processing Service Tests", async () => {
  const activeUser = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, "active"))
    .limit(1)
    .get();

  const userId = activeUser?.id || "test-user-system";
  const uniqueSuffix = Date.now().toString().slice(-6);

  async function createValidatedBatch(
    fileName: string,
    rows: Array<Record<string, string>>
  ) {
    const batch = await createDraftImportBatch({
      fileName,
      fileSize: 2048,
      userId,
    });
    await lockBatchForUpload(batch.id, userId, 2048, fileName);
    await stageUnifiedRowsInChunks(
      batch.id,
      rows.map((rawData, idx) => ({
        sheetName: "Sheet1",
        rowNumber: idx + 2,
        rawData,
      })),
      { selectedSheet: "Sheet1", headerRowNumber: 1 }
    );

    await saveBatchColumnMapping(
      batch.id,
      userId,
      true,
      {
        mappings: {
          "Full Name": "name",
          Phone: "phone",
          Email: "email",
          Campaign: "campaignName",
        },
      }
    );

    await runAndPersistBatchValidation(batch.id, userId, true, true);
    return batch.id;
  }

  it("rejects confirmation of unvalidated batches and enforces idempotent 409 locks", async () => {
    const draft = await createDraftImportBatch({
      fileName: `unvalidated_${uniqueSuffix}.csv`,
      fileSize: 512,
      userId,
    });
    await lockBatchForUpload(draft.id, userId, 512, draft.fileName);
    await stageUnifiedRowsInChunks(draft.id, [
      {
        sheetName: "Sheet1",
        rowNumber: 2,
        rawData: { "Full Name": "Test Lead", Phone: `98${uniqueSuffix}01` },
      },
    ]);

    await assert.rejects(
      () => confirmAndStartImport(draft.id, userId, true),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "BATCH_NOT_VALIDATED"
    );

    // Lock into processing manually to verify 409 conflict
    const validBatchId = await createValidatedBatch(`lock_${uniqueSuffix}.csv`, [
      {
        "Full Name": "Lock Test",
        Phone: `98${uniqueSuffix}02`,
        Email: `lock.${uniqueSuffix}@example.in`,
        Campaign: "",
      },
    ]);

    const locked = await lockBatchForProcessing(
      validBatchId,
      [IMPORT_BATCH_STATUS.STAGED],
      { stage: "queued", currentChunk: 0, totalChunks: 1 }
    );
    assert.ok(locked);

    await assert.rejects(
      () => confirmAndStartImport(validBatchId, userId, true),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "IMPORT_ALREADY_IN_PROGRESS"
    );
  });

  it("processes import, flag, skip, and reject dispositions accurately and resolves campaignId", async () => {
    const campaignName = `ImportTestCampaign_${uniqueSuffix}`;
    const campaignId = crypto.randomUUID();
    await db.insert(adCampaigns).values({
      id: campaignId,
      platform: "csv",
      externalCampaignId: `csv_${uniqueSuffix}`,
      name: campaignName,
      status: "ACTIVE",
    });

    const existingPhone = `97${uniqueSuffix}10`;
    const existingLeadId = crypto.randomUUID();
    await db.insert(leads).values({
      id: existingLeadId,
      name: "Existing CRM Lead",
      phone: existingPhone,
      priority: "medium",
      stageId: 1,
      createdById: userId,
      status: "active",
    });

    const validPhone = `97${uniqueSuffix}11`;
    const batchId = await createValidatedBatch(`dispositions_${uniqueSuffix}.csv`, [
      {
        "Full Name": "Fresh Lead",
        Phone: validPhone,
        Email: `fresh.${uniqueSuffix}@example.in`,
        Campaign: campaignName,
      },
      {
        "Full Name": "Possible Dup Lead",
        Phone: existingPhone,
        Email: "",
        Campaign: "",
      },
      {
        "Full Name": "In-File Dup Lead",
        Phone: validPhone,
        Email: "",
        Campaign: "",
      },
      {
        "Full Name": "Bad Row",
        Phone: "123",
        Email: "",
        Campaign: "",
      },
    ]);

    const locked = await lockBatchForProcessing(
      batchId,
      [IMPORT_BATCH_STATUS.STAGED],
      { stage: "queued", currentChunk: 0, totalChunks: 1 }
    );
    assert.ok(locked);

    let seenCampaignId: string | null | undefined;
    const finalized = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      ingestFn: async (payload, opts) => {
        if (payload.phone === validPhone) {
          seenCampaignId = opts.campaignId;
        }
        return await ingestLead(payload, opts);
      },
    });

    assert.equal(seenCampaignId, campaignId);
    assert.equal(finalized.importedCount, 1);
    assert.equal(finalized.duplicateCount, 2); // 1 flagged CRM dup + 1 skipped in-file dup
    assert.equal(finalized.failedCount, 1); // 1 rejected invalid row
    assert.equal(finalized.retryableFailedCount, 0);

    const updatedBatch = await getImportBatchById(batchId);
    assert.equal(updatedBatch?.status, IMPORT_BATCH_STATUS.COMPLETED);

    const rows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batchId));

    const importedRow = rows.find((r) => r.rowNumber === 2);
    const flaggedRow = rows.find((r) => r.rowNumber === 3);
    const skippedRow = rows.find((r) => r.rowNumber === 4);
    const rejectedRow = rows.find((r) => r.rowNumber === 5);

    assert.equal(importedRow?.status, IMPORT_ROW_STATUS.IMPORTED);
    assert.ok(importedRow?.crmLeadId);
    assert.equal(flaggedRow?.status, IMPORT_ROW_STATUS.DUPLICATE);
    assert.equal(flaggedRow?.crmLeadId, null);
    assert.equal(skippedRow?.status, IMPORT_ROW_STATUS.DUPLICATE);
    assert.equal(rejectedRow?.status, IMPORT_ROW_STATUS.FAILED);
  });

  it("isolates partial failures and retries only transient failed rows", async () => {
    const phoneA = `96${uniqueSuffix}21`;
    const phoneB = `96${uniqueSuffix}22`;

    const batchId = await createValidatedBatch(`partial_${uniqueSuffix}.csv`, [
      {
        "Full Name": "Lead Alpha",
        Phone: phoneA,
        Email: "",
        Campaign: "",
      },
      {
        "Full Name": "Lead Beta",
        Phone: phoneB,
        Email: "",
        Campaign: "",
      },
      {
        "Full Name": "Invalid Gamma",
        Phone: "invalid",
        Email: "",
        Campaign: "",
      },
    ]);

    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "queued",
      currentChunk: 0,
      totalChunks: 1,
    });

    // Inject transient failure for Lead Beta
    const firstRun = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      ingestFn: async (payload, opts) => {
        if (payload.phone === phoneB) {
          return {
            status: "failed",
            incomingLeadId: crypto.randomUUID(),
            crmLeadId: null,
            assignedOwnerId: null,
            isDuplicate: false,
            error: "Simulated transient DB timeout",
          };
        }
        return await ingestLead(payload, opts);
      },
    });

    assert.equal(firstRun.importedCount, 1);
    assert.equal(firstRun.failedCount, 2); // 1 transient failed + 1 rejected invalid
    assert.equal(firstRun.retryableFailedCount, 1);

    // Retry only transient failed rows
    const retryCandidates = await getActionableImportRows(batchId, "retry");
    assert.equal(retryCandidates.length, 1);

    await lockBatchForProcessing(
      batchId,
      [IMPORT_BATCH_STATUS.COMPLETED],
      { stage: "queued", mode: "retry", currentChunk: 0, totalChunks: 1 }
    );
    await resetRowsForRetry(
      batchId,
      retryCandidates.map((r) => r.id)
    );

    const retryRun = await runImportBatchProcessing(batchId, userId, {
      mode: "retry",
      rowIds: retryCandidates.map((r) => r.id),
    });

    assert.equal(retryRun.importedCount, 2);
    assert.equal(retryRun.failedCount, 1); // Only the rejected invalid row remains failed
    assert.equal(retryRun.retryableFailedCount, 0);

    // Further retry call must fail with NO_RETRYABLE_ROWS
    await assert.rejects(
      () => retryFailedImportRows(batchId, userId, true),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "NO_RETRYABLE_ROWS"
    );
  });
});
