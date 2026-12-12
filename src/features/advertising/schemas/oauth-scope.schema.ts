import { z } from "zod";

/**
 * Explicit ownership scope for advertising platform connections and OAuth state.
 * Callers must pass an explicit scope; omitted scopes must never silently default to AHS.
 */
export const platformOwnershipScopeSchema = z.discriminatedUnion("ownershipType", [
  z.object({
    ownershipType: z.literal("ahs"),
    customerId: z.null(),
  }),
  z.object({
    ownershipType: z.literal("client"),
    customerId: z.string().trim().min(1, "Customer ID is required for client-owned connections."),
  }),
]);

export type PlatformOwnershipScope = z.infer<typeof platformOwnershipScopeSchema>;

export const oauthProviderSchema = z.enum(["meta", "google"]);
export type OAuthProvider = z.infer<typeof oauthProviderSchema>;
