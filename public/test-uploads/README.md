# V2 Part 1 — CSV & Excel Lead Upload Test Files

Test fixtures for the AHS CRM V2 Part 1 lead import workflow (`/advertising/import`).

> **Note:** Per `FILE_UPLOAD_CONFIG` in `src/features/advertising/constants/index.ts`, the CRM uploader accepts `.csv` and `.xlsx` (OpenXML) files up to **5 MB** and **1,100 rows**. Legacy `.xls` files are intentionally included under `edge-cases/` to test `INVALID_EXTENSION` rejection.

---

## Folder Structure

### `csv/`

| File | Rows | Purpose |
| :--- | :---: | :--- |
| `valid-leads-standard.csv` | 12 | Happy-path standard CRM headers (`Full Name`, `Phone`, `Email`, `Company`, `City`, `State`, `Address`, `Requirements`, `Notes`, `Priority`, `Campaign Name`, `Source Details`, `External Lead ID`), including Indian mobile & `+91` E.164 formats, quoted commas, and `₹` UTF-8 text. |
| `valid-leads-split-names.csv` | 10 | Tests `HEADER_ALIAS_MAP` auto-mapping using `First Name`, `Last Name`, `Mobile Number`, `Email Address`, `Organization`, `Town`, `Region`, `Inquiry`, `Remarks`, `Ad Campaign`, `Channel`, `Lead ID`. |
| `mixed-validation-leads.csv` | 15 | Exercises all `RowValidationStatus` buckets: **4 valid**, **2 warning** (`UNSUPPORTED_PRIORITY`, `UNMATCHED_CAMPAIGN`), **3 duplicate** (`IN_FILE_DUPLICATE_PHONE`, `IN_FILE_DUPLICATE_EMAIL`, `IN_FILE_DUPLICATE_EXTERNAL_ID`), and **6 invalid** (`MISSING_OR_SHORT_NAME`, `MISSING_PHONE`, `INVALID_PHONE`, `INVALID_EMAIL`, plus combined errors). |
| `large-batch-250.csv` | 250 | Unique valid rows to exercise chunked staging (`MAX_ROWS_PER_CHUNK = 220`, 2 chunks) and preview pagination (`limit = 25`, 10 pages). |

### `excel/`

| File | Sheets / Rows | Purpose |
| :--- | :---: | :--- |
| `valid-leads-standard.xlsx` | `Leads` (12 rows) | Happy-path `.xlsx` workbook with standard CRM headers. |
| `multi-sheet-offset-header.xlsx` | 3 sheets (`Summary`, `Q4_Campaign_Leads` [12 rows, header on row 4], `Split_Names_Leads` [8 rows, header on row 1]) | Tests worksheet selection and custom `headerRowNumber` offset parsing (rows 1–3 are report banner rows in `Q4_Campaign_Leads`). |
| `mixed-validation-leads.xlsx` | `Mixed_Validation` (15 rows) | Same 4 valid / 2 warning / 3 duplicate / 6 invalid mix as `mixed-validation-leads.csv`, with 10-digit phones stored as Excel numeric cells to verify cell-to-string extraction. |
| `large-batch-250.xlsx` | `Batch_250` (250 rows) | Unique valid rows in `.xlsx` format for chunked staging & pagination testing. |

### `edge-cases/`

| File | Expected Behavior |
| :--- | :--- |
| `legacy-unsupported.xls` | Rejected by `validateFileBasics` with `INVALID_EXTENSION` (only `.csv` and `.xlsx` are supported). |
| `duplicate-headers.csv` | Rejected by `parseSpreadsheet` with duplicate header error (`Phone` and `phone`). |
| `empty-file.csv` | Rejected by `validateFileBasics` with `EMPTY_FILE` (0 bytes). |
| `headers-only-no-rows.csv` | Rejected by `parseSpreadsheet` because `MIN_ROW_COUNT = 1` (0 usable data rows). |
