import { cn } from "@/lib/utils";

/** The product mark and name. */
export function Brand({ inverse = false }: { inverse?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className={cn("grid size-8 place-items-center rounded-md text-sm font-bold", inverse ? "bg-tertiary-fixed text-on-tertiary-fixed" : "bg-m3-primary text-white")} aria-hidden>M</span>
      <span className={cn("text-[15px] font-semibold tracking-tight", inverse ? "text-white" : "text-foreground")}>Mind your Business</span>
    </span>
  );
}
