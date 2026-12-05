"use client";
import { useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Trash2 } from "lucide-react";
import { useState } from "react";
import { Avatar } from "@/components/biz/people";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { $api, fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useBiz, useMe } from "@/lib/hooks/business";

const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Discussion on a record. Mentions are plain text; the record's watchers are notified. */
export function Comments({ entityType, entityId }: { entityType: string; entityId: string }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/comments", { params: { path, query: { entity_type: entityType, entity_id: entityId } } });
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = q.data?.data ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["get", "/api/v1/businesses/{businessID}/comments"] });
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><MessageSquare className="size-4 text-muted-foreground" />Comments</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        {rows.length === 0 && <p className="text-sm text-muted-foreground">No comments yet.</p>}
        <ul className="grid gap-4">
          {rows.map((c) => (
            <li key={c.id} className="flex gap-3">
              <Avatar name={c.author_name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm"><span className="font-semibold">{c.author_name}</span> <span className="text-xs text-muted-foreground">{when.format(new Date(c.created_at))}{c.edited_at ? " · edited" : ""}</span></p>
                <p className="mt-0.5 whitespace-pre-line text-sm">{c.body}</p>
              </div>
              {me?.id === c.author_id && (
                <button type="button" aria-label="Delete comment" className="self-start rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={async () => {
                    try {
                      await fetchClient.DELETE("/api/v1/businesses/{businessID}/comments/{id}", { params: { path: { ...path, id: c.id } } });
                      refresh();
                    } catch (e) { applyApiError(e); }
                  }}><Trash2 className="size-4" /></button>
              )}
            </li>
          ))}
        </ul>
        <form className="grid gap-2" onSubmit={async (e) => {
          e.preventDefault();
          if (!body.trim()) return;
          setBusy(true);
          try {
            await fetchClient.POST("/api/v1/businesses/{businessID}/comments", { params: { path }, body: { entity_type: entityType, entity_id: entityId, body } });
            setBody("");
            refresh();
          } catch (err) { applyApiError(err); } finally { setBusy(false); }
        }}>
          <label htmlFor={`c-${entityId}`} className="sr-only">Add a comment</label>
          <Textarea id={`c-${entityId}`} rows={2} placeholder="Add a comment" value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="flex justify-end"><Button type="submit" size="sm" loading={busy} disabled={!body.trim()}>Comment</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}
