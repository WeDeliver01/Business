import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap", {
  variants: {
    tone: {
      neutral: "bg-muted text-on-secondary-container",
      good: "bg-good-wash text-good",
      warning: "bg-warning-wash text-warning",
      critical: "bg-critical-wash text-critical",
      accent: "bg-accent text-on-tertiary-fixed",
      dark: "bg-primary text-primary-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ className, tone, ...props }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

const statusTone: Record<string, VariantProps<typeof badgeVariants>["tone"]> = {
  draft: "neutral", issued: "accent", posted: "accent", partially_paid: "warning", paid: "good", void: "neutral",
  overdue: "critical", pending_approval: "warning", approved: "good", rejected: "critical", submitted: "warning",
  ordered: "accent", partially_received: "warning", received: "good", closed: "neutral", cancelled: "neutral",
  unreconciled: "warning", reconciled: "good", excluded: "neutral", matched: "good", variance: "critical",
  active: "good", suspended: "critical", invited: "warning", accepted: "good", open: "accent", completed: "good",
  pass: "good", partial: "warning", fail: "critical", ready: "good", nearly_ready: "warning", not_ready: "critical",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={statusTone[status] ?? "neutral"}>{status.replace(/_/g, " ")}</Badge>;
}
