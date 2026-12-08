import { monotonicFactory } from "ulid";

const next = monotonicFactory();

/** ULIDs sort by creation time, which keeps event and audit ordering stable across services. */
export function newId(): string {
  return next();
}

export function newPrefixedId(prefix: string): string {
  return `${prefix}_${next().toLowerCase()}`;
}
