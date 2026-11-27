import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { checkAnyPermission } from "@/features/auth/services/authorization.service";
import { inspectSpreadsheet } from "@/features/advertising/services/file-parser.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { AppError } from "@/lib/errors/AppError";

export const POST = withErrorHandling(async (request: NextRequest) => {
  await checkAnyPermission([
    ADVERTISING_PERMISSIONS.IMPORT,
    ADVERTISING_PERMISSIONS.MANAGE,
  ]);

  const formData = await request.formData();
  const file = formData.get("file");

  if (!file || !(file instanceof File)) {
    throw new AppError("No valid file provided for inspection.", 400, "MISSING_FILE");
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  const inspection = await inspectSpreadsheet(buffer, file.name);

  return successResponse({
    statusCode: 200,
    message: "Spreadsheet inspected successfully.",
    data: inspection,
  });
});
