// Amounts arrive as integer cents (ZAR). Formatting never rounds a stored figure: cents are
// shown in full unless a compact form is asked for, and compact forms are labelled as such.

// South African convention as the API writes it: R 1 234 567.89 (space thousands, point decimal).
function group(n: bigint): string {
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
}
function formatCents(abs: number, whole: boolean): string {
  const c = BigInt(Math.round(abs));
  if (whole) return `R\u00a0${group((c + 50n) / 100n)}`;
  return `R\u00a0${group(c / 100n)}.${(c % 100n).toString().padStart(2, "0")}`;
}
const compact = new Intl.NumberFormat("en-ZA", { notation: "compact", maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", year: "numeric" });
const monthFmt = new Intl.DateTimeFormat("en-ZA", { month: "short", year: "2-digit" });

export function money(cents: number | null | undefined, opts: { whole?: boolean; sign?: boolean } = {}): string {
  if (cents === null || cents === undefined) return "-";
  const s = formatCents(Math.abs(cents), !!opts.whole);
  if (cents < 0) return `-${s}`;
  return opts.sign && cents > 0 ? `+${s}` : s;
}

/** Compact amount for axis ticks and tight tiles: R 1.2m. The full figure is always one hover away. */
export function moneyCompact(cents: number): string {
  const v = cents / 100;
  const s = `R ${compact.format(Math.abs(v)).replace("M", "m").replace("K", "k")}`;
  return v < 0 ? `-${s}` : s;
}

/** Basis points as a percentage: 2550 -> 25.5%. */
export function pct(bp: number | null | undefined, digits = 1): string {
  if (bp === null || bp === undefined) return "-";
  return `${(bp / 100).toFixed(digits)}%`;
}

export function date(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
}

export function month(iso: string): string {
  const d = new Date(iso.length === 7 ? `${iso}-01T00:00:00` : `${iso.slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : monthFmt.format(d);
}

/** Today in South Africa (SAST), as the API counts days. */
export function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** Parses a typed amount like "1 250,50" or "1250.50" into cents, or null when it is not one. */
export function parseCents(input: string): number | null {
  const s = input.replace(/[\sR]/g, "").replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return s.startsWith("-") ? -cents : cents;
}

export function titleCase(s: string): string {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** First day of the financial year containing `iso`, for a year that ends in `endMonth` (1 to 12). */
export function financialYearStart(iso: string, endMonth: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const startMonth = (endMonth % 12) + 1;
  const year = m >= startMonth ? y : y - 1;
  return `${startMonth === 1 ? y : year}-${String(startMonth).padStart(2, "0")}-01`;
}

export function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** "1 order", "3 orders": counts read as sentences. Pass `many` for irregular plurals. */
export function count(n: number, one: string, many = one + "s"): string {
  return `${n.toLocaleString("en-ZA")} ${n === 1 ? one : many}`;
}

/** "Chrome on macOS" from a user-agent string; the raw string stays available as a tooltip. */
export function deviceName(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|node|Go-http/i.test(ua) ? "API client" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}
