import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandling } from "@/lib/api/withErrorHandling";
import { successResponse } from "@/lib/api/response";
import { AppError } from "@/lib/errors/AppError";
import { checkPermission } from "@/features/auth/services/authorization.service";
import { ADVERTISING_PERMISSIONS } from "@/features/advertising/constants";
import {
  assertMetaMockModeEnabled,
  META_MOCK_SCENARIOS,
} from "@/features/advertising/services/__mocks__/meta-mock-config";
import {
  getMetaMockStatusSummary,
  resetMockMetaEnvironment,
  seedMockMetaEnvironment,
  simulateMockWebhookAndProcess,
  updateMockScenario,
} from "@/features/advertising/services/__mocks__/meta-mock-control.service";

const mockControlActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_scenario"),
    scenario: z.enum(META_MOCK_SCENARIOS),
    transientFailures: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    action: z.literal("simulate_webhook"),
    leadgenId: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.literal("seed_mock_data"),
  }),
  z.object({
    action: z.literal("reset_mock_data"),
  }),
]);

async function requireSuperAdminMockAccess() {
  assertMetaMockModeEnabled();
  const user = await checkPermission(ADVERTISING_PERMISSIONS.MANAGE);
  if (user.role.code !== "super_admin") {
    throw new AppError(
      "Only SuperAdmin can manage the Meta Mock Environment.",
      403,
      "FORBIDDEN"
    );
  }
  return user;
}

export const GET = withErrorHandling(async () => {
  await requireSuperAdminMockAccess();
  const summary = await getMetaMockStatusSummary();
  return successResponse({ data: summary, message: "Mock status retrieved." });
});

export const POST = withErrorHandling(async (request: NextRequest) => {
  const user = await requireSuperAdminMockAccess();
  const body = await request.json().catch(() => null);
  const parsed = mockControlActionSchema.safeParse(body);

  if (!parsed.success) {
    throw new AppError("Invalid mock control request.", 400, "VALIDATION_ERROR");
  }

  const data = parsed.data;

  if (data.action === "set_scenario") {
    const result = updateMockScenario(data.scenario, data.transientFailures);
    return successResponse({ data: result, message: "Mock scenario updated." });
  }

  if (data.action === "simulate_webhook") {
    const result = await simulateMockWebhookAndProcess(data.leadgenId);
    return successResponse({ data: result, message: "Simulated webhook processed." });
  }

  if (data.action === "seed_mock_data") {
    const result = await seedMockMetaEnvironment(user.id);
    return successResponse({ data: result, message: "Mock Meta environment seeded." });
  }

  const result = await resetMockMetaEnvironment();
  return successResponse({ data: result, message: "Mock Meta data reset." });
});
