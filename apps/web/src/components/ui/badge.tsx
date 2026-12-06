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
  todo: "neutral", in_progress: "accent", blocked: "critical", done: "good", planned: "neutral", on_hold: "warning",
  onboarding: "accent", offboarding: "warning", former: "neutral", pending: "warning", skipped: "neutral",
  in_maintenance: "warning", retired: "neutral", disposed: "neutral", written_off: "neutral", won: "good", lost: "neutral",
  on_track: "good", at_risk: "warning", off_track: "critical", not_started: "neutral",
  refunded: "neutral", partially_refunded: "warning", paused: "warning", disconnected: "neutral", failed: "critical", ok: "good",
  urgent: "critical", high: "warning", normal: "neutral", low: "neutral",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={statusTone[status] ?? "neutral"}>{status.replace(/_/g, " ")}</Badge>;
}
