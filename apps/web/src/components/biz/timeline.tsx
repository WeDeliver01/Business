"use client";
import { CalendarClock, CheckCircle2, FileText, MessageSquare, Phone, Receipt, ShoppingBag, Wallet } from "lucide-react";
import { useState } from "react";
import type { Schemas } from "@/lib/api/client";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

type Item = Schemas["ActivityItem"];

const icons: Record<string, typeof Phone> = {
  interaction: Phone, call: Phone, meeting: CalendarClock, email: MessageSquare, visit: CalendarClock, message: MessageSquare, note: FileText,
  comment: MessageSquare, task: CheckCircle2, invoice: Receipt, payment: Wallet, "store:order": ShoppingBag,
};

const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** What happened to a record, newest first, each with who did it and when. */
export function Timeline({ items, empty = "Nothing has happened here yet.", limit = 12 }: { items: Item[]; empty?: string; limit?: number }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const shown = all ? items : items.slice(0, limit);
  return (
    <div>
    <ol className="relative grid gap-4 border-l border-border pl-5">
      {shown.map((i, n) => {
        const key = i.kind.split(".")[0] ?? i.kind;
        const Icon = icons[i.kind] ?? icons[key] ?? FileText;
        return (
          <li key={`${i.at}-${n}`} className="relative">
            <span className={cn("absolute -left-[29px] top-0.5 grid size-[18px] place-items-center rounded-full border bg-card")}>
              <Icon className="size-3 text-muted-foreground" aria-hidden />
            </span>
            <p className="text-sm font-medium">{i.title}{i.amount_cents !== null && i.amount_cents !== undefined && <span className="ml-2 tabular text-muted-foreground">{money(i.amount_cents)}</span>}</p>
            {i.detail && <p className="mt-0.5 whitespace-pre-line text-sm text-muted-foreground">{i.detail}</p>}
            <p className="mt-0.5 text-xs text-muted-foreground">{when.format(new Date(i.at))}{i.actor_name ? ` · ${i.actor_name}` : ""}</p>
          </li>
        );
      })}
    </ol>
    {items.length > limit && (
      <button type="button" className="mt-4 text-sm font-medium hover:underline" onClick={() => setAll(!all)}>
        {all ? "Show fewer" : `Show all ${items.length}`}
      </button>
    )}
    </div>
  );
}
