import { cn } from "@/lib/utils";

/**
 * Renders the small Markdown subset legal documents use: "## " headings, "- " lists and
 * paragraphs. Text is rendered as text, never as HTML.
 */
export function LegalText({ content, className }: { content: string; className?: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{para.join(" ")}</p>);
    if (list.length) blocks.push(<ul key={blocks.length} className="list-disc space-y-1 pl-5">{list.map((l, i) => <li key={i}>{l}</li>)}</ul>);
    para = [];
    list = [];
  };
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      flush();
    } else if (line.startsWith("## ")) {
      flush();
      blocks.push(<h2 key={blocks.length} className="pt-2 text-base font-semibold text-foreground">{line.slice(3)}</h2>);
    } else if (line.startsWith("- ")) {
      if (para.length) flush();
      list.push(line.slice(2));
    } else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return <div className={cn("grid gap-3 text-sm leading-relaxed text-m3-secondary", className)}>{blocks}</div>;
}

/** Human labels for document types, for links and lists. */
export const documentLabels: Record<string, string> = {
  terms: "Terms and Conditions",
  privacy_policy: "Privacy Policy",
  data_processing_notice: "Data Processing Notice",
  financial_intelligence_disclosure: "Financial Intelligence and Funding Services Disclosure",
  third_party_sharing_notice: "Third-Party Data Sharing Notice",
  funding_application_authorisation: "Funding Application Authorisation",
  data_retention_policy: "Data Retention Policy",
};
