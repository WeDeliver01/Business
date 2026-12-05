"use client";
import { Archive, ChevronRight } from "lucide-react";
import Link from "next/link";
import { reports } from "@/components/reports/registry";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { useBiz } from "@/lib/hooks/business";

export default function ReportsPage() {
  const { businessID } = useBiz();
  return (
    <>
      <PageHeader title="Reports" description="Every report is calculated from the ledger when you open it. Click any figure to see the transactions behind it." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {reports.map((r) => (
          <Link key={r.slug} href={`/b/${businessID}/finance/reports/${r.slug}`} className="group">
            <Card className="flex h-full items-start justify-between gap-3 p-5 transition-shadow group-hover:shadow-ambient-hover">
              <div><h2 className="font-semibold">{r.title}</h2><p className="mt-1 text-sm text-muted-foreground">{r.blurb}</p></div>
              <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Card>
          </Link>
        ))}
        <Link href={`/b/${businessID}/finance/reports/snapshots`} className="group">
          <Card className="flex h-full items-start justify-between gap-3 bg-muted/40 p-5 transition-shadow group-hover:shadow-ambient-hover">
            <div><h2 className="flex items-center gap-2 font-semibold"><Archive className="size-4" aria-hidden /> Saved reports</h2><p className="mt-1 text-sm text-muted-foreground">Frozen copies, as they stood when saved, for the bank, the auditor or the board.</p></div>
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Card>
        </Link>
      </div>
    </>
  );
}
