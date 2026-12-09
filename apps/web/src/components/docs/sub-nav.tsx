"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useBusinessId } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

/** Secondary navigation inside an area, as real links so each view has its own URL. */
/** absolute: hrefs are used as given (the platform console), not under /b/{id}. */
export function SubNav({ items, absolute }: { items: { href: string; label: string; exact?: boolean }[]; absolute?: boolean }) {
  const id = useBusinessId();
  const pathname = usePathname();
  return (
    <nav aria-label="Section" className="mb-6 flex gap-1 overflow-x-auto border-b">
      {items.map((i) => {
        const href = absolute ? i.href : `/b/${id}${i.href}`;
        const active = i.exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={i.href} href={href} aria-current={active ? "page" : undefined}
            className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
              active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
