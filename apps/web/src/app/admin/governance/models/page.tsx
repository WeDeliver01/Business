"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { GovernanceNav } from "@/components/admin/funding";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

type Band = { key: string; label: string; min: number };

export default function ModelsPage() {
  const q = $api.useQuery("get", "/api/v1/admin/governance/score-models");
  const [draft, setDraft] = useState<Schemas["ScoreModel"] | null | undefined>(undefined);
  async function activate(version: number) {
    try {
      await fetchClient.POST("/api/v1/admin/governance/score-models/{version}/activate", { params: { path: { version: String(version) } } });
      toast.success(`Model ${version} is now active`);
      await q.refetch();
    } catch (err) {
      applyApiError(err);
    }
  }
  const active = q.data?.data?.find((m) => m.status === "active");
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Health score models"
        description="Category weights and classification bands are configuration. Each version is kept, and every recorded assessment names the version it used. Changes need methodology review before activation."
        actions={<Button onClick={() => setDraft(active ?? null)}><Plus /> New version</Button>} />
      <GovernanceNav />
      <ErrorNote error={q.error} className="mb-4" />
      {!q.data ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6">
          {(q.data.data ?? []).map((m) => {
            const weights = (m.weights ?? {}) as Record<string, number>;
            const bands = (m.bands ?? []) as Band[];
            return (
              <Card key={m.version}>
                <CardHeader>
                  <div>
                    <CardTitle className="flex items-center gap-2">Version {m.version} <Badge tone={m.status === "active" ? "good" : m.status === "draft" ? "accent" : "neutral"}>{m.status}</Badge></CardTitle>
                    <CardDescription>Created {date(m.created_at)}{m.activated_at ? `, activated ${date(m.activated_at)}` : ""}. A score needs {m.min_coverage}% of the weight assessable.</CardDescription>
                  </div>
                  {m.status === "draft" && <Button variant="secondary" onClick={() => activate(m.version)}>Activate</Button>}
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2">
                  <dl className="grid gap-1 text-sm">
                    {(q.data.categories ?? []).map((c) => <div key={c.key} className="flex justify-between gap-3"><dt>{c.label}</dt><dd className="tabular font-medium">{weights[c.key] ?? 0}%</dd></div>)}
                  </dl>
                  <dl className="grid gap-1 text-sm">
                    {bands.map((b) => <div key={b.key} className="flex justify-between gap-3"><dt>{b.label}</dt><dd className="tabular text-muted-foreground">from {b.min}</dd></div>)}
                  </dl>
                  {m.notes && <p className="text-sm text-muted-foreground md:col-span-2">{m.notes}</p>}
                </CardContent>
              </Card>
            );
          })}
          <Card>
            <CardHeader><div><CardTitle>Category rules</CardTitle><CardDescription>Calculation version {q.data.calculation_version}. Rules are code; changing them changes the calculation version.</CardDescription></div></CardHeader>
            <CardContent><ul className="grid gap-3 text-sm">{(q.data.categories ?? []).map((c) => <li key={c.key}><span className="font-medium">{c.label}.</span> <span className="text-muted-foreground">{c.rule}</span></li>)}</ul></CardContent>
          </Card>
        </div>
      )}
      {draft !== undefined && q.data && <DraftDialog base={draft} categories={q.data.categories ?? []} onClose={() => setDraft(undefined)} />}
    </>
  );
}

function DraftDialog({ base, categories, onClose }: { base: Schemas["ScoreModel"] | null; categories: Schemas["CategoryRule"][]; onClose: () => void }) {
  const [weights, setWeights] = useState<Record<string, string>>(
    Object.fromEntries(categories.map((c) => [c.key, String(((base?.weights ?? {}) as Record<string, number>)[c.key] ?? 0)])));
  const [bands, setBands] = useState<Band[]>(((base?.bands ?? []) as Band[]).map((b) => ({ ...b })));
  const [minCov, setMinCov] = useState(String(base?.min_coverage ?? 60));
  const [notes, setNotes] = useState("");
  const total = Object.values(weights).reduce((s, v) => s + (Number(v) || 0), 0);
  return (
    <FormDialog wide title="New model version" description={`Saved as a draft. Weights must add up to 100 (now ${total}).`} success="Draft saved" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/governance/score-models", { body: {
        weights: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v) || 0])), bands, min_coverage: Number(minCov) || 0, notes } })}>
      <div className="grid gap-3 sm:grid-cols-2">
        {categories.map((c) => (
          <Field key={c.key} label={`${c.label} (%)`} htmlFor={`w-${c.key}`}>
            <Input id={`w-${c.key}`} inputMode="numeric" value={weights[c.key]} onChange={(e) => setWeights({ ...weights, [c.key]: e.target.value })} />
          </Field>
        ))}
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Bands, highest first</legend>
        {bands.map((b, i) => (
          <div key={b.key} className="grid grid-cols-[1fr_90px] gap-2">
            <Input aria-label={`Band ${b.key} label`} value={b.label} onChange={(e) => setBands(bands.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <Input aria-label={`Band ${b.key} minimum`} inputMode="numeric" value={String(b.min)} onChange={(e) => setBands(bands.map((x, j) => (j === i ? { ...x, min: Number(e.target.value) || 0 } : x)))} />
          </div>
        ))}
      </fieldset>
      <Field label="Minimum coverage for a score (%)" htmlFor="cov"><Input id="cov" inputMode="numeric" value={minCov} onChange={(e) => setMinCov(e.target.value)} /></Field>
      <Field label="Why this version (required)" htmlFor="notes"><Textarea id="notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </FormDialog>
  );
}
