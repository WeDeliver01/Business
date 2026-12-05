"use client";
import { Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useTeams } from "@/components/biz/team";
import { TeamNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz, useCan } from "@/lib/hooks/business";

export default function TeamsPage() {
  const { businessID } = useBiz();
  const can = useCan();
  const q = useTeams();
  const [editing, setEditing] = useState<Schemas["Team"] | "new" | null>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="People" title="Teams" description="Group people by team or department for the directory, leave calendar and reporting."
        actions={can("team.manage") && <Button onClick={() => setEditing("new")}><Plus /> New team</Button>} />
      <TeamNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-32" /></div> : rows.length === 0 ? <Empty title="No teams yet" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Team</TH><TH>Description</TH><TH numeric>People</TH><TH /></TR></THead>
            <TBody>
              {rows.map((t) => (
                <TR key={t.id}>
                  <TD className="font-medium">{t.name}{!t.is_active && <Badge className="ml-2">archived</Badge>}</TD>
                  <TD className="text-muted-foreground">{t.description ?? "-"}</TD>
                  <TD numeric><Link className="hover:underline" href={`/b/${businessID}/team?team_id=${t.id}`}>{t.member_count}</Link></TD>
                  <TD className="text-right">{can("team.manage") && <Button size="sm" variant="ghost" onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}><Pencil /></Button>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <TeamDialog team={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function TeamDialog({ team, onClose }: { team?: Schemas["Team"]; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ name: team?.name ?? "", description: team?.description ?? "", active: team?.is_active ?? true });
  return (
    <FormDialog title={team ? `Edit ${team.name}` : "New team"} submitLabel="Save" success="Team saved" onClose={onClose}
      onSubmit={() => team
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/teams/{id}", { params: { path: { ...path, id: team.id } }, body: { name: v.name, description: v.description, is_active: v.active } })
        : fetchClient.POST("/api/v1/businesses/{businessID}/teams", { params: { path }, body: { name: v.name, description: orNull(v.description) } })}>
      <Field label="Name" htmlFor="tm-name"><Input id="tm-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field label="Description" htmlFor="tm-desc"><Textarea id="tm-desc" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      {team && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Active</label>}
    </FormDialog>
  );
}
