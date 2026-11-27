import { FILE_UPLOAD_CONFIG } from "../constants";
import { AppError } from "@/lib/errors/AppError";

export interface FileMetadataInput {
  name: string;
  size: number;
  type: string;
}

/**
 * Validates fundamental file attributes (size, extension, MIME type).
 */
export function validateFileBasics(file: FileMetadataInput): { extension: ".csv" | ".xlsx"; format: "csv" | "xlsx" } {
  if (!file || !file.name) {
    throw new AppError("No file provided for upload.", 400, "INVALID_FILE");
  }

  if (file.size <= 0) {
    throw new AppError("The uploaded file is empty (0 bytes).", 400, "EMPTY_FILE");
  }

  if (file.size > FILE_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES) {
    throw new AppError(
      `File size exceeds the 5 MB limit (file size: ${(file.size / (1024 * 1024)).toFixed(2)} MB).`,
      400,
      "FILE_TOO_LARGE"
    );
  }

  const lowerName = file.name.toLowerCase();
  const matchedExt = FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.find((ext) => lowerName.endsWith(ext));

  if (!matchedExt) {
    throw new AppError(
      `Unsupported file extension. Only ${FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.join(", ")} files are supported.`,
      400,
      "INVALID_EXTENSION"
    );
  }

  // Validate MIME type if provided and not generic octet-stream
  if (file.type && file.type !== "application/octet-stream") {
    const isAllowedMime = (FILE_UPLOAD_CONFIG.ALLOWED_MIME_TYPES as readonly string[]).includes(file.type);
    if (!isAllowedMime) {
      throw new AppError(
        `Invalid MIME type (${file.type}). Expected a CSV or XLSX spreadsheet.`,
        400,
        "INVALID_MIME_TYPE"
      );
    }
  }

  return {
    extension: matchedExt,
    format: matchedExt === ".csv" ? "csv" : "xlsx",
  };
}

/**
 * Validates ZIP archive structure for XLSX files before passing to workbook parser.
 * Checks magic bytes, zip directory boundaries, entry limits, and mandatory XML files.
 */
export function validateXlsxArchive(buffer: Buffer): void {
  if (!buffer || buffer.length < 4) {
    throw new AppError("Invalid or corrupted file content.", 400, "INVALID_FILE_CONTENT");
  }

  // 1. Magic bytes check: 50 4B 03 04 (PK\x03\x04)
  const magic = FILE_UPLOAD_CONFIG.MAGIC_BYTES.XLSX;
  if (
    buffer[0] !== magic[0] ||
    buffer[1] !== magic[1] ||
    buffer[2] !== magic[2] ||
    buffer[3] !== magic[3]
  ) {
    throw new AppError(
      "File header does not match a valid Excel (.xlsx) OpenXML archive.",
      400,
      "INVALID_XLSX_SIGNATURE"
    );
  }

  // 2. Scan ZIP local file headers (0x04034b50) to verify entries, decompressed bounds, and mandatory files
  let offset = 0;
  let entryCount = 0;
  let totalUncompressedSize = 0;
  const foundEntries = new Set<string>();

  while (offset + 30 <= buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature === 0x04034b50) {
      // Local file header
      entryCount++;
      if (entryCount > FILE_UPLOAD_CONFIG.MAX_ZIP_ENTRIES) {
        throw new AppError(
          `XLSX archive contains more than ${FILE_UPLOAD_CONFIG.MAX_ZIP_ENTRIES} entries, exceeding safety limit.`,
          400,
          "XLSX_EXCESSIVE_ENTRIES"
        );
      }

      const compressedSize = buffer.readUInt32LE(offset + 18);
      const uncompressedSize = buffer.readUInt32LE(offset + 22);
      const fileNameLen = buffer.readUInt16LE(offset + 26);
      const extraFieldLen = buffer.readUInt16LE(offset + 28);

      totalUncompressedSize += uncompressedSize;
      if (totalUncompressedSize > FILE_UPLOAD_CONFIG.MAX_DECOMPRESSED_SIZE_BYTES) {
        throw new AppError(
          "XLSX decompressed size exceeds the 25 MB safety limit.",
          400,
          "XLSX_DECOMPRESSED_LIMIT_EXCEEDED"
        );
      }

      if (compressedSize > 0 && uncompressedSize / compressedSize > FILE_UPLOAD_CONFIG.MAX_DECOMPRESSED_RATIO) {
        throw new AppError(
          "XLSX archive decompression ratio exceeds safety thresholds (possible zip bomb).",
          400,
          "XLSX_DECOMPRESSION_RATIO_EXCEEDED"
        );
      }

      const nameStart = offset + 30;
      if (nameStart + fileNameLen <= buffer.length) {
        const entryName = buffer.toString("utf8", nameStart, nameStart + fileNameLen);
        foundEntries.add(entryName);
      }

      // Advance to next record: header (30) + name + extra + compressed size
      offset += 30 + fileNameLen + extraFieldLen + compressedSize;
    } else {
      // Advance to find next signature or central directory (0x02014b50)
      offset++;
    }
  }

  // 3. Verify mandatory OpenXML entries exist
  for (const requiredEntry of FILE_UPLOAD_CONFIG.REQUIRED_XLSX_ENTRIES) {
    if (!foundEntries.has(requiredEntry)) {
      throw new AppError(
        `Corrupted Excel archive: missing required component (${requiredEntry}).`,
        400,
        "XLSX_MISSING_REQUIRED_COMPONENT"
      );
    }
  }
}

/**
 * Returns a canonical, deterministic JSON string with keys sorted alphabetically.
 * Used for reliable idempotency data equality comparison.
 */
export function canonicalJsonStringify(obj: Record<string, unknown>): string {
  if (obj === null || typeof obj !== "object") {
    return JSON.stringify(obj);
  }

  const sortedKeys = Object.keys(obj).sort();
  const sortedObj: Record<string, unknown> = {};

  for (const key of sortedKeys) {
    const value = obj[key];
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      sortedObj[key] = JSON.parse(canonicalJsonStringify(value as Record<string, unknown>));
    } else {
      sortedObj[key] = value;
    }
  }

  return JSON.stringify(sortedObj);
}

/**
 * Validates CSV buffer encoding (rejects null bytes / invalid UTF-8) and strips UTF-8 BOM.
 */
export function validateCsvEncoding(buffer: Buffer): string {
  if (!buffer || buffer.length === 0) {
    throw new AppError("The uploaded CSV file is empty (0 bytes).", 400, "EMPTY_FILE");
  }

  if (buffer.includes(0x00)) {
    throw new AppError(
      "Invalid CSV file: binary null bytes detected. Please upload a valid UTF-8 CSV file.",
      400,
      "MALFORMED_CSV_ENCODING"
    );
  }

  let decoded: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    decoded = decoder.decode(buffer);
  } catch {
    throw new AppError(
      "Invalid file encoding: CSV files must be UTF-8 encoded.",
      400,
      "INVALID_UTF8_ENCODING"
    );
  }

  // Strip UTF-8 BOM (\uFEFF) commonly added by Excel CSV UTF-8 exports
  if (decoded.charCodeAt(0) === 0xfeff) {
    decoded = decoded.slice(1);
  }

  return decoded;
}

/**
 * Formula injection escaping utility applied strictly at output boundaries (e.g., CSV export reports).
 * Never mutates or alters raw database records.
 */
export function escapeFormulaInjection(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}
