import { cn } from "@/lib/utils";

/*
 * The hero's angled field: a sand plane cut at -12 degrees with solid ribbons drifting along the slant.
 * Solid fills only, no gradients. Ribbons sit in a 12-column, 80px-row grid inside the skewed plane, counted up from the bottom edge of the hero (row 10 is the last); the upper ones show only on wide screens, where the text has room, so they follow
 * its angle. They stop moving for people who ask for reduced motion.
 * On phones the rows shrink to 64px and stack from the bottom edge, so the band sits flush on the slant and directly under the hero copy.
 */
const ribbons: { col: string; row: number; tone: string; speed: number; delay: number }[] = [
  { col: "1 / 5", row: 10, tone: "bg-primary", speed: 11, delay: 0 },
  { col: "3 / 7", row: 9, tone: "bg-tertiary-fixed-dim", speed: 13, delay: -4 },
  { col: "1 / 3", row: 8, tone: "bg-white", speed: 9, delay: -2 },
  { col: "9 / 13", row: 10, tone: "bg-on-tertiary-fixed-variant", speed: 12, delay: -6 },
  { col: "11 / 13", row: 9, tone: "bg-series-2", speed: 10, delay: -1 },
  { col: "10 / 13", row: 6, tone: "bg-white", speed: 14, delay: -3 },
  { col: "12 / 13", row: 7, tone: "bg-primary", speed: 9, delay: -5 },
  { col: "8 / 11", row: 7, tone: "bg-tertiary-fixed-dim", speed: 15, delay: -7 },
  { col: "11 / 13", row: 5, tone: "bg-series-1", speed: 11, delay: -2 },
];

export function HeroRibbons() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-0 origin-top-left -skew-y-12 bg-accent">
        <div className="grid h-full grid-cols-12 grid-rows-[repeat(auto-fill,64px)] content-end sm:grid-rows-[repeat(auto-fill,80px)] sm:content-normal">
          {ribbons.map((r, i) => (
            <span key={i} className={cn("ribbon h-16 sm:h-20", r.tone, r.row < 8 ? "hidden lg:block" : r.row === 8 && "sm:hidden lg:block")}
              style={{ gridColumn: r.col, gridRow: `${r.row - 12} / ${r.row - 11}`, animationDuration: `${r.speed}s`, animationDelay: `${r.delay}s` }} />
          ))}
        </div>
      </div>
    </div>
  );
}
