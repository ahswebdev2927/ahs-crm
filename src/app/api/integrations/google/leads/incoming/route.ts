import { NextRequest } from "next/server";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import { googleIncomingLeadsQuerySchema } from "@/features/advertising/schemas/google-lead.schema";
import { getGoogleIncomingLeadsPreview } from "@/features/advertising/services/google-lead-retrieval.service";

export const GET = withErrorHandling(async (req: NextRequest) => {
  await checkPermission(ADVERTISING_PERMISSIONS.VIEW);

  const searchParams = req.nextUrl.searchParams;
  const parsed = googleIncomingLeadsQuerySchema.safeParse({
    status: searchParams.get("status") ?? undefined,
    search: searchParams.get("search") ?? undefined,
    page: searchParams.get("page") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    throw new AppError(
      "Invalid Google incoming leads query parameters.",
      400,
      "VALIDATION_ERROR",
      undefined,
      parsed.error.flatten().fieldErrors as Record<string, string[]>
    );
  }

  const data = await getGoogleIncomingLeadsPreview(parsed.data);

  return successResponse({
    statusCode: 200,
    message: "Google incoming leads retrieved.",
    data,
  });
});
