"use client";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

type Purpose = Schemas["PurposeState"];

export const basisLabels: Record<string, string> = {
  acknowledgement: "Acknowledged notice",
  contract: "Needed to provide the service",
  legitimate_interest: "Legitimate interest (you may object)",
  consent: "Your permission",
  legal_obligation: "Required by law",
};

const stateLabel: Record<string, [string, "good" | "warning" | "critical" | "neutral" | "accent"]> = {
  in_effect: ["In effect", "accent"], granted: ["Granted", "good"], declined: ["Not given", "neutral"], withdrawn: ["Withdrawn", "neutral"],
  not_given: ["Not given", "neutral"], objected: ["Objected", "neutral"], acknowledged: ["Acknowledged", "good"],
  superseded: ["Update to acknowledge", "warning"], pending: ["Not yet acknowledged", "warning"],
};

/** Purposes given where they apply rather than from a switch. */
const givenOnFunding = new Set(["funding_interest", "funding_review", "third_party_disclosure"]);

export function PurposeList({ purposes, businessId, canManage = true }: { purposes: Purpose[]; businessId?: string; canManage?: boolean }) {
  return (
    <ul className="divide-y">
      {purposes.map((p) => <PurposeRow key={p.code} p={p} businessId={businessId} canManage={canManage} />)}
    </ul>
  );
}

function PurposeRow({ p, businessId, canManage }: { p: Purpose; businessId?: string; canManage: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [label, tone] = stateLabel[p.state] ?? [p.state.replace(/_/g, " "), "neutral"];
  const on = p.state === "granted" || p.state === "in_effect";
  async function toggle() {
    setBusy(true);
    try {
      if (businessId) {
        await fetchClient.PUT("/api/v1/businesses/{businessID}/privacy/permissions/{purpose}", { params: { path: { businessID: businessId, purpose: p.code } }, body: { granted: !on } });
      } else {
        await fetchClient.PUT("/api/v1/me/privacy/permissions/{purpose}", { params: { path: { purpose: p.code } }, body: { granted: !on } });
      }
      toast.success(on ? (p.lawful_basis === "consent" ? "Permission withdrawn" : "Objection recorded") : "Permission recorded");
      await qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  const funding = givenOnFunding.has(p.code);
  return (
    <li className="grid gap-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[1fr_auto] sm:items-start">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold">{p.name}</p>
          <Badge tone={tone}>{label}</Badge>
          {!p.active && <Badge>Not offered yet</Badge>}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{p.description}</p>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {basisLabels[p.lawful_basis] ?? p.lawful_basis}
          {p.decided_at && <> · {p.state === "acknowledged" && p.document_version ? `version ${p.document_version}, ` : ""}{date(p.decided_at)}{p.decided_by ? ` by ${p.decided_by}` : ""}</>}
        </p>
        {p.requires_document && (
          <p className="mt-1 text-xs"><Link className="font-semibold underline-offset-4 hover:underline" href={`/legal/${p.requires_document}`} target="_blank" rel="noopener">Read the related notice</Link></p>
        )}
      </div>
      <div className="sm:pt-0.5">
        {p.changeable && canManage && (funding && !on ? (
          businessId && <Button asChild size="sm" variant="secondary"><Link href={`/b/${businessId}/funding`}>Given on the Funding page</Link></Button>
        ) : (
          <Button size="sm" variant={on ? "secondary" : "primary"} loading={busy} onClick={toggle} aria-pressed={on}>
            {on ? (p.lawful_basis === "legitimate_interest" ? "Object" : "Withdraw") : (p.lawful_basis === "legitimate_interest" ? "Remove objection" : "Allow")}
          </Button>
        ))}
      </div>
    </li>
  );
}
