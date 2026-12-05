"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Laptop, ShieldCheck, ShieldOff } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsNav } from "@/components/docs/navs";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, deviceName } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useMe } from "@/lib/hooks/business";

export default function SecurityPage() {
  const me = useMe().data;
  const qc = useQueryClient();
  const sessions = $api.useQuery("get", "/api/v1/me/sessions", {});
  const [dialog, setDialog] = useState<"password" | "disable" | { setup: Schemas["MFASetup"] } | null>(null);

  async function startMfa() {
    try {
      const { data } = await fetchClient.POST("/api/v1/me/mfa/setup", {});
      if (data) setDialog({ setup: data });
    } catch (err) {
      applyApiError(err);
    }
  }
  async function revoke(id: string) {
    try {
      await fetchClient.DELETE("/api/v1/me/sessions/{sessionID}", { params: { path: { sessionID: id } } });
      toast.success("Signed out on that device");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader title="Settings" description="Your own sign-in security. These apply to every business you belong to." />
      <SettingsNav />
      {!me ? <Skeleton className="h-80" /> : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <div><CardTitle>Two-step sign-in</CardTitle><CardDescription>A code from an authenticator app, as well as your password.</CardDescription></div>
              {me.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <Badge tone="warning">off</Badge>}
            </CardHeader>
            <CardContent>
              {me.mfa_enabled
                ? <Button variant="secondary" onClick={() => setDialog("disable")}><ShieldOff /> Turn off</Button>
                : <><p className="mb-4 text-sm text-muted-foreground">Anyone who handles money in the business should turn this on. Funders and auditors look for it.</p><Button onClick={startMfa}><ShieldCheck /> Set up</Button></>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Password</CardTitle><CardDescription>Signed in as {me.email}</CardDescription></div></CardHeader>
            <CardContent><Button variant="secondary" onClick={() => setDialog("password")}>Change password</Button></CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><div><CardTitle>Where you are signed in</CardTitle><CardDescription>Sign out anywhere you do not recognise, then change your password.</CardDescription></div></CardHeader>
            <CardContent>
              <ul className="grid grid-cols-1 gap-2">
                {(sessions.data?.data ?? []).map((s) => (
                  <li key={s.id} className="flex items-center gap-3 border-b pb-2 text-sm last:border-0">
                    <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="truncate" title={s.user_agent ?? undefined}>{deviceName(s.user_agent)}</p>
                      <p className="text-xs text-muted-foreground">{s.ip ?? "IP not recorded"} · since {date(s.created_at)} · last seen {date(s.last_seen_at)}</p>
                    </div>
                    {s.current ? <Badge tone="accent">this device</Badge> : <Button size="sm" variant="ghost" onClick={() => revoke(s.id)}>Sign out</Button>}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
      {dialog === "password" && <PasswordDialog onClose={() => setDialog(null)} />}
      {dialog === "disable" && <DisableDialog onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && <EnableDialog setup={dialog.setup} onClose={() => setDialog(null)} />}
    </>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [v, setV] = useState({ current_password: "", new_password: "", confirm: "" });
  const mismatch = v.confirm !== "" && v.confirm !== v.new_password;
  return (
    <FormDialog title="Change password" description="Other devices are signed out when your password changes." success="Password changed" onClose={onClose} disabled={mismatch || v.new_password.length < 12}
      onSubmit={() => fetchClient.POST("/api/v1/me/password", { body: { current_password: v.current_password, new_password: v.new_password } })}>
      <Field label="Current password" htmlFor="pw-cur"><Input id="pw-cur" type="password" autoComplete="current-password" required value={v.current_password} onChange={(e) => setV({ ...v, current_password: e.target.value })} /></Field>
      <Field label="New password" htmlFor="pw-new" hint="At least 12 characters. A phrase of a few words works well."><Input id="pw-new" type="password" autoComplete="new-password" required value={v.new_password} onChange={(e) => setV({ ...v, new_password: e.target.value })} /></Field>
      <Field label="Confirm new password" htmlFor="pw-conf" error={mismatch ? "Does not match" : undefined}><Input id="pw-conf" type="password" autoComplete="new-password" required value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} /></Field>
    </FormDialog>
  );
}

function EnableDialog({ setup, onClose }: { setup: Schemas["MFASetup"]; onClose: () => void }) {
  const [code, setCode] = useState("");
  return (
    <FormDialog title="Set up two-step sign-in" submitLabel="Turn on" success="Two-step sign-in is on" onClose={onClose} disabled={!/^\d{6}$/.test(code)}
      onSubmit={() => fetchClient.POST("/api/v1/me/mfa/enable", { body: { code } })}>
      <ol className="grid gap-4 text-sm">
        <li>
          <p className="font-medium">1. Scan this with your authenticator app</p>
          <div className="mt-3 inline-block rounded-lg border bg-white p-3"><QRCodeSVG value={setup.otpauth_url} size={168} marginSize={0} /></div>
          <p className="mt-2 text-xs text-muted-foreground">Or enter this key: <code className="select-all break-all rounded bg-muted px-1.5 py-0.5 font-mono">{setup.secret}</code></p>
        </li>
        <li>
          <Field label="2. Enter the 6-digit code it shows" htmlFor="mfa-code"><Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="tabular w-36 tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></Field>
        </li>
      </ol>
    </FormDialog>
  );
}

function DisableDialog({ onClose }: { onClose: () => void }) {
  const [v, setV] = useState({ password: "", code: "" });
  return (
    <FormDialog title="Turn off two-step sign-in" submitLabel="Turn off" success="Two-step sign-in is off" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/me/mfa/disable", { body: v })}>
      <Field label="Password" htmlFor="mfa-pw"><Input id="mfa-pw" type="password" autoComplete="current-password" required value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></Field>
      <Field label="Current 6-digit code" htmlFor="mfa-dc"><Input id="mfa-dc" inputMode="numeric" maxLength={6} required value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.replace(/\D/g, "") })} /></Field>
    </FormDialog>
  );
}
