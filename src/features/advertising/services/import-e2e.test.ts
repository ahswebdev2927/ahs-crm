import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { db } from "@/db";
import {
  users,
  leads,
  adImportBatches,
  adImportRows,
  adIncomingLeads,
  adCampaigns,
  adCampaignAssignments,
  adPlatformAccounts,
  adPlatformConnections,
} from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import {
  inspectSpreadsheet,
  parseSpreadsheetComplete,
} from "./file-parser.service";
import { validateFileBasics, validateXlsxArchive } from "./file-validator.service";
import {
  createDraftImportBatch,
  lockBatchForUpload,
  stageUnifiedRowsInChunks,
  saveBatchColumnMapping,
  runAndPersistBatchValidation,
  getImportBatchById,
  cancelImportBatch,
} from "../repositories/import.repository";
import {
  confirmAndStartImport,
  retryFailedImportRows,
} from "./import-processing.service";
import {
  DEFAULT_PIPELINE_STAGE_ID,
  FILE_UPLOAD_CONFIG,
  IMPORT_BATCH_STATUS,
  IMPORT_ROW_STATUS,
} from "../constants";

describe("Phase 1.8 — End-to-End Import Pipeline Tests", async () => {
  const activeUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, "active"))
    .limit(2);

  const userId = activeUsers[0]?.id || "test-user-system";
  const assigneeId = activeUsers[1]?.id || userId;
  const uniqueSuffix = Date.now().toString().slice(-6);

  const createdBatchIds: string[] = [];
  const createdLeadIds: string[] = [];
  const createdCampaignIds: string[] = [];
  const createdAccountIds: string[] = [];
  const createdConnectionIds: string[] = [];

  after(async () => {
    if (createdBatchIds.length > 0) {
      await db.delete(adImportRows).where(inArray(adImportRows.batchId, createdBatchIds));
      await db.delete(adImportBatches).where(inArray(adImportBatches.id, createdBatchIds));
    }
    if (createdLeadIds.length > 0) {
      await db.delete(adIncomingLeads).where(inArray(adIncomingLeads.crmLeadId, createdLeadIds));
      await db.delete(leads).where(inArray(leads.id, createdLeadIds));
    }
    if (createdCampaignIds.length > 0) {
      await db.delete(adCampaignAssignments).where(inArray(adCampaignAssignments.campaignId, createdCampaignIds));
      await db.delete(adCampaigns).where(inArray(adCampaigns.id, createdCampaignIds));
    }
    if (createdAccountIds.length > 0) {
      await db.delete(adPlatformAccounts).where(inArray(adPlatformAccounts.id, createdAccountIds));
    }
    if (createdConnectionIds.length > 0) {
      await db.delete(adPlatformConnections).where(inArray(adPlatformConnections.id, createdConnectionIds));
    }
  });

  async function waitForBatchCompletion(batchId: string) {
    for (let i = 0; i < 100; i++) {
      const b = await getImportBatchById(batchId);
      if (b && (b.status === IMPORT_BATCH_STATUS.COMPLETED || b.status === IMPORT_BATCH_STATUS.FAILED)) {
        return b;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for batch ${batchId} to complete`);
  }

  async function setupTestCampaign(campaignName: string) {
    const campId = crypto.randomUUID();
    createdCampaignIds.push(campId);

    await db.insert(adCampaigns).values({
      id: campId,
      accountId: null,
      externalCampaignId: `ext-camp-${campId.slice(0, 8)}`,
      name: campaignName,
      status: "ACTIVE",
      platform: "csv",
    });
    await db.insert(adCampaignAssignments).values({
      id: crypto.randomUUID(),
      campaignId: campId,
      method: "single",
      userId: assigneeId,
      allocatedPercentage: 100,
      isActive: true,
    });

    return campId;
  }

  it("1. CSV upload -> map -> validate -> process -> creates CRM leads with source attribution, assignment & Kanban stage", async () => {
    const campName = `E2E CSV Camp ${uniqueSuffix}`;
    const campId = await setupTestCampaign(campName);

    const csv = [
      "Client Name,Mobile,Work Email,Ad Campaign,Notes",
      `Aarav E2E,+919800${uniqueSuffix.slice(0, 6)}01,aarav.${uniqueSuffix}@example.com,${campName},Interested in solar`,
      `Invalid Row,,bad-email,${campName},Missing phone`,
    ].join("\n");

    const buffer = Buffer.from(csv, "utf-8");
    const parsed = await parseSpreadsheetComplete(buffer, "leads.csv");
    assert.equal(parsed.totalRows, 2);

    const batch = await createDraftImportBatch({
      fileName: "leads.csv",
      fileSize: buffer.length,
      userId,
    });
    createdBatchIds.push(batch.id);

    await lockBatchForUpload(batch.id, userId, buffer.length, "leads.csv");
    await stageUnifiedRowsInChunks(
      batch.id,
      parsed.flattenedRows.map((r) => ({
        sheetName: r.sheetName,
        rowNumber: r.rowNumber,
        rawData: r.rawData,
      })),
      { selectedSheet: parsed.selectedSheet, headerRowNumber: parsed.headerRowNumber }
    );

    await saveBatchColumnMapping(batch.id, userId, true, {
      mappings: {
        "Client Name": "name",
        Mobile: "phone",
        "Work Email": "email",
        "Ad Campaign": "campaignName",
        Notes: "notes",
      },
    });

    await runAndPersistBatchValidation(batch.id, userId, true);
    await confirmAndStartImport(batch.id, userId, true);
    const updated = await waitForBatchCompletion(batch.id);
    assert.equal(updated?.status, IMPORT_BATCH_STATUS.COMPLETED);
    assert.equal(updated?.importedCount, 1);
    assert.equal(updated?.failedCount, 1); // 1 invalid row rejected

    const rows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch.id));
    const importedRow = rows.find((r) => r.status === IMPORT_ROW_STATUS.IMPORTED);
    assert.ok(importedRow?.crmLeadId);
    createdLeadIds.push(importedRow.crmLeadId);

    const [createdLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, importedRow.crmLeadId))
      .limit(1);

    assert.ok(createdLead);
    assert.equal(createdLead.stageId, DEFAULT_PIPELINE_STAGE_ID); // Kanban "New Lead"
    assert.equal(createdLead.ownerId, assigneeId);
    assert.ok(createdLead.source?.includes(campName));

    const [incoming] = await db
      .select()
      .from(adIncomingLeads)
      .where(eq(adIncomingLeads.crmLeadId, createdLead.id))
      .limit(1);
    assert.equal(incoming?.campaignId, campId);
  });

  it("2. XLSX upload with multiple worksheets & custom header row selection", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet1 = workbook.addWorksheet("Summary");
    sheet1.addRow(["Report Title", "2026"]);

    const sheet2 = workbook.addWorksheet("Meta Leads");
    sheet2.addRow(["Generated Export"]); // Row 1 (banner)
    sheet2.addRow(["Lead Name", "Phone Number", "City"]); // Row 2 (header)
    sheet2.addRow(["Priya XLSX", `+919811${uniqueSuffix.slice(0, 6)}02`, "Pune"]);

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const inspected = await inspectSpreadsheet(buffer, "multi-sheet.xlsx");
    assert.equal(inspected.sheets.length, 2);
    assert.equal(inspected.sheets[1].name, "Meta Leads");

    const parsed = await parseSpreadsheetComplete(buffer, "multi-sheet.xlsx", {
      selectedSheet: "Meta Leads",
      headerRowNumber: 2,
    });
    assert.equal(parsed.totalRows, 1);
    assert.equal(parsed.flattenedRows[0].rawData["Lead Name"], "Priya XLSX");
    assert.equal(parsed.flattenedRows[0].rowNumber, 3);
  });

  it("3. Large file within configured limits (1,100 rows) stages and processes cleanly", async () => {
    const header = "Full Name,Phone";
    const lines = [header];
    for (let i = 0; i < FILE_UPLOAD_CONFIG.MAX_ROW_COUNT; i++) {
      const phoneSuffix = String(i).padStart(4, "0");
      lines.push(`Bulk Lead ${i},+9199${uniqueSuffix.slice(0, 4)}${phoneSuffix}`);
    }
    const buffer = Buffer.from(lines.join("\n"), "utf-8");
    const parsed = await parseSpreadsheetComplete(buffer, "bulk-1100.csv");
    assert.equal(parsed.totalRows, 1100);

    const batch = await createDraftImportBatch({
      fileName: "bulk-1100.csv",
      fileSize: buffer.length,
      userId,
    });
    createdBatchIds.push(batch.id);

    await lockBatchForUpload(batch.id, userId, buffer.length, "bulk-1100.csv");
    await stageUnifiedRowsInChunks(
      batch.id,
      parsed.flattenedRows.map((r) => ({
        sheetName: r.sheetName,
        rowNumber: r.rowNumber,
        rawData: r.rawData,
      })),
      { selectedSheet: parsed.selectedSheet, headerRowNumber: parsed.headerRowNumber }
    );

    const stagedBatch = await getImportBatchById(batch.id);
    assert.equal(stagedBatch?.status, IMPORT_BATCH_STATUS.STAGED);
    assert.equal(stagedBatch?.totalRows, 1100);
  });

  it("4. Malformed files and oversized uploads are rejected", async () => {
    assert.throws(() =>
      validateFileBasics({ name: "malware.exe", size: 1024, type: "application/octet-stream" })
    );
    assert.throws(() =>
      validateFileBasics({
        name: "huge.csv",
        size: FILE_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES + 1,
        type: "text/csv",
      })
    );
    assert.throws(() => validateXlsxArchive(Buffer.from("not-a-zip-archive")));

    const overLimitCsv = ["Name,Phone", ...Array.from({ length: 1101 }, (_, i) => `User ${i},980000${i}`)].join("\n");
    await assert.rejects(() =>
      parseSpreadsheetComplete(Buffer.from(overLimitCsv), "overlimit.csv")
    );
  });

  it("5. Duplicate records, repeated import attempts, and double-confirm / cancel guards", async () => {
    const phone = `+919822${uniqueSuffix.slice(0, 6)}05`;
    const batch1 = await createDraftImportBatch({
      fileName: "dup-1.csv",
      fileSize: 512,
      userId,
    });
    createdBatchIds.push(batch1.id);
    await lockBatchForUpload(batch1.id, userId, 512, "dup-1.csv");
    await stageUnifiedRowsInChunks(
      batch1.id,
      [
        { sheetName: "Sheet1", rowNumber: 2, rawData: { Name: "First", Phone: phone } },
        { sheetName: "Sheet1", rowNumber: 3, rawData: { Name: "Within Dup", Phone: phone } },
      ],
      { selectedSheet: "Sheet1", headerRowNumber: 1 }
    );
    await saveBatchColumnMapping(batch1.id, userId, true, {
      mappings: { Name: "name", Phone: "phone" },
    });
    await runAndPersistBatchValidation(batch1.id, userId, true);
    await confirmAndStartImport(batch1.id, userId, true);
    const doneBatch = await waitForBatchCompletion(batch1.id);

    const rows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch1.id));
    for (const r of rows) {
      if (r.crmLeadId) createdLeadIds.push(r.crmLeadId);
    }

    assert.equal(doneBatch?.importedCount, 1);
    assert.equal(doneBatch?.duplicateCount, 1);

    // Double confirm should fail with 409
    await assert.rejects(
      () => confirmAndStartImport(batch1.id, userId, true),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 409
    );

    // Cancel completed batch should fail with 409
    await assert.rejects(
      () => cancelImportBatch(batch1.id, userId),
      (err: unknown) => err instanceof Error && "statusCode" in err && (err as { statusCode: number }).statusCode === 409
    );
  });

  it("6. Partial failure recovery via retryFailedImportRows without duplicating successful rows", async () => {
    const batch = await createDraftImportBatch({
      fileName: "partial-fail.csv",
      fileSize: 512,
      userId,
    });
    createdBatchIds.push(batch.id);
    await lockBatchForUpload(batch.id, userId, 512, "partial-fail.csv");
    await stageUnifiedRowsInChunks(
      batch.id,
      [
        { sheetName: "Sheet1", rowNumber: 2, rawData: { Name: "Good Row", Phone: `+919833${uniqueSuffix.slice(0, 6)}06` } },
        { sheetName: "Sheet1", rowNumber: 3, rawData: { Name: "Retry Row", Phone: `+919833${uniqueSuffix.slice(0, 6)}07` } },
      ],
      { selectedSheet: "Sheet1", headerRowNumber: 1 }
    );
    await saveBatchColumnMapping(batch.id, userId, true, {
      mappings: { Name: "name", Phone: "phone" },
    });
    await runAndPersistBatchValidation(batch.id, userId, true);

    await confirmAndStartImport(batch.id, userId, true);
    await waitForBatchCompletion(batch.id);

    const rows = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch.id));
    for (const r of rows) {
      if (r.crmLeadId) createdLeadIds.push(r.crmLeadId);
    }

    // Simulate a transient failure on row 3
    const row3 = rows.find((r) => r.rowNumber === 3)!;
    await db
      .update(adImportRows)
      .set({
        status: IMPORT_ROW_STATUS.FAILED,
        crmLeadId: null,
        errorMessage: "Simulated transient timeout",
      })
      .where(eq(adImportRows.id, row3.id));

    await retryFailedImportRows(batch.id, userId, true, [row3.id]);
    const retriedBatch = await waitForBatchCompletion(batch.id);
    assert.equal(retriedBatch?.status, IMPORT_BATCH_STATUS.COMPLETED);
    assert.equal(retriedBatch?.importedCount, 1);
    assert.equal(retriedBatch?.duplicateCount, 1); // row 3 matched existing CRM lead on retry
    assert.equal(retriedBatch?.failedCount, 0);
  });

  it("7. Allows invalid email row into CRM with null email and preserves original value in notes", async () => {
    const batch = await createDraftImportBatch({
      fileName: "invalid-email-allow.csv",
      fileSize: 512,
      userId,
    });
    createdBatchIds.push(batch.id);
    await lockBatchForUpload(batch.id, userId, 512, "invalid-email-allow.csv");
    await stageUnifiedRowsInChunks(
      batch.id,
      [
        {
          sheetName: "Sheet1",
          rowNumber: 2,
          rawData: {
            Name: "Invalid Email Allowed",
            Phone: `+919844${uniqueSuffix.slice(0, 6)}08`,
            Email: "not-an-email",
            Notes: "Original note",
          },
        },
      ],
      { selectedSheet: "Sheet1", headerRowNumber: 1 }
    );
    await saveBatchColumnMapping(batch.id, userId, true, {
      mappings: { Name: "name", Phone: "phone", Email: "email", Notes: "notes" },
    });
    await runAndPersistBatchValidation(batch.id, userId, true);
    await confirmAndStartImport(batch.id, userId, true);
    const done = await waitForBatchCompletion(batch.id);

    assert.equal(done?.status, IMPORT_BATCH_STATUS.COMPLETED);
    assert.equal(done?.importedCount, 1);

    const [row] = await db
      .select()
      .from(adImportRows)
      .where(eq(adImportRows.batchId, batch.id))
      .limit(1);
    assert.ok(row?.crmLeadId);
    createdLeadIds.push(row.crmLeadId);

    const [lead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, row.crmLeadId))
      .limit(1);
    assert.equal(lead?.email, null);
    assert.ok(lead?.notes?.includes("not-an-email"));
  });
});
