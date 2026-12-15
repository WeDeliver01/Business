"use client";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { LegalText } from "@/components/privacy/legal-text";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";

export default function LegalDocumentPage() {
  return <Suspense><LegalDocument /></Suspense>;
}

function LegalDocument() {
  const { type } = useParams<{ type: string }>();
  const version = useSearchParams().get("version");
  const current = $api.useQuery("get", "/api/v1/legal/{documentType}", { params: { path: { documentType: type } } });
  const older = $api.useQuery("get", "/api/v1/legal/{documentType}/versions/{version}", { params: { path: { documentType: type, version: version ?? "" } } }, { enabled: !!version });
  const doc = version ? older.data : current.data;
  const error = current.error ?? older.error;
  if (error) return <ErrorNote error={error} />;
  if (!doc || !current.data) return <Skeleton className="h-[60vh]" />;
  const shownIsCurrent = doc.id === current.data.id;
  return (
    <article>
      <p className="label-caps mb-1.5 text-on-tertiary-fixed-variant">Legal</p>
      <h1 className="text-headline-sm md:text-[28px]">{doc.title}</h1>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>Version {doc.version}</span>
        <span aria-hidden>·</span>
        <span>{doc.status === "published" ? `In force since ${date(doc.effective_at)}` : `Replaced; published ${date(doc.published_at)}`}</span>
        {!shownIsCurrent && <Badge tone="warning">Earlier version</Badge>}
      </div>
      {!shownIsCurrent && (
        <p className="mt-3 text-sm">You are reading an earlier version. <Link className="font-semibold underline-offset-4 hover:underline" href={`/legal/${type}`}>Read the version in force</Link>.</p>
      )}
      <Card className="mt-6"><CardContent className="pt-6"><LegalText content={doc.content ?? ""} /></CardContent></Card>
      {(current.data.versions ?? []).length > 1 && (
        <section className="mt-6">
          <h2 className="text-sm font-semibold">All versions</h2>
          <ul className="mt-2 grid gap-1 text-sm">
            {(current.data.versions ?? []).map((v) => (
              <li key={v.id}>
                <Link className="underline-offset-4 hover:underline" href={v.id === current.data.id ? `/legal/${type}` : `/legal/${type}?version=${encodeURIComponent(v.version)}`}>
                  Version {v.version}
                </Link>{" "}
                <span className="text-muted-foreground">{date(v.published_at)}{v.summary ? `: ${v.summary}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
