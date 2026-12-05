"use client";
import { ScrollText } from "lucide-react";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { SettingsNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { titleCase } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

const entities = ["invoice", "bill", "payment", "transaction", "journal_entry", "bank_transaction", "purchase_order", "purchase_request", "account", "accounting_period", "member", "business", "document", "asset", "user"];

function Changes({ before, after }: { before: unknown; after: unknown }) {
  if (before === null && after === null) return null;
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  if (isObj(before) && isObj(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (keys.length === 0) return null;
    return (
      <dl className="mt-2 grid gap-1 rounded-lg bg-muted/50 p-3 font-mono text-[11px]">
        {keys.slice(0, 12).map((k) => (
          <div key={k} className="grid grid-cols-[10rem_1fr] gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="break-all"><span className="text-critical line-through">{JSON.stringify(before[k]) ?? "-"}</span> {JSON.stringify(after[k]) ?? "-"}</dd></div>
        ))}
      </dl>
    );
  }
  return <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-[11px]">{JSON.stringify(after ?? before, null, 2)}</pre>;
}

export default function AuditPage() {
  const { path } = useBiz();
  const { values, set, query } = useFilters(["entity_type", "entity_id"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/audit-logs", { params: { path, query: { ...query, limit: 200 } } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Settings" description="Every change, sign-in and download, with who did it, from where, and what changed. Entries cannot be edited or deleted." />
      <SettingsNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set({ entity_type: "", entity_id: "" })}>
        <FilterSelect label="Record type" value={values.entity_type} onChange={(entity_type) => set({ entity_type, entity_id: "" })} options={[{ value: "", label: "Everything" }, ...entities.map((e) => ({ value: e, label: titleCase(e) }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-72" /></div> : rows.length === 0 ? <Empty icon={ScrollText} title="Nothing recorded" /> : (
          <ol className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="grid gap-1 px-5 py-3.5 sm:grid-cols-[11rem_1fr]">
                <time className="text-xs text-muted-foreground" dateTime={r.created_at}>{new Date(r.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "medium", timeZone: "Africa/Johannesburg" })}</time>
                <div className="min-w-0">
                  <p className="text-sm">
                    <span className="font-semibold">{r.actor_name ?? "System"}</span> <span className="font-mono text-xs">{r.action}</span>
                    {r.entity_id && <button type="button" className="ml-2 text-xs text-muted-foreground underline hover:text-foreground" onClick={() => set({ entity_type: r.entity_type, entity_id: r.entity_id ?? "" })}>this {r.entity_type.replace(/_/g, " ")}</button>}
                  </p>
                  <p className="text-xs text-muted-foreground">{[r.ip, r.request_id && `request ${r.request_id}`].filter(Boolean).join(" · ")}</p>
                  <Changes before={r.before} after={r.after} />
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </>
  );
}
