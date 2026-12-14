"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type {
  DiscoveredGoogleChildAccountDto,
  GoogleAccountVerificationResultItem,
  GoogleDiscoveryResult,
} from "../services/google-discovery.service";

interface GoogleChildAccountsManagerProps {
  initialConnectionStatus: "connected" | "disconnected" | "expired" | "error" | "missing";
  canManage: boolean;
}

type AccountFilterMode = "all" | "eligible" | "selected" | "unavailable";

function formatDateTime(value: number | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderStatusBadge(account: DiscoveredGoogleChildAccountDto) {
  if (account.manager) {
    return (
      <Badge variant="secondary" className="text-[10px] gap-1">
        <GitBranch className="h-3 w-3" />
        <span>Sub-MCC</span>
      </Badge>
    );
  }
  switch (account.accountStatus) {
    case "ENABLED":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
          ENABLED
        </Badge>
      );
    case "SUSPENDED":
    case "CANCELED":
    case "CLOSED":
      return (
        <Badge variant="destructive" className="text-[10px]">
          {account.accountStatus}
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-[10px]">
          {account.accountStatus}
        </Badge>
      );
  }
}

export function GoogleChildAccountsManager({
  initialConnectionStatus,
  canManage,
}: GoogleChildAccountsManagerProps) {
  const router = useRouter();
  const [discovery, setDiscovery] = React.useState<GoogleDiscoveryResult | null>(null);
  const [selectedAccountIds, setSelectedAccountIds] = React.useState<string[]>([]);
  const [baselineAccountIds, setBaselineAccountIds] = React.useState<string[]>([]);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [filterMode, setFilterMode] = React.useState<AccountFilterMode>("all");
  const [isLoading, setIsLoading] = React.useState(
    canManage && initialConnectionStatus === "connected"
  );
  const [isSaving, setIsSaving] = React.useState(false);
  const [isVerifying, setIsVerifying] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [errorCode, setErrorCode] = React.useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = React.useState<string | null>(null);
  const [verifyResults, setVerifyResults] = React.useState<
    GoogleAccountVerificationResultItem[] | null
  >(null);

  const applyDiscoveryResponse = React.useCallback(
    async (response: Response) => {
      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        errorCode?: string;
        data?: GoogleDiscoveryResult;
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        setErrorMsg(payload?.message ?? "Failed to discover Google Ads MCC and child accounts.");
        setErrorCode(payload?.errorCode ?? null);
        return;
      }

      const initialSelected = payload.data.accounts
        .filter((a) => a.isSelected)
        .map((a) => a.externalAccountId);

      setDiscovery(payload.data);
      setSelectedAccountIds(initialSelected);
      setBaselineAccountIds(initialSelected);
    },
    []
  );

  const loadDiscovery = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setErrorCode(null);

    try {
      const response = await fetch("/api/integrations/google/accounts", {
        method: "GET",
        cache: "no-store",
      });
      await applyDiscoveryResponse(response);
    } catch {
      setErrorMsg("Network error while discovering Google Ads accounts. Try again.");
    } finally {
      setIsLoading(false);
    }
  }, [applyDiscoveryResponse]);

  React.useEffect(() => {
    if (!canManage || initialConnectionStatus !== "connected") {
      return;
    }

    const controller = new AbortController();
    fetch("/api/integrations/google/accounts", {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => applyDiscoveryResponse(response))
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setErrorMsg("Network error while discovering Google Ads accounts. Try again.");
      })
      .finally(() => {
        setIsLoading(false);
      });

    return () => controller.abort();
  }, [canManage, initialConnectionStatus, applyDiscoveryResponse]);

  function toggleAccount(accountId: string) {
    setFeedbackMsg(null);
    setVerifyResults(null);
    setSelectedAccountIds((prev) =>
      prev.includes(accountId)
        ? prev.filter((id) => id !== accountId)
        : [...prev, accountId]
    );
  }

  async function handleSaveSelected() {
    if (!discovery || !discovery.canSaveSelection) return;

    setIsSaving(true);
    setErrorMsg(null);
    setErrorCode(null);
    setFeedbackMsg(null);
    setVerifyResults(null);

    try {
      const response = await fetch("/api/integrations/google/accounts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedAccountIds,
          expectedRevision: discovery.revision,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        errorCode?: string;
        data?: {
          revision: number;
          connectedCount: number;
          disconnectedCount: number;
        };
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        setErrorMsg(payload?.message ?? "Could not save Google child account selections.");
        setErrorCode(payload?.errorCode ?? null);
        return;
      }

      setFeedbackMsg(
        `Saved ${payload.data.connectedCount} connected child account(s) (${payload.data.disconnectedCount} disconnected).`
      );
      await loadDiscovery();
      router.refresh();
    } catch {
      setErrorMsg("Network error while saving selected Google Ads accounts.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleVerifySavedAccounts() {
    setIsVerifying(true);
    setErrorMsg(null);
    setErrorCode(null);
    setFeedbackMsg(null);

    try {
      const response = await fetch("/api/integrations/google/accounts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        errorCode?: string;
        data?: {
          verifiedCount: number;
          failedCount: number;
          results: GoogleAccountVerificationResultItem[];
        };
      } | null;

      if (!response.ok || !payload?.status || !payload.data) {
        setErrorMsg(payload?.message ?? "Failed to verify Google MCC and connected accounts.");
        setErrorCode(payload?.errorCode ?? null);
        return;
      }

      setVerifyResults(payload.data.results);
      setFeedbackMsg(
        payload.data.results.length === 0
          ? "MCC access verified. No child accounts are saved yet."
          : `Verified ${payload.data.verifiedCount} of ${payload.data.results.length} saved child account(s).`
      );
      await loadDiscovery();
      router.refresh();
    } catch {
      setErrorMsg("Network error while verifying Google Ads accounts.");
    } finally {
      setIsVerifying(false);
    }
  }

  if (initialConnectionStatus !== "connected") {
    return (
      <Card className="border-border/80">
        <CardHeader>
          <CardTitle className="text-base">Google Ads Connection Required</CardTitle>
          <CardDescription className="text-xs">
            Authorize AHS Google Ads via OAuth before verifying the Manager Account (MCC) and selecting child accounts.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Link href="/advertising/integrations">
            <Button variant="outline" size="sm" className="text-xs">
              Back to Integrations
            </Button>
          </Link>
          <a href="/api/integrations/google/connect">
            <Button size="sm" className="text-xs gap-1.5">
              <span>
                {initialConnectionStatus === "expired" || initialConnectionStatus === "error"
                  ? "Reconnect Google"
                  : "Connect Google"}
              </span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
        </CardContent>
      </Card>
    );
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const selectedSet = new Set(selectedAccountIds);
  const baselineSet = new Set(baselineAccountIds);
  const hasUnsavedChanges =
    selectedSet.size !== baselineSet.size ||
    Array.from(selectedSet).some((id) => !baselineSet.has(id));

  const filteredAccounts = (discovery?.accounts ?? []).filter((account) => {
    const isChecked = selectedSet.has(account.externalAccountId);
    if (filterMode === "eligible" && !account.selectable) return false;
    if (filterMode === "selected" && !isChecked) return false;
    if (filterMode === "unavailable" && account.selectable) return false;

    if (!normalizedQuery) return true;
    return (
      account.name.toLowerCase().includes(normalizedQuery) ||
      account.externalAccountId.toLowerCase().includes(normalizedQuery) ||
      account.formattedAccountId.toLowerCase().includes(normalizedQuery)
    );
  });

  const needsReconnect =
    errorCode === "GOOGLE_CONSENT_REVOKED" ||
    errorCode === "GOOGLE_ADS_UNAUTHENTICATED" ||
    errorCode === "GOOGLE_MCC_MISMATCH";

  return (
    <div className="space-y-5">
      {/* Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight">
            MCC Verification &amp; Child Accounts
          </h2>
          <p className="text-xs text-muted-foreground">
            Verify the AHS Manager Account (MCC) and choose which child advertising accounts sync into AHS CRM.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5"
            onClick={() => void handleVerifySavedAccounts()}
            disabled={isLoading || isSaving || isVerifying}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{isVerifying ? "Verifying..." : "Verify access"}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs gap-1.5"
            onClick={() => void loadDiscovery()}
            disabled={isLoading || isSaving || isVerifying}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
            <span>Refresh accounts</span>
          </Button>
        </div>
      </div>

      {/* Feedback & Error Alerts */}
      {feedbackMsg && (
        <Alert className="border-emerald-500/40 bg-emerald-500/10 py-2.5">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <AlertDescription className="text-xs text-emerald-800 dark:text-emerald-300">
            {feedbackMsg}
          </AlertDescription>
        </Alert>
      )}

      {errorMsg && (
        <Alert variant="destructive">
          <XCircle className="h-4 w-4" />
          <AlertDescription className="text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span>{errorMsg}</span>
            {needsReconnect ? (
              <a href="/api/integrations/google/connect">
                <Button size="sm" variant="outline" className="text-xs h-7">
                  Reconnect Google
                </Button>
              </a>
            ) : errorCode === "GOOGLE_ACCOUNTS_CONFLICT" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-xs h-7"
                onClick={() => void loadDiscovery()}
              >
                Reload Accounts
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      )}

      {discovery?.truncated && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs">
            Child account discovery exceeded the maximum page limit and was truncated. Saving is disabled to prevent accidental deselection.
          </AlertDescription>
        </Alert>
      )}

      {verifyResults && verifyResults.some((r) => !r.accessible) && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs space-y-1">
            <div className="font-medium">
              One or more saved child accounts failed live accessibility verification:
            </div>
            <ul className="list-disc pl-4 space-y-0.5">
              {verifyResults
                .filter((r) => !r.accessible)
                .map((r) => (
                  <li key={r.externalAccountId}>
                    <span className="font-mono">{r.formattedAccountId}</span> ({r.name}):{" "}
                    {r.errorMessage ?? "Inaccessible"}
                  </li>
                ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {/* Loading Card */}
      {isLoading && !discovery && (
        <Card className="border-border/80">
          <CardContent className="py-10 text-center text-xs text-muted-foreground">
            Verifying Google Ads Manager Account (MCC) and discovering child accounts...
          </CardContent>
        </Card>
      )}

      {/* Verified MCC Hierarchy Header */}
      {discovery && (
        <>
          <Card className="border-border/80 bg-muted/20 shadow-2xs">
            <CardHeader className="pb-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-md bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-700 dark:text-amber-300">
                    <Building2 className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-sm font-semibold">
                        {discovery.mcc.descriptiveName}
                      </CardTitle>
                      <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                        MCC Verified
                      </Badge>
                      {discovery.mcc.testAccount && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[10px]"
                        >
                          Test MCC
                        </Badge>
                      )}
                    </div>
                    <CardDescription className="text-xs">
                      Manager Account ID:{" "}
                      <span className="font-mono text-foreground font-medium">
                        {discovery.mcc.formattedCustomerId}
                      </span>{" "}
                      · Currency {discovery.mcc.currencyCode} · {discovery.mcc.timeZone}
                    </CardDescription>
                  </div>
                </div>

                <div className="text-[11px] text-muted-foreground sm:text-right">
                  <div>Verified {formatDateTime(discovery.mcc.verifiedAt)}</div>
                  <div>
                    {discovery.summary.selectableCount} eligible ·{" "}
                    {selectedAccountIds.length} selected
                  </div>
                </div>
              </div>
            </CardHeader>
          </Card>

          {/* Filters + Save Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1">
              <div className="relative flex-1 max-w-sm">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search child account name or ID..."
                  className="pl-8 h-8 text-xs"
                  aria-label="Filter discovered Google child accounts"
                />
              </div>

              <Select
                value={filterMode}
                onValueChange={(val) => {
                  if (
                    val === "all" ||
                    val === "eligible" ||
                    val === "selected" ||
                    val === "unavailable"
                  ) {
                    setFilterMode(val);
                  }
                }}
              >
                <SelectTrigger className="h-8 w-[180px] text-xs" aria-label="Filter accounts">
                  <SelectValue placeholder="Filter accounts" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    All Accounts ({discovery.accounts.length})
                  </SelectItem>
                  <SelectItem value="eligible">
                    Eligible ({discovery.summary.selectableCount})
                  </SelectItem>
                  <SelectItem value="selected">
                    Selected ({selectedAccountIds.length})
                  </SelectItem>
                  <SelectItem value="unavailable">
                    Sub-MCC / Inactive (
                    {discovery.summary.subMccCount + discovery.summary.inactiveCount})
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Button
              type="button"
              size="sm"
              className="text-xs gap-1.5 shrink-0"
              onClick={() => void handleSaveSelected()}
              disabled={
                !discovery.canSaveSelection ||
                isSaving ||
                isLoading ||
                isVerifying ||
                !hasUnsavedChanges
              }
            >
              <Save className="h-3.5 w-3.5" />
              <span>{isSaving ? "Saving & verifying..." : "Save selected accounts"}</span>
            </Button>
          </div>

          {/* Child Accounts Table */}
          <Card className="border-border/80 shadow-2xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">
                Child Advertising Accounts
              </CardTitle>
              <CardDescription className="text-xs">
                Only ENABLED non-manager advertising accounts can be selected. Saving probes live API access for each selected account under MCC{" "}
                <span className="font-mono">{discovery.mcc.formattedCustomerId}</span>.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              {filteredAccounts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/80 p-8 text-center space-y-2">
                  <p className="text-xs font-medium text-foreground">
                    {discovery.accounts.length === 0
                      ? "No child advertising accounts found under this MCC"
                      : "No accounts match the active search or filter"}
                  </p>
                  <p className="text-xs text-muted-foreground max-w-md mx-auto">
                    {discovery.accounts.length === 0
                      ? "Create or link a client advertising account under your Google Ads Manager Account (MCC), then click Refresh accounts."
                      : "Clear the search box or switch the filter to view all discovered accounts."}
                  </p>
                </div>
              ) : (
                <div className="rounded-md border border-border/80 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-10 text-xs">Select</TableHead>
                        <TableHead className="text-xs">Account Name &amp; ID</TableHead>
                        <TableHead className="text-xs">Hierarchy</TableHead>
                        <TableHead className="text-xs">Currency &amp; Timezone</TableHead>
                        <TableHead className="text-xs">Status</TableHead>
                        <TableHead className="text-xs">Accessibility</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredAccounts.map((account) => {
                        const isChecked = selectedSet.has(account.externalAccountId);
                        return (
                          <TableRow
                            key={account.externalAccountId}
                            className={!account.selectable ? "bg-muted/20 text-muted-foreground" : undefined}
                          >
                            <TableCell>
                              <Checkbox
                                checked={isChecked}
                                disabled={!account.selectable || isSaving}
                                onCheckedChange={() => toggleAccount(account.externalAccountId)}
                                aria-label={`Select Google Ads account ${account.name}`}
                              />
                            </TableCell>
                            <TableCell>
                              <div className="space-y-0.5">
                                <div className="text-xs font-medium text-foreground flex flex-wrap items-center gap-1.5">
                                  <span>{account.name}</span>
                                  {account.testAccount && (
                                    <Badge variant="outline" className="text-[10px]">
                                      Test
                                    </Badge>
                                  )}
                                  {account.persistedStatus === "connected" && (
                                    <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30 text-[10px]">
                                      Saved
                                    </Badge>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-muted-foreground">
                                  {account.formattedAccountId}
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <Badge variant="outline" className="text-[10px]">
                                {account.manager
                                  ? `Sub-MCC · L${account.level}`
                                  : account.level === 1
                                    ? "Direct Child · L1"
                                    : `Nested · L${account.level}`}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="font-medium text-foreground">{account.currency}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {account.timezone}
                              </div>
                            </TableCell>
                            <TableCell>{renderStatusBadge(account)}</TableCell>
                            <TableCell className="text-xs max-w-[260px]">
                              {account.accessibilityError ? (
                                <span className="text-destructive text-[11px]">
                                  {account.accessibilityError}
                                </span>
                              ) : !account.selectable ? (
                                <span className="text-muted-foreground text-[11px]">
                                  {account.unselectableReason}
                                </span>
                              ) : account.lastVerifiedAt ? (
                                <span className="text-emerald-700 dark:text-emerald-400 text-[11px]">
                                  Verified {formatDateTime(account.lastVerifiedAt)}
                                </span>
                              ) : (
                                <span className="text-muted-foreground text-[11px]">
                                  Eligible under MCC
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
