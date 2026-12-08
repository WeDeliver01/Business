import type { ReactNode, SVGProps } from "react";

/**
 * Line icons drawn on a 24px grid with a 1.6 stroke. Original artwork for FORGE; flat colour only.
 */
export type IconName =
  | "home"
  | "check"
  | "list"
  | "folder"
  | "people"
  | "brain"
  | "book"
  | "beaker"
  | "flask"
  | "dice"
  | "gauge"
  | "spark"
  | "server"
  | "shield"
  | "gear"
  | "grid"
  | "plus"
  | "chevron"
  | "bolt"
  | "lock"
  | "branch";

const PATHS: Record<IconName, ReactNode> = {
  home: <path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" />,
  check: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5" />
    </>
  ),
  list: <path d="M9 7h10M9 12h10M9 17h10M5 7h.01M5 12h.01M5 17h.01" />,
  folder: (
    <path d="M3.5 7.5a1.5 1.5 0 0 1 1.5-1.5h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />
  ),
  people: (
    <>
      <circle cx="9" cy="9" r="3" />
      <path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" />
      <circle cx="16.5" cy="8" r="2.4" />
      <path d="M15.5 13.2c2.4-.2 4.4 1.2 5 4" />
    </>
  ),
  brain: (
    <>
      <path d="M12 5.5v13" />
      <path d="M12 6.5a3 3 0 0 0-5.6-1.2A3 3 0 0 0 4.5 10a3 3 0 0 0 .8 5A3 3 0 0 0 9 19a3 3 0 0 0 3-1.5" />
      <path d="M12 6.5a3 3 0 0 1 5.6-1.2A3 3 0 0 1 19.5 10a3 3 0 0 1-.8 5A3 3 0 0 1 15 19a3 3 0 0 1-3-1.5" />
    </>
  ),
  book: (
    <path d="M5 5.5A1.5 1.5 0 0 1 6.5 4H19v14H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19M9 8h6" />
  ),
  beaker: (
    <path d="M9 4h6M10 4v5.5L5.2 18a1.5 1.5 0 0 0 1.3 2.2h11a1.5 1.5 0 0 0 1.3-2.2L14 9.5V4M7.5 15h9" />
  ),
  flask: (
    <>
      <path d="M4 20 10 4h4l6 16z" />
      <path d="M7 13h10" />
    </>
  ),
  dice: (
    <>
      <rect x="4.5" y="4.5" width="15" height="15" rx="3" />
      <path d="M9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01" strokeWidth="2.4" />
    </>
  ),
  gauge: (
    <>
      <path d="M4.5 17a8 8 0 1 1 15 0" />
      <path d="m12 14 3.5-4.5" />
      <circle cx="12" cy="14" r="1" />
    </>
  ),
  spark: <path d="M12 3.5 13.8 10l6.7 2-6.7 2L12 20.5 10.2 14l-6.7-2 6.7-2z" />,
  server: (
    <>
      <rect x="4" y="4.5" width="16" height="6" rx="1.5" />
      <rect x="4" y="13.5" width="16" height="6" rx="1.5" />
      <path d="M7.5 7.5h.01M7.5 16.5h.01" strokeWidth="2.4" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6" />
    </>
  ),
  grid: (
    <path
      d="M6 6h.01M12 6h.01M18 6h.01M6 12h.01M12 12h.01M18 12h.01M6 18h.01M12 18h.01M18 18h.01"
      strokeWidth="3"
    />
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  chevron: <path d="m9.5 6 6 6-6 6" />,
  bolt: <path d="M13 3.5 5.5 13.5H12l-1 7 7.5-10H12z" />,
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  branch: (
    <>
      <circle cx="7" cy="6" r="2" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="17" cy="8" r="2" />
      <path d="M7 8v8M17 10c0 4-6 3-9.2 6.4" />
    </>
  ),
};

export function Icon({
  name,
  size = 20,
  ...rest
}: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}

/** A flat, rounded-square app tile with a white glyph. */
export function AppIcon({ name, color, size = 44 }: { name: IconName; color: string; size?: number }) {
  return (
    <span
      className="app-icon"
      style={{ background: color, width: size, height: size, borderRadius: size * 0.26 }}
    >
      <Icon name={name} size={size * 0.56} stroke="#fff" />
    </span>
  );
}

/** The FORGE mark: an F set in a rounded square. Original. */
export function ForgeMark({ size = 22, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill={color} />
      <path
        d="M9 17.5v-11h7M9 12h5.2"
        stroke="#fff"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}
