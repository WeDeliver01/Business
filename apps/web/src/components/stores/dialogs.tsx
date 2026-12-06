"use client";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FormDialog, keepOpen } from "@/components/forms/form-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { addDays, today } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useBankAccounts } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

export type Platform = "woocommerce" | "shopify" | "custom";

export const platformLabel: Record<string, string> = { woocommerce: "WooCommerce", shopify: "Shopify", custom: "Custom-built store" };

export const platforms: { key: Platform; title: string; body: string }[] = [
  { key: "woocommerce", title: "WooCommerce", body: "A WordPress store. Connect with a read-only REST API key." },
  { key: "shopify", title: "Shopify", body: "Connect with an app's Admin API token, or its client ID and secret." },
  { key: "custom", title: "Custom-built store", body: "Your own website sends each order here with a key we give you." },
];

/** "12 min ago", or a date once it is two days old. */
export const syncedAgo = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short" }).format(new Date(iso));
};

/** Where store sales go: the books, customers and stock. Shared by connect and settings. */
function Effects({ v, set }: { v: Effects; set: (p: Partial<Effects>) => void }) {
  const can = useCan();
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active && !["credit_card", "investment"].includes(b.account_type));
  const sources = (useAccounts().data?.data ?? []).filter((a) => a.is_active && a.type === "revenue");
  const canPost = can("transactions.manage");
  return (
    <fieldset className="grid gap-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">What happens with each order</legend>
      <label className={cn("flex items-start gap-2 text-sm", !canPost && "opacity-60")}>
        <input type="checkbox" className="mt-0.5" checked={v.post} disabled={!canPost} onChange={(e) => set({ post: e.target.checked })} />
        <span><span className="font-medium">Record paid orders as income in the books.</span> Refunds are recorded as they happen. Turn this off if you already record these sales another way, so they are not counted twice.{!canPost && " You need permission to record income."}</span>
      </label>
      {v.post && (
        <div className="grid gap-3 pl-6 sm:grid-cols-2">
          <Field label="Paid into" htmlFor="st-dep" hint="Where the store's payouts land">
            <Select id="st-dep" value={v.deposit} onChange={(e) => set({ deposit: e.target.value })}>
              <option value="">Main bank account</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Income source" htmlFor="st-inc" hint="How the sales show in your reports">
            <Select id="st-inc" value={v.income} onChange={(e) => set({ income: e.target.value })}>
              <option value="">Online store sales</option>
              {sources.filter((s) => s.name.toLowerCase() !== "online store sales").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={v.link} onChange={(e) => set({ link: e.target.checked })} />
        <span><span className="font-medium">Add buyers to Customers</span>, matched by email, so their orders show on their customer record.</span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={v.stock} onChange={(e) => set({ stock: e.target.checked })} />
        <span><span className="font-medium">Take sold items out of stock</span> for products whose SKU matches one you count in Inventory.</span>
      </label>
    </fieldset>
  );
}
type Effects = { post: boolean; deposit: string; income: string; link: boolean; stock: boolean };

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="grid list-decimal gap-1 rounded-lg bg-muted px-4 py-3 pl-8 text-sm text-muted-foreground">{children}</ol>;
}

/**
 * Connects a store. WooCommerce and Shopify keys are tried against the store before anything is
 * saved; a custom store gets a push address and key, shown once.
 */
export function ConnectStoreDialog({ onClose, onConnected, initial }: { onClose: () => void; onConnected: (s: Schemas["Connected"]) => void; initial?: Platform }) {
  const { path } = useBiz();
  const [platform, setPlatform] = useState<Platform>(initial ?? "woocommerce");
  const [shopifyAuth, setShopifyAuth] = useState<"token" | "client">("client");
  const [v, setV] = useState({ name: "", url: "", key: "", secret: "", token: "", clientId: "", clientSecret: "", from: addDays(today(), -30) });
  const [fx, setFx] = useState<Effects>({ post: false, deposit: "", income: "", link: true, stock: false });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const [result, setResult] = useState<Schemas["Connected"] | null>(null);

  if (result?.ingest_key) return <PushKeyDialog store={result} onClose={() => onConnected(result)} />;

  return (
    <FormDialog wide title="Connect a store" description="Read orders, sales and products from your online store."
      submitLabel={platform === "custom" ? "Create store and key" : "Connect store"} success="Store connected" onClose={onClose}
      onSubmit={async () => {
        const body: Schemas["ConnectInput"] = {
          platform, name: v.name.trim(), url: platform === "custom" ? null : v.url.trim(), sync_from: v.from,
          consumer_key: platform === "woocommerce" ? v.key.trim() : null, consumer_secret: platform === "woocommerce" ? v.secret.trim() : null,
          access_token: platform === "shopify" && shopifyAuth === "token" ? v.token.trim() : null,
          client_id: platform === "shopify" && shopifyAuth === "client" ? v.clientId.trim() : null,
          client_secret: platform === "shopify" && shopifyAuth === "client" ? v.clientSecret.trim() : null,
          post_to_books: fx.post, deposit_account_id: fx.deposit || null, income_account_id: fx.income || null, link_customers: fx.link, track_stock: fx.stock,
        };
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/stores", { params: { path }, body });
        if (!data) return;
        if (data.ingest_key) {
          setResult(data);
          return keepOpen;
        }
        onConnected(data);
      }}>
      <div role="radiogroup" aria-label="Platform" className="grid gap-2 sm:grid-cols-3">
        {platforms.map((p) => (
          <button key={p.key} type="button" role="radio" aria-checked={platform === p.key} onClick={() => setPlatform(p.key)}
            className={cn("rounded-lg border p-3 text-left transition-colors", platform === p.key ? "border-foreground bg-card ring-1 ring-foreground" : "hover:bg-muted")}>
            <span className="block text-sm font-semibold">{p.title}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{p.body}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Store name" htmlFor="st-name" hint="As you want it to show here">
          <Input id="st-name" required value={v.name} onChange={set("name")} placeholder={platform === "custom" ? "mystore.co.za" : "My online store"} />
        </Field>
        <Field label="Read orders from" htmlFor="st-from" hint="Orders placed before this date are left out">
          <Input id="st-from" type="date" required value={v.from} max={today()} onChange={set("from")} />
        </Field>
      </div>

      {platform === "woocommerce" && (
        <>
          <Steps>
            <li>In WordPress, open WooCommerce, Settings, Advanced, REST API, and choose Add key.</li>
            <li>Pick a user who manages the shop and set Permissions to Read.</li>
            <li>Copy the consumer key and consumer secret into the fields below.</li>
          </Steps>
          <Field label="Store address" htmlFor="st-url"><Input id="st-url" required value={v.url} onChange={set("url")} placeholder="https://mystore.co.za" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Consumer key" htmlFor="st-key"><Input id="st-key" required value={v.key} onChange={set("key")} placeholder="ck_..." autoComplete="off" /></Field>
            <Field label="Consumer secret" htmlFor="st-secret"><Input id="st-secret" required type="password" value={v.secret} onChange={set("secret")} placeholder="cs_..." autoComplete="off" /></Field>
          </div>
        </>
      )}

      {platform === "shopify" && (
        <>
          <Field label="Store address" htmlFor="st-url" hint="The myshopify.com address, under Settings, Domains in Shopify">
            <Input id="st-url" required value={v.url} onChange={set("url")} placeholder="my-store.myshopify.com" />
          </Field>
          <div role="radiogroup" aria-label="How to connect" className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" checked={shopifyAuth === "client"} onChange={() => setShopifyAuth("client")} /> Client ID and secret (apps made from 2026)</label>
            <label className="flex items-center gap-2"><input type="radio" checked={shopifyAuth === "token"} onChange={() => setShopifyAuth("token")} /> Admin API access token (older apps)</label>
          </div>
          {shopifyAuth === "client" ? (
            <>
              <Steps>
                <li>In the Shopify Dev Dashboard, create an app with the scopes read_orders and read_products. Add read_all_orders for orders older than 60 days.</li>
                <li>Install the app on this store. The app must belong to the same Shopify organisation as the store.</li>
                <li>Copy the app&apos;s client ID and secret from its settings.</li>
              </Steps>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Client ID" htmlFor="st-cid"><Input id="st-cid" required value={v.clientId} onChange={set("clientId")} autoComplete="off" /></Field>
                <Field label="Client secret" htmlFor="st-csec"><Input id="st-csec" required type="password" value={v.clientSecret} onChange={set("clientSecret")} autoComplete="off" /></Field>
              </div>
            </>
          ) : (
            <>
              <Steps>
                <li>In Shopify admin, open Settings, Apps, Develop apps, and your app.</li>
                <li>Check it has the read_orders and read_products scopes, then open API credentials.</li>
                <li>Copy the Admin API access token (it starts with shpat_).</li>
              </Steps>
              <Field label="Admin API access token" htmlFor="st-token"><Input id="st-token" required type="password" value={v.token} onChange={set("token")} placeholder="shpat_..." autoComplete="off" /></Field>
            </>
          )}
        </>
      )}

      {platform === "custom" && (
        <Steps>
          <li>We create an address and a key for this store and show them once.</li>
          <li>Your developer sends each order to that address when it is placed, paid, refunded or cancelled.</li>
          <li>The same order sent again updates it, so nothing is counted twice.</li>
        </Steps>
      )}

      <Effects v={fx} set={(p) => setFx({ ...fx, ...p })} />
      {platform !== "custom" && <p className="text-xs text-muted-foreground">The key is tried against your store before it is saved. It is stored encrypted and never shown again. Orders are read every 15 minutes.</p>}
    </FormDialog>
  );
}

/** A store's settings: name, pause, what happens with orders, and new keys. */
export function StoreSettingsDialog({ store, onClose }: { store: Schemas["Store"]; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ name: store.name, url: store.url ?? "", key: "", secret: "", token: "", clientId: "", clientSecret: "" });
  const [fx, setFx] = useState<Effects>({ post: store.post_to_books, deposit: store.deposit_account_id ?? "", income: store.income_account_id ?? "",
    link: store.link_customers, stock: store.track_stock });
  const [paused, setPaused] = useState(store.status === "paused");
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const s = (x: string) => (x.trim() ? x.trim() : null);
  return (
    <FormDialog wide title={`${store.name} settings`} submitLabel="Save settings" success="Store settings saved" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/businesses/{businessID}/stores/{id}", {
        params: { path: { ...path, id: store.id } },
        body: {
          name: v.name.trim(), status: paused ? "paused" : "active",
          url: store.platform !== "custom" && v.url.trim() !== (store.url ?? "") ? v.url.trim() : null,
          consumer_key: s(v.key), consumer_secret: s(v.secret), access_token: s(v.token), client_id: s(v.clientId), client_secret: s(v.clientSecret),
          post_to_books: fx.post, deposit_account_id: fx.deposit || null, income_account_id: fx.income || null, link_customers: fx.link, track_stock: fx.stock,
        },
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Store name" htmlFor="ss-name"><Input id="ss-name" required value={v.name} onChange={set("name")} /></Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
          Pause this store {store.platform === "custom" ? "(pushed orders are refused)" : "(orders are not read)"}
        </label>
      </div>
      <Effects v={fx} set={(p) => setFx({ ...fx, ...p })} />
      {fx.post && !store.post_to_books && <p className="text-sm text-muted-foreground">Paid orders already here from {store.sync_from} on are recorded when you save.</p>}
      {store.platform === "woocommerce" && (
        <fieldset className="grid gap-3 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">Address and key</legend>
          <Field label="Store address" htmlFor="ss-url"><Input id="ss-url" value={v.url} onChange={set("url")} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="New consumer key" htmlFor="ss-key" hint={`Current key ${store.credential_hint ?? ""}. Leave empty to keep it.`}><Input id="ss-key" value={v.key} onChange={set("key")} autoComplete="off" /></Field>
            <Field label="New consumer secret" htmlFor="ss-sec"><Input id="ss-sec" type="password" value={v.secret} onChange={set("secret")} autoComplete="off" /></Field>
          </div>
        </fieldset>
      )}
      {store.platform === "shopify" && (
        <fieldset className="grid gap-3 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">Access</legend>
          <p className="text-xs text-muted-foreground">Current credential {store.credential_hint ?? ""}. Enter a new token, or a new client ID and secret, to replace it.</p>
          <Field label="Admin API access token" htmlFor="ss-tok"><Input id="ss-tok" type="password" value={v.token} onChange={set("token")} autoComplete="off" /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Client ID" htmlFor="ss-cid"><Input id="ss-cid" value={v.clientId} onChange={set("clientId")} autoComplete="off" /></Field>
            <Field label="Client secret" htmlFor="ss-csec"><Input id="ss-csec" type="password" value={v.clientSecret} onChange={set("clientSecret")} autoComplete="off" /></Field>
          </div>
        </fieldset>
      )}
    </FormDialog>
  );
}

function CopyLine({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-center gap-2 rounded-md border bg-muted px-3 py-2">
        <code className={cn("min-w-0 flex-1 break-all text-xs", secret && "font-semibold")}>{value}</code>
        <Button type="button" size="sm" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} onClick={async () => {
          await navigator.clipboard?.writeText(value).catch(() => undefined);
          setDone(true);
          toast.success(`${label} copied`);
        }}>{done ? <Check /> : <Copy />}</Button>
      </div>
    </div>
  );
}

/** The push address and a newly made key, shown once. */
export function PushKeyDialog({ store, onClose }: { store: Schemas["Connected"]; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title="Send orders from your store" description="Give these to your developer. The key is shown only now; if it is lost, replace it from the store page.">
        <div className="grid gap-4">
          <CopyLine label="Orders address" value={store.ingest_url ?? ""} />
          <CopyLine label="Push key" value={store.ingest_key ?? ""} secret />
          <PushExample url={store.ingest_url ?? ""} keyText="<push key>" />
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PushExample({ url, keyText }: { url: string; keyText: string }) {
  const example = `curl -X POST "${url}" \\
  -H "Authorization: Bearer ${keyText}" \\
  -H "Content-Type: application/json" \\
  -d '{"orders":[{"id":"1001","number":"1001","created_at":"2026-12-01T14:30:00+02:00",
       "status":"paid","currency":"ZAR","total":"1150.00","tax":"150.00","shipping":"0",
       "customer":{"name":"Lerato Dube","email":"lerato@example.co.za"},
       "items":[{"name":"Rooibos tin","sku":"RB-1","quantity":2,"unit_price":"500.00","total":"1000.00"}]}]}'`;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">Example</p>
      <pre className="mt-1 overflow-x-auto rounded-md bg-primary p-3 text-[11px] leading-relaxed text-primary-foreground">{example}</pre>
      <p className="mt-2 text-xs text-muted-foreground">
        status is pending, paid, partially_refunded, refunded or cancelled. Amounts are in rand and include VAT. Send up to 200 orders at a time; products go
        to the same address ending in /ingest/products. Send from your server, never from the browser, so the key stays private.
      </p>
    </div>
  );
}
