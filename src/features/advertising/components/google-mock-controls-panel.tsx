"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FlaskConical, Play, RotateCcw, Database } from "lucide-react";

const SCENARIO_LABELS: Array<{ value: string; label: string }> = [
  { value: "healthy", label: "Healthy (Normal Responses)" },
  { value: "empty_results", label: "Empty Results" },
  { value: "partial_results", label: "Partial Results (1 Page / Limited Accounts)" },
  { value: "rate_limited", label: "Rate Limited (HTTP 429 RESOURCE_EXHAUSTED)" },
  { value: "token_expired", label: "Token Expired (HTTP 401 UNAUTHENTICATED)" },
  { value: "permission_denied", label: "Permission Denied (HTTP 403 USER_PERMISSION_DENIED)" },
  { value: "access_level_test_only", label: "Test Access Only (DEVELOPER_TOKEN_NOT_APPROVED)" },
  { value: "transient_server_error", label: "Transient Server Error (HTTP 503 UNAVAILABLE)" },
  { value: "network_timeout", label: "Network Timeout (AbortError)" },
  { value: "invalid_page_token", label: "Invalid Page Token (HTTP 400 INVALID_ARGUMENT)" },
];

interface GoogleMockStatusPayload {
  mockModeEnabled: boolean;
  scenario: string;
  mockConnectionsCount: number;
  mockIncomingLeadsCount: number;
  availableSyntheticLeads: Array<{ id: string; label: string }>;
}

interface GoogleMockControlsPanelProps {
  onEnvironmentUpdated: () => Promise<void>;
}

export function GoogleMockControlsPanel({
  onEnvironmentUpdated,
}: GoogleMockControlsPanelProps) {
  const [status, setStatus] = React.useState<GoogleMockStatusPayload | null>(null);
  const [selectedLeadId, setSelectedLeadId] = React.useState("glead_mock_01_complete");
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const loadStatus = React.useCallback(async () => {
    const res = await fetch("/api/integrations/google/mock", { cache: "no-store" });
    const json = (await res.json().catch(() => null)) as {
      status?: boolean;
      data?: GoogleMockStatusPayload;
    } | null;
    if (res.ok && json?.status && json.data) {
      setStatus(json.data);
    }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/integrations/google/mock", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { status?: boolean; data?: GoogleMockStatusPayload } | null) => {
        if (!cancelled && json?.status && json.data) {
          setStatus(json.data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function runAction(
    actionKey: string,
    body: Record<string, unknown>,
    successMsg: string
  ) {
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const res = await fetch("/api/integrations/google/mock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !json?.status) {
        setFeedback({
          type: "error",
          text: json?.message ?? "Google mock control action failed.",
        });
        return;
      }

      setFeedback({ type: "success", text: successMsg });
      await loadStatus();
      await onEnvironmentUpdated();
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while communicating with Google mock control endpoint.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <Card className="border-amber-500/40 bg-amber-500/[0.03] shadow-2xs">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <CardTitle className="text-sm font-semibold">
              Google Ads Mock Environment Controls (Development Only)
            </CardTitle>
            <Badge
              variant="outline"
              className="text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-300"
            >
              SuperAdmin Only
            </Badge>
          </div>
          {status && (
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span>Mock Connections: {status.mockConnectionsCount}</span>
              <span>•</span>
              <span>Mock Incoming Leads: {status.mockIncomingLeadsCount}</span>
            </div>
          )}
        </div>
        <CardDescription className="text-xs">
          Switch deterministic Google Ads API scenarios, simulate Lead Form webhooks, or seed/reset isolated mock MCC records without affecting real Google connections.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-3">
        {feedback && (
          <Alert
            variant={feedback.type === "error" ? "destructive" : "default"}
            className="py-2"
          >
            <AlertDescription className="text-xs">{feedback.text}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label
              htmlFor="google-mock-scenario-select"
              className="text-xs font-medium text-foreground"
            >
              Google Ads API Scenario
            </label>
            <select
              id="google-mock-scenario-select"
              className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs"
              value={status?.scenario ?? "healthy"}
              disabled={busyAction !== null}
              onChange={(e) =>
                void runAction(
                  "set_scenario",
                  { action: "set_scenario", scenario: e.target.value },
                  `Google mock scenario switched to ${e.target.value}.`
                )
              }
            >
              {SCENARIO_LABELS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="google-mock-lead-select"
              className="text-xs font-medium text-foreground"
            >
              Simulate Lead Form Webhook
            </label>
            <div className="flex items-center gap-2">
              <select
                id="google-mock-lead-select"
                className="flex-1 h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                value={selectedLeadId}
                disabled={busyAction !== null}
                onChange={(e) => setSelectedLeadId(e.target.value)}
              >
                {(status?.availableSyntheticLeads ?? [
                  { id: "glead_mock_01_complete", label: "glead_mock_01_complete" },
                ]).map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {lead.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                className="h-8 text-xs gap-1.5 shrink-0"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    "simulate_webhook",
                    { action: "simulate_webhook", leadId: selectedLeadId },
                    `Simulated Google webhook & pipeline run completed for ${selectedLeadId}.`
                  )
                }
              >
                <Play className="h-3 w-3" />
                <span>Send Webhook</span>
              </Button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction(
                "seed_mock_data",
                { action: "seed_mock_data" },
                "Isolated mock Google MCC, child accounts, and hierarchy seeded."
              )
            }
          >
            <Database className="h-3.5 w-3.5" />
            <span>Seed / Reseed Mock Assets</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5 text-destructive hover:text-destructive"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction(
                "reset_mock_data",
                { action: "reset_mock_data" },
                "Mock Google Ads records reset cleanly."
              )
            }
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Mock Data</span>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
