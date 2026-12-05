"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Lock } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { SettingsNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient } from "@/lib/api/client";
import { titleCase } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function RolesPage() {
  const { path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const catalog = $api.useQuery("get", "/api/v1/permissions", {});
  const grants = $api.useQuery("get", "/api/v1/businesses/{businessID}/roles", { params: { path } });
  const [draft, setDraft] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState(false);
  const manage = can("members.manage");
  const roles = grants.data?.data ?? [];
  const perms = catalog.data?.permissions ?? [];
  const groups = [...new Set(perms.map((p) => p.group))];
  const has = (role: string, perm: string) => (draft[role] ?? new Set(roles.find((r) => r.role === role)?.permissions ?? [])).has(perm);
  const dirty = Object.keys(draft);

  function toggle(role: string, perm: string) {
    const cur = new Set(draft[role] ?? roles.find((r) => r.role === role)?.permissions ?? []);
    if (cur.has(perm)) cur.delete(perm); else cur.add(perm);
    setDraft((d) => ({ ...d, [role]: cur }));
  }

  async function save() {
    setBusy(true);
    try {
      for (const role of dirty) {
        await fetchClient.PUT("/api/v1/businesses/{businessID}/roles/{role}", { params: { path: { ...path, role: role as never } }, body: { permissions: [...draft[role]!] } });
      }
      toast.success("Permissions saved");
      setDraft({});
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Settings" description="What each role may do in this business. The owner always has every permission. Changes apply on the member's next request."
        actions={manage && dirty.length > 0 && <>
          <Button variant="ghost" onClick={() => setDraft({})}>Discard</Button>
          <Button loading={busy} onClick={save}>Save {dirty.length} {dirty.length === 1 ? "role" : "roles"}</Button>
        </>} />
      <SettingsNav />
      <ErrorNote error={grants.error ?? catalog.error} className="mb-4" />
      {!grants.data || !catalog.data ? <Skeleton className="h-[32rem]" /> : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[56rem] border-collapse text-sm">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b">
                <th scope="col" className="px-4 py-3 text-left font-medium text-muted-foreground">Permission</th>
                {roles.map((r) => (
                  <th key={r.role} scope="col" className="px-2 py-3 text-center text-xs font-semibold">
                    {titleCase(r.role)}{!r.editable && <Lock className="mx-auto mt-0.5 size-3 text-muted-foreground" aria-label="Fixed" />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g}>
                  <tr><th colSpan={roles.length + 1} scope="rowgroup" className="label-caps bg-muted/50 px-4 py-2 text-left text-[11px] text-on-tertiary-fixed-variant">{g}</th></tr>
                  {perms.filter((p) => p.group === g).map((p) => (
                    <tr key={p.permission} className="border-b border-border/60 hover:bg-muted/30">
                      <th scope="row" className="px-4 py-2.5 text-left font-normal">
                        <span className="font-medium">{p.description}</span>
                        <span className="block font-mono text-[11px] text-muted-foreground">{p.permission}</span>
                      </th>
                      {roles.map((r) => {
                        const on = has(r.role, p.permission);
                        const changed = draft[r.role] && draft[r.role]!.has(p.permission) !== (r.permissions ?? []).includes(p.permission);
                        return (
                          <td key={r.role} className="px-2 py-2.5 text-center">
                            {manage && r.editable ? (
                              <input type="checkbox" className={cn("size-4", changed && "outline-2 outline-offset-2 outline-warning-mark")} aria-label={`${titleCase(r.role)}: ${p.description}`}
                                checked={on} onChange={() => toggle(r.role, p.permission)} />
                            ) : on ? <Check className="mx-auto size-4 text-good" aria-label="Allowed" /> : <span className="text-muted-foreground" aria-label="Not allowed">·</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
