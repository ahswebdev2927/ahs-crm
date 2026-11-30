"use client";

import * as React from "react";
import Link from "next/link";
import { getIncomingLeadsAction } from "@/features/advertising/actions/advertising.actions";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  Inbox,
  Search,
  ExternalLink,
  CheckCircle2,
  CopyX,
  AlertCircle,
  Clock,
  RotateCw,
} from "lucide-react";

type IncomingLeadsFilter = Parameters<typeof getIncomingLeadsAction>[0];
type IncomingLeadItem = Awaited<ReturnType<typeof getIncomingLeadsAction>>["items"][number];

export default function IncomingLeadsPage() {
  const [items, setItems] = React.useState<IncomingLeadItem[]>([]);
  const [total, setTotal] = React.useState<number>(0);
  const [page, setPage] = React.useState<number>(1);
  const [limit] = React.useState<number>(15);
  const [platform, setPlatform] = React.useState<string>("all");
  const [status, setStatus] = React.useState<string>("all");
  const [search, setSearch] = React.useState<string>("");
  const [refreshKey, setRefreshKey] = React.useState<number>(0);
  const [isLoading, setIsLoading] = React.useState<boolean>(true);

  React.useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const res = await getIncomingLeadsAction({
          page,
          limit,
          platform:
            platform !== "all"
              ? (platform as IncomingLeadsFilter["platform"])
              : undefined,
          status:
            status !== "all"
              ? (status as IncomingLeadsFilter["status"])
              : undefined,
          search: search.trim() ? search.trim() : undefined,
        });
        if (!cancelled) {
          setItems(res.items);
          setTotal(res.pagination.total);
        }
      } catch (err) {
        console.error("Failed to load incoming leads", err);
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [page, limit, platform, status, search, refreshKey]);

  const fetchLeads = () => {
    setIsLoading(true);
    setRefreshKey((k) => k + 1);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchLeads();
  };

  const totalPages = Math.ceil(total / limit) || 1;

  return (
    <div className="space-y-4">
      <Card className="border-border/80 shadow-2xs">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Inbox className="h-4 w-4 text-primary" />
                Incoming Lead Queue
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time queue of all lead submissions captured from Meta, Google, CSV, and Excel.
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchLeads}
              disabled={isLoading}
              className="h-8 gap-1.5 self-start sm:self-auto"
            >
              <RotateCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </Button>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-center gap-2 pt-3">
            <form onSubmit={handleSearchSubmit} className="relative flex-1 w-full sm:max-w-xs">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search by ID, name, email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </form>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Select
                value={platform}
                onValueChange={(val) => {
                  if (val) {
                    setPlatform(val);
                    setPage(1);
                  }
                }}
              >
                <SelectTrigger className="h-8 text-xs w-32">
                  <SelectValue placeholder="Platform" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sources</SelectItem>
                  <SelectItem value="meta">Meta Ads</SelectItem>
                  <SelectItem value="google">Google Ads</SelectItem>
                  <SelectItem value="csv">CSV Upload</SelectItem>
                  <SelectItem value="excel">Excel</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={status}
                onValueChange={(val) => {
                  if (val) {
                    setStatus(val);
                    setPage(1);
                  }
                }}
              >
                <SelectTrigger className="h-8 text-xs w-36">
                  <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="processed">Processed to CRM</SelectItem>
                  <SelectItem value="duplicate_detected">Duplicate Detected</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="rounded-b-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="text-xs bg-muted/40">
                  <TableHead className="w-36">Time</TableHead>
                  <TableHead>Platform</TableHead>
                  <TableHead>Lead Info</TableHead>
                  <TableHead>External ID</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">CRM Lead</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-32 text-center text-xs text-muted-foreground">
                      Loading incoming leads...
                    </TableCell>
                  </TableRow>
                ) : items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-32 text-center text-xs text-muted-foreground">
                      No incoming leads match the selected filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((row) => {
                    const parsed = row.leadDetails;
                    const dateFormatted = new Date(row.createdAt).toLocaleString("en-IN", {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    });

                    return (
                      <TableRow key={row.id} className="text-xs">
                        <TableCell className="font-mono text-muted-foreground whitespace-nowrap">
                          {dateFormatted}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px] uppercase font-semibold">
                            {row.platform}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="font-medium text-foreground">{parsed?.name || "Unnamed"}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {parsed?.phone && <span>{parsed.phone}</span>}
                            {parsed?.phone && parsed?.email && <span> • </span>}
                            {parsed?.email && <span>{parsed.email}</span>}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-[11px] text-muted-foreground">
                          {row.externalLeadId || "—"}
                        </TableCell>
                        <TableCell>
                          {row.status === "processed" && (
                            <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] gap-1">
                              <CheckCircle2 className="h-3 w-3" />
                              <span>Processed</span>
                            </Badge>
                          )}
                          {row.status === "duplicate_detected" && (
                            <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-[10px] gap-1">
                              <CopyX className="h-3 w-3" />
                              <span>Duplicate</span>
                            </Badge>
                          )}
                          {row.status === "pending" && (
                            <Badge variant="secondary" className="text-[10px] gap-1">
                              <Clock className="h-3 w-3" />
                              <span>Pending</span>
                            </Badge>
                          )}
                          {row.status === "failed" && (
                            <Badge variant="destructive" className="text-[10px] gap-1">
                              <AlertCircle className="h-3 w-3" />
                              <span>Failed</span>
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {row.crmLeadId ? (
                            <Link
                              href={`/sales/leads/${row.crmLeadId}`}
                              className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                            >
                              <span>View Lead</span>
                              <ExternalLink className="h-3 w-3" />
                            </Link>
                          ) : row.duplicateOfLeadId ? (
                            <Link
                              href={`/sales/leads/${row.duplicateOfLeadId}`}
                              className="inline-flex items-center gap-1 text-amber-600 hover:underline"
                            >
                              <span>Existing #{row.duplicateOfLeadId.slice(0, 6)}</span>
                              <ExternalLink className="h-3 w-3" />
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination Footer */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between px-4 py-3 border-t border-border/60 text-xs">
              <span className="text-muted-foreground">
                Showing {items.length} of {total} submissions
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="h-7 text-xs"
                >
                  Previous
                </Button>
                <span className="px-2 text-muted-foreground">
                  Page {page} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="h-7 text-xs"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
