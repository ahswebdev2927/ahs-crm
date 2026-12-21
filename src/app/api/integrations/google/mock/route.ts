import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  assertGoogleMockModeEnabled,
  GOOGLE_MOCK_SCENARIOS,
} from "@/features/advertising/services/__mocks__/google-mock-config";
import {
  getGoogleMockStatusSummary,
  resetMockGoogleEnvironment,
  seedMockGoogleEnvironment,
  simulateMockGoogleWebhookAndProcess,
  updateGoogleMockScenario,
} from "@/features/advertising/services/__mocks__/google-mock-control.service";

const mockControlActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_scenario"),
    scenario: z.enum(GOOGLE_MOCK_SCENARIOS),
    transientFailures: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    action: z.literal("simulate_webhook"),
    leadId: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.literal("seed_mock_data"),
  }),
  z.object({
    action: z.literal("reset_mock_data"),
  }),
]);

async function requireSuperAdminMockAccess() {
  assertGoogleMockModeEnabled();
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  if (user.role.code !== "super_admin") {
    throw new AppError(
      "Only SuperAdmin can manage the Google Ads Mock Environment.",
      403,
      "FORBIDDEN"
    );
  }
  return user;
}

export const GET = withErrorHandling(async () => {
  await requireSuperAdminMockAccess();
  const summary = await getGoogleMockStatusSummary();
  return successResponse({ data: summary, message: "Google mock status retrieved." });
});

export const POST = withErrorHandling(async (request: NextRequest) => {
  const user = await requireSuperAdminMockAccess();
  const body = await request.json().catch(() => null);
  const parsed = mockControlActionSchema.safeParse(body);

  if (!parsed.success) {
    throw new AppError("Invalid Google mock control request.", 400, "VALIDATION_ERROR");
  }

  const data = parsed.data;

  if (data.action === "set_scenario") {
    const result = updateGoogleMockScenario(data.scenario, data.transientFailures);
    return successResponse({ data: result, message: "Google mock scenario updated." });
  }

  if (data.action === "simulate_webhook") {
    const result = await simulateMockGoogleWebhookAndProcess(data.leadId);
    return successResponse({
      data: result,
      message: "Simulated Google webhook processed.",
    });
  }

  if (data.action === "seed_mock_data") {
    const result = await seedMockGoogleEnvironment(user.id);
    return successResponse({ data: result, message: "Mock Google Ads environment seeded." });
  }

  const result = await resetMockGoogleEnvironment();
  return successResponse({ data: result, message: "Mock Google Ads data reset." });
});
