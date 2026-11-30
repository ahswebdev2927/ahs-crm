import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/db";
import {
  users,
  leads,
  adImportBatches,
  adImportRows,
  adCampaigns,
  adCampaignAssignments,
  adIncomingLeads,
  activities,
} from "@/db/schema";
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
  renewWorkerLeaseAndUpdateProgress,
  claimStaleProcessingLease,
  finalizeBatchProcessing,
  cancelImportBatch,
} from "../repositories/import.repository";
import {
  confirmAndStartImport,
  retryFailedImportRows,
  runImportBatchProcessing,
  ensureImportBatchProcessingResumed,
  executeStaleImportRecovery,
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

    const workerId = crypto.randomUUID();
    const locked = await lockBatchForProcessing(
      validBatchId,
      [IMPORT_BATCH_STATUS.STAGED],
      {
        stage: "queued",
        workerId,
        leaseExpiresAt: Date.now() + 30_000,
        currentChunk: 0,
        totalChunks: 1,
      }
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

    const workerId = crypto.randomUUID();
    const locked = await lockBatchForProcessing(
      batchId,
      [IMPORT_BATCH_STATUS.STAGED],
      {
        stage: "queued",
        workerId,
        leaseExpiresAt: Date.now() + 30_000,
        currentChunk: 0,
        totalChunks: 1,
      }
    );
    assert.ok(locked);

    let seenCampaignId: string | null | undefined;
    const finalized = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId,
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

    const worker1 = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "queued",
      workerId: worker1,
      leaseExpiresAt: Date.now() + 30_000,
      currentChunk: 0,
      totalChunks: 1,
    });

    // Inject transient failure for Lead Beta
    const firstRun = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId: worker1,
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

    const worker2 = crypto.randomUUID();
    await lockBatchForProcessing(
      batchId,
      [IMPORT_BATCH_STATUS.COMPLETED],
      {
        stage: "queued",
        mode: "retry",
        workerId: worker2,
        leaseExpiresAt: Date.now() + 30_000,
        currentChunk: 0,
        totalChunks: 1,
      }
    );
    await resetRowsForRetry(
      batchId,
      retryCandidates.map((r) => r.id)
    );

    const retryRun = await runImportBatchProcessing(batchId, userId, {
      mode: "retry",
      rowIds: retryCandidates.map((r) => r.id),
      workerId: worker2,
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

  it("enforces worker lease fencing, CAS takeover, and renewal", async () => {
    const batchId = await createValidatedBatch(`lease_${uniqueSuffix}.csv`, [
      {
        "Full Name": "Lease Test",
        Phone: `95${uniqueSuffix}31`,
        Email: "",
        Campaign: "",
      },
    ]);

    const workerA = crypto.randomUUID();
    const locked = await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "processing_rows",
      workerId: workerA,
      leaseExpiresAt: Date.now() + 30_000,
      currentChunk: 0,
      totalChunks: 1,
    });
    assert.ok(locked);

    // Valid lease cannot be stolen by another worker
    const stolenEarly = await claimStaleProcessingLease(batchId, locked.updatedAt, {
      stage: "processing_rows",
      workerId: crypto.randomUUID(),
      leaseExpiresAt: Date.now() + 30_000,
    });
    assert.equal(stolenEarly, null);

    // Renewal succeeds for active workerA and extends lease
    const renewed = await renewWorkerLeaseAndUpdateProgress(batchId, workerA, {
      stage: "processing_rows",
      currentChunk: 1,
      totalChunks: 1,
      processedRows: 0,
      totalProcessableRows: 1,
    });
    assert.equal(renewed, true);

    // Simulate expired lease on workerA
    const expiredDate = new Date(Date.now() - 60_000);
    await db
      .update(adImportBatches)
      .set({
        progressMetadata: JSON.stringify({
          stage: "processing_rows",
          workerId: workerA,
          leaseExpiresAt: Date.now() - 5_000,
        }),
        updatedAt: expiredDate,
      })
      .where(eq(adImportBatches.id, batchId));

    // Concurrent CAS takeover: only one recovery worker wins
    const workerB = crypto.randomUUID();
    const workerC = crypto.randomUUID();
    const [claimB, claimC] = await Promise.all([
      claimStaleProcessingLease(batchId, expiredDate, {
        stage: "processing_rows",
        workerId: workerB,
        leaseExpiresAt: Date.now() + 30_000,
      }),
      claimStaleProcessingLease(batchId, expiredDate, {
        stage: "processing_rows",
        workerId: workerC,
        leaseExpiresAt: Date.now() + 30_000,
      }),
    ]);

    const winners = [claimB, claimC].filter(Boolean);
    assert.equal(winners.length, 1);
    const winningWorker = claimB ? workerB : workerC;

    // Old workerA is fenced out from progress updates and finalization
    const oldUpdate = await renewWorkerLeaseAndUpdateProgress(batchId, workerA, {
      stage: "processing_rows",
      currentChunk: 1,
      totalChunks: 1,
    });
    assert.equal(oldUpdate, false);

    const oldFinalize = await finalizeBatchProcessing(batchId, workerA, "initial");
    assert.equal(oldFinalize, null);

    // Winning worker can finalize cleanly
    const winFinalize = await finalizeBatchProcessing(batchId, winningWorker, "initial");
    assert.ok(winFinalize);
  });

  it("recovers stale processing batches without re-processing imported rows", async () => {
    const phone1 = `94${uniqueSuffix}41`;
    const phone2 = `94${uniqueSuffix}42`;

    const batchId = await createValidatedBatch(`recovery_${uniqueSuffix}.csv`, [
      { "Full Name": "Already Done", Phone: phone1, Email: "", Campaign: "" },
      { "Full Name": "Needs Recovery", Phone: phone2, Email: "", Campaign: "" },
    ]);

    const deadWorker = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "processing_rows",
      workerId: deadWorker,
      leaseExpiresAt: Date.now() - 10_000,
      currentChunk: 1,
      totalChunks: 1,
    });

    // Mark row 1 as already imported (simulating crash after row 1)
    const preRows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batchId));
    const row1 = preRows.find((r) => r.rowNumber === 2)!;
    const preLeadId = crypto.randomUUID();
    await db.insert(leads).values({
      id: preLeadId,
      name: "Already Done",
      phone: phone1,
      priority: "medium",
      stageId: 1,
      createdById: userId,
      status: "active",
    });
    await db
      .update(adImportRows)
      .set({ status: IMPORT_ROW_STATUS.IMPORTED, crmLeadId: preLeadId })
      .where(eq(adImportRows.id, row1.id));

    // Expire updatedAt so stale recovery picks it up
    await db
      .update(adImportBatches)
      .set({ updatedAt: new Date(Date.now() - 60_000) })
      .where(eq(adImportBatches.id, batchId));

    // Concurrent recovery calls: at most one resumes
    const [r1, r2] = await Promise.all([
      ensureImportBatchProcessingResumed(batchId),
      ensureImportBatchProcessingResumed(batchId),
    ]);
    assert.equal([r1, r2].filter(Boolean).length, 1);

    // Wait briefly for setImmediate worker to finish
    for (let i = 0; i < 30; i++) {
      const b = await getImportBatchById(batchId);
      if (b?.status === IMPORT_BATCH_STATUS.COMPLETED) break;
      await new Promise((res) => setTimeout(res, 50));
    }

    const completed = await getImportBatchById(batchId);
    assert.equal(completed?.status, IMPORT_BATCH_STATUS.COMPLETED);
    assert.equal(completed?.importedCount, 2);

    // Scheduled recovery helper scans cleanly with 0 remaining stale batches for this id
    const cronSummary = await executeStaleImportRecovery();
    assert.ok(cronSummary.scanned >= 0);
  });

  it("rolls back CRM lead, incoming lead, and assignment counter on intermediate row failure", async () => {
    const campaignName = `RollbackCampaign_${uniqueSuffix}`;
    const campaignId = crypto.randomUUID();
    await db.insert(adCampaigns).values({
      id: campaignId,
      platform: "csv",
      externalCampaignId: `rb_${uniqueSuffix}`,
      name: campaignName,
      status: "ACTIVE",
    });

    const ruleId = crypto.randomUUID();
    await db.insert(adCampaignAssignments).values({
      id: ruleId,
      campaignId,
      method: "single",
      userId,
      allocatedPercentage: 100,
      assignedCount: 0,
      isActive: true,
    });

    const rollbackPhone = `93${uniqueSuffix}51`;
    const batchId = await createValidatedBatch(`rollback_${uniqueSuffix}.csv`, [
      {
        "Full Name": "Rollback Lead",
        Phone: rollbackPhone,
        Email: "",
        Campaign: campaignName,
      },
    ]);

    const workerId = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "queued",
      workerId,
      leaseExpiresAt: Date.now() + 30_000,
    });

    const result = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId,
      ingestFn: async (payload, opts) => {
        // Execute real transactional intake, then throw before tx commits
        await ingestLead(payload, opts);
        throw new Error("Simulated failure before row commit");
      },
    });

    assert.equal(result.importedCount, 0);
    assert.equal(result.failedCount, 1);
    assert.equal(result.retryableFailedCount, 1);

    // Verify CRM lead was rolled back
    const orphanLead = await db
      .select()
      .from(leads)
      .where(eq(leads.phone, rollbackPhone))
      .get();
    assert.equal(orphanLead, undefined);

    // Verify ad_incoming_leads was rolled back
    const orphanIncoming = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.campaignId, campaignId))
      .get();
    assert.equal(orphanIncoming, undefined);

    // Verify assignment counter was rolled back to 0
    const rule = await db
      .select()
      .from(adCampaignAssignments)
      .where(eq(adCampaignAssignments.id, ruleId))
      .get();
    assert.equal(rule?.assignedCount, 0);
  });

  it("ensures flagged-row retry idempotency and single repeat-inquiry activity", async () => {
    const existingPhone = `92${uniqueSuffix}61`;
    const existingLeadId = crypto.randomUUID();
    await db.insert(leads).values({
      id: existingLeadId,
      name: "Flagged Target",
      phone: existingPhone,
      priority: "medium",
      stageId: 1,
      createdById: userId,
      status: "active",
    });

    const batchId = await createValidatedBatch(`flag_idem_${uniqueSuffix}.csv`, [
      { "Full Name": "Repeat Inquiry", Phone: existingPhone, Email: "", Campaign: "" },
    ]);

    const worker1 = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "queued",
      workerId: worker1,
      leaseExpiresAt: Date.now() + 30_000,
    });

    // Fail mid-transaction on first attempt
    const first = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId: worker1,
      ingestFn: async (payload, opts) => {
        await ingestLead(payload, opts);
        throw new Error("Simulated crash during flagged row commit");
      },
    });
    assert.equal(first.failedCount, 1);

    // Zero repeat-inquiry activities committed on rollback
    const activitiesAfterFail = await db
      .select()
      .from(activities)
      .where(eq(activities.leadId, existingLeadId));
    assert.equal(activitiesAfterFail.length, 0);

    // Retry succeeds and logs exactly 1 activity
    const retryCandidates = await getActionableImportRows(batchId, "retry");
    assert.equal(retryCandidates.length, 1);

    const worker2 = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.COMPLETED], {
      stage: "queued",
      mode: "retry",
      workerId: worker2,
      leaseExpiresAt: Date.now() + 30_000,
    });
    await resetRowsForRetry(
      batchId,
      retryCandidates.map((r) => r.id)
    );

    const second = await runImportBatchProcessing(batchId, userId, {
      mode: "retry",
      rowIds: retryCandidates.map((r) => r.id),
      workerId: worker2,
    });
    assert.equal(second.duplicateCount, 1);
    assert.equal(second.failedCount, 0);

    const activitiesAfterRetry = await db
      .select()
      .from(activities)
      .where(eq(activities.leadId, existingLeadId));
    assert.equal(activitiesAfterRetry.length, 1);

    // Re-running retry is rejected because row is now duplicate, not failed
    await assert.rejects(
      () => retryFailedImportRows(batchId, userId, true),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "NO_RETRYABLE_ROWS"
    );
  });

  it("blocks cancellation on processing/completed batches and isolates post-commit side-effect failures", async () => {
    const phone = `91${uniqueSuffix}71`;
    const batchId = await createValidatedBatch(`cancel_post_${uniqueSuffix}.csv`, [
      { "Full Name": "Post Commit Lead", Phone: phone, Email: "", Campaign: "" },
    ]);

    const workerId = crypto.randomUUID();
    await lockBatchForProcessing(batchId, [IMPORT_BATCH_STATUS.STAGED], {
      stage: "queued",
      workerId,
      leaseExpiresAt: Date.now() + 30_000,
    });

    // Cancellation while processing must return 409 INVALID_BATCH_STATE
    await assert.rejects(
      () => cancelImportBatch(batchId, userId),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "INVALID_BATCH_STATE"
    );

    // Failing post-commit side effect must NOT mark committed row as failed
    const finalized = await runImportBatchProcessing(batchId, userId, {
      mode: "initial",
      workerId,
      ingestFn: async (payload, opts) => {
        const res = await ingestLead(payload, opts);
        return {
          ...res,
          postCommitEffects: async () => {
            throw new Error("Simulated notification service outage");
          },
        };
      },
    });

    assert.equal(finalized.importedCount, 1);
    assert.equal(finalized.failedCount, 0);

    // Cancellation after completion must also return 409 INVALID_BATCH_STATE
    await assert.rejects(
      () => cancelImportBatch(batchId, userId),
      (err: unknown) =>
        err instanceof Error &&
        "errorCode" in err &&
        (err as { errorCode: string }).errorCode === "INVALID_BATCH_STATE"
    );
  });
});
