"use client";
import { ArrowRight, CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import Link from "next/link";
import type { Schemas } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const icon = { pass: CheckCircle2, partial: CircleDashed, fail: XCircle } as const;
const tone = { pass: "text-good", partial: "text-warning", fail: "text-critical" } as const;
export function CheckRow({ c, businessId }: { c: Schemas["Check"]; businessId: string }) {
  const I = icon[c.status as keyof typeof icon] ?? CircleDashed;
  return (
    <li className="flex gap-3 border-b py-3.5 last:border-0">
      <I className={cn("mt-0.5 size-5 shrink-0", tone[c.status as keyof typeof tone])} aria-label={c.status} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <p className="font-medium">{c.title}</p>
          <span className="tabular text-sm text-muted-foreground">{c.points} / {c.max_points}</span>
        </div>
        <p className="text-sm text-muted-foreground">{c.evidence}</p>
        {c.status !== "pass" && c.fix && (
          <p className="mt-1 text-sm">{c.fix} {c.link && <Link className="inline-flex items-center gap-0.5 font-semibold hover:underline" href={`/b/${businessId}${c.link}`}>Fix this <ArrowRight className="size-3.5" aria-hidden /></Link>}</p>
        )}
      </div>
    </li>
  );
}
