"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Building2, Search } from "lucide-react";
import type { ConnectedGoogleAccountsSummary } from "../repositories/google-account.repository";

interface GoogleChildAccountsReadOnlySummaryProps {
  summary: ConnectedGoogleAccountsSummary;
  googleUserEmail: string | null;
}

function formatCustomerId(id: string | null | undefined): string {
  if (!id) return "—";
  const digits = id.replace(/\D/g, "");
  if (digits.length !== 10) return id;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function formatDateTime(value: number | null | undefined): string {
  if (!value) return "Not verified yet";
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

export function GoogleChildAccountsReadOnlySummary({
  summary,
  googleUserEmail,
}: GoogleChildAccountsReadOnlySummaryProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredAccounts = summary.accounts.filter(
    (account) =>
      !normalizedQuery ||
      account.name.toLowerCase().includes(normalizedQuery) ||
      account.externalAccountId.toLowerCase().includes(normalizedQuery) ||
      formatCustomerId(account.externalAccountId).toLowerCase().includes(normalizedQuery)
  );

  return (
    <div className="space-y-4">
      <Card className="border-border/80 bg-muted/20 shadow-2xs">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-md bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-700 dark:text-amber-300">
                <Building2 className="h-4 w-4" />
              </div>
              <div>
                <CardTitle className="text-sm font-semibold">
                  {summary.mccDescriptiveName ?? "Google Ads Manager Account (MCC)"}
                </CardTitle>
                <CardDescription className="text-xs">
                  MCC ID:{" "}
                  <span className="font-mono text-foreground font-medium">
                    {formatCustomerId(summary.mccCustomerId)}
                  </span>{" "}
                  · Authorized by {googleUserEmail ?? "—"}
                </CardDescription>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {summary.mccVerifiedAt ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                  MCC Verified · {formatDateTime(summary.mccVerifiedAt)}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[10px]">
                  Pending MCC Verification
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>
      </Card>

      <div className="relative max-w-sm">
        <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search connected Google child accounts..."
          className="pl-8 h-8 text-xs"
          aria-label="Filter connected Google child accounts"
        />
      </div>

      <Card className="border-border/80 shadow-2xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">
            Connected Child Advertising Accounts ({summary.accounts.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Read-only summary of Google Ads child accounts enabled for AHS CRM. Contact a SuperAdmin with{" "}
            <code className="font-mono">advertising:manage</code> to modify selections.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          {filteredAccounts.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">
              {normalizedQuery
                ? "No connected Google child accounts matched your search."
                : "No Google Ads child accounts have been selected yet."}
            </p>
          ) : (
            <div className="rounded-md border border-border/80 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Account Name</TableHead>
                    <TableHead className="text-xs">Customer ID</TableHead>
                    <TableHead className="text-xs">Currency &amp; Timezone</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                    <TableHead className="text-xs">Last Verified</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAccounts.map((account) => (
                    <TableRow key={account.id}>
                      <TableCell className="text-xs font-medium">
                        <div className="flex items-center gap-1.5">
                          <span>{account.name}</span>
                          {account.testAccount && (
                            <Badge variant="outline" className="text-[10px]">
                              Test
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-[11px] font-mono text-muted-foreground">
                        {formatCustomerId(account.externalAccountId)}
                      </TableCell>
                      <TableCell className="text-xs">
                        {account.currency} · {account.timezone}
                      </TableCell>
                      <TableCell>
                        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                          {account.accountStatus ?? "Connected"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatDateTime(account.lastVerifiedAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
