import { cn } from "@/lib/utils";

/**
 * The product wordmark: "mind your business" in lowercase with "business" in heavy weight,
 * followed by a tan dot. The product's name in running text stays "Mind your Business".
 */
export function Brand({ size = "md", className }: { size?: "md" | "lg"; className?: string }) {
  return (
    <span role="img" aria-label="Mind your Business"
      className={cn("inline-flex items-baseline whitespace-nowrap font-medium tracking-[-0.02em] text-foreground", size === "lg" ? "text-[22px]" : "text-[17px]", className)}>
      <span aria-hidden>mind your <b className="font-extrabold">business</b></span>
      <span aria-hidden className={cn("ml-1 inline-block rounded-full border-foreground bg-tertiary-fixed", size === "lg" ? "size-2 border-2" : "size-1.5 border-[1.5px]")} />
    </span>
  );
}
