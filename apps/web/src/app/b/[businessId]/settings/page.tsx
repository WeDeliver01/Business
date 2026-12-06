"use client";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { EftDetails, PaymentHistory } from "@/components/billing/eft";
import { SettingsNav } from "@/components/docs/navs";
import { orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, titleCase } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useBusiness, useCan } from "@/lib/hooks/business";

const noop = () => () => {};
const months = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString("en-ZA", { month: "long" }));

export default function BusinessSettingsPage() {
  const b = useBusiness();
  if (b.error) return <ErrorNote error={b.error} />;
  if (!b.data) return <Skeleton className="h-96" />;
  return <BusinessSettings biz={b.data} />;
}

function BusinessSettings({ biz }: { biz: Schemas["Business"] }) {
  const { path, businessID } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const host = useSyncExternalStore(noop, () => window.location.host, () => "");
  const sub = $api.useQuery("get", "/api/v1/businesses/{businessID}/subscription", { params: { path } });
  const [vat, setVat] = useState(biz.vat_registered);
  const [busy, setBusy] = useState(false);
  const edit = can("business.manage");
  const [v, setV] = useState<Record<string, string>>(() => {
    const s = biz.settings;
    return {
      slug: biz.slug, legal_name: biz.legal_name, trading_name: biz.trading_name ?? "", registration_number: biz.registration_number ?? "", vat_number: biz.vat_number ?? "",
      industry: biz.industry ?? "", email: biz.email ?? "", phone: biz.phone ?? "", address: biz.address ?? "", financial_year_end_month: String(biz.financial_year_end_month),
      po_threshold: (s.po_approval_threshold_cents / 100).toFixed(2), terms: String(s.default_payment_terms_days), window: String(s.bank_match_window_days), low_cash: (s.low_cash_threshold_cents / 100).toFixed(2),
    };
  });
  const f = (k: string) => ({ value: v[k] ?? "", disabled: !edit, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value }) });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const slug = (v.slug ?? "").trim().toLowerCase();
      const { data } = await fetchClient.PATCH("/api/v1/businesses/{businessID}", {
        params: { path },
        body: {
          slug: slug !== biz.slug ? slug : null,
          legal_name: v.legal_name, trading_name: orNull(v.trading_name ?? ""), registration_number: orNull(v.registration_number ?? ""), vat_registered: vat, vat_number: orNull(v.vat_number ?? ""),
          industry: orNull(v.industry ?? ""), email: orNull(v.email ?? ""), phone: orNull(v.phone ?? ""), address: orNull(v.address ?? ""), financial_year_end_month: Number(v.financial_year_end_month),
          settings: {
            po_approval_threshold_cents: parseCents(v.po_threshold ?? "") ?? 0, default_payment_terms_days: Number(v.terms) || 0,
            bank_match_window_days: Number(v.window) || 0, low_cash_threshold_cents: parseCents(v.low_cash ?? "") ?? 0,
          },
        },
      });
      toast.success("Settings saved");
      // A new web address takes effect at once: move to it before the old one stops resolving.
      if (data && data.slug !== businessID) {
        const qs = sp.toString();
        router.replace(pathname.replace(`/b/${businessID}`, `/b/${data.slug}`) + (qs ? `?${qs}` : ""));
      }
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  const s = sub.data;
  return (
    <>
      <PageHeader title="Settings" description={edit ? "Business details appear on invoices and in the funding pack. Changes are recorded in the audit log." : "Only an owner or administrator can change these."} />
      <SettingsNav />
      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><CardTitle>Business</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Registered name" htmlFor="b-legal"><Input id="b-legal" required {...f("legal_name")} /></Field>
              <Field label="Trading as" htmlFor="b-trade"><Input id="b-trade" {...f("trading_name")} /></Field>
              <Field label="Company registration number" htmlFor="b-reg" hint="CIPC, for example 2019/123456/07"><Input id="b-reg" {...f("registration_number")} /></Field>
              <Field label="Industry" htmlFor="b-ind"><Input id="b-ind" {...f("industry")} /></Field>
              <Field label="Email" htmlFor="b-email"><Input id="b-email" type="email" {...f("email")} /></Field>
              <Field label="Phone" htmlFor="b-phone"><Input id="b-phone" type="tel" {...f("phone")} /></Field>
              <Field label="Address" htmlFor="b-addr" className="sm:col-span-2"><Textarea id="b-addr" rows={2} {...f("address")} /></Field>
              <Field label="Web address" htmlFor="b-slug" className="sm:col-span-2"
                hint="How this business shows in the address bar. Lower-case letters, digits and hyphens. Links saved with the old address stop working when you change it.">
                <div className="flex items-center rounded-md border border-input bg-card focus-within:ring-2 focus-within:ring-ring">
                  <span className="whitespace-nowrap pl-3 text-sm text-muted-foreground">{host}/b/</span>
                  <Input id="b-slug" className="border-0 pl-0.5 shadow-none focus-visible:ring-0" pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,48}[a-zA-Z0-9]" {...f("slug")} />
                </div>
              </Field>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Tax and year end</CardTitle><CardDescription>Changing the year end moves the financial-year boundaries every report uses.</CardDescription></div></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Financial year ends" htmlFor="b-fy"><Select id="b-fy" {...f("financial_year_end_month")}>{months.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
              <div />
              <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={vat} disabled={!edit} onChange={(e) => setVat(e.target.checked)} /> Registered for VAT</label>
              {vat && <Field label="VAT number" htmlFor="b-vat" hint="10 digits starting with 4"><Input id="b-vat" inputMode="numeric" {...f("vat_number")} /></Field>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Controls</CardTitle><CardDescription>Thresholds the app uses to ask for approval and to warn you.</CardDescription></div></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Orders need approval above" htmlFor="b-po" hint="Including VAT"><Input id="b-po" inputMode="decimal" {...f("po_threshold")} /></Field>
              <Field label="Warn when cash falls below" htmlFor="b-low"><Input id="b-low" inputMode="decimal" {...f("low_cash")} /></Field>
              <Field label="Default payment terms (days)" htmlFor="b-terms"><Input id="b-terms" inputMode="numeric" {...f("terms")} /></Field>
              <Field label="Bank matching window (days)" htmlFor="b-win" hint="How far apart dates may be when suggesting matches"><Input id="b-win" inputMode="numeric" {...f("window")} /></Field>
            </CardContent>
          </Card>
          {edit && <div className="flex justify-end"><Button type="submit" loading={busy}>Save settings</Button></div>}
        </div>
        <div className="grid content-start gap-6">
          <Card id="billing">
            <CardHeader><CardTitle>Plan and billing</CardTitle>{s && <Badge tone={s.suspended_at ? "critical" : s.status === "active" ? "good" : s.status === "trialing" ? "accent" : "warning"}>{s.suspended_at ? "suspended" : s.status.replace(/_/g, " ")}</Badge>}</CardHeader>
            <CardContent className="grid gap-4 text-sm">
              {!s ? <Skeleton className="h-16" /> : <>
                <div>
                  <p className="text-lg font-semibold">{titleCase(s.plan)}</p>
                  <p className="text-muted-foreground">{money(s.monthly_fee_cents)} a month</p>
                  {s.status === "trialing" && s.trial_ends_at && <p className="mt-1">Free trial until {date(s.trial_ends_at)}</p>}
                  {s.status !== "trialing" && s.current_period_end && <p className="mt-1">{s.status === "past_due" ? "Overdue since" : "Paid up to"} {date(s.current_period_end)}</p>}
                </div>
                <EftDetails sub={s} />
                {(s.payments ?? []).length > 0 && <div><p className="mb-1 font-semibold">Payments received</p><PaymentHistory sub={s} /></div>}
              </>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Your role</CardTitle></CardHeader>
            <CardContent className="text-sm"><p className="font-semibold">{titleCase(biz.role)}</p><p className="mt-1 text-muted-foreground">{(biz.permissions ?? []).length} permissions in this business.</p></CardContent>
          </Card>
        </div>
      </form>
    </>
  );
}
