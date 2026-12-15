import Link from "next/link";
import { Brand } from "@/components/shell/brand";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-sidebar-border bg-sidebar">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4 md:px-8">
          <Link href="/" aria-label="Mind your Business home"><Brand /></Link>
          <Link href="/legal" className="text-sm font-medium text-muted-foreground hover:text-foreground">Legal documents</Link>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-10 md:px-8">{children}</main>
    </div>
  );
}
