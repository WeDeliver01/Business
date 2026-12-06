"use client";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { FormDialog } from "@/components/forms/form-dialog";
import { Field, Input } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";

/** Turns on two-step sign-in: scan the key, then confirm with a code. Used in Security and the platform console. */
export function EnableMfaDialog({ setup, onClose }: { setup: Schemas["MFASetup"]; onClose: () => void }) {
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
