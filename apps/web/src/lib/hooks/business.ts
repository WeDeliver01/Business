"use client";
import { useParams } from "next/navigation";
import { $api } from "@/lib/api/client";

export function useBusinessId(): string {
  const { businessId } = useParams<{ businessId: string }>();
  return businessId;
}

/** Path parameters for every business-scoped call. */
export function useBiz() {
  const businessID = useBusinessId();
  return { businessID, path: { businessID } } as const;
}

export function useBusiness() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}", { params: { path } });
}

/**
 * What the signed-in member may do here. The API enforces every permission; this only decides
 * what the interface offers, so nobody is shown a button that would be refused.
 */
export function useCan() {
  const { data } = useBusiness();
  const perms = new Set(data?.permissions ?? []);
  return (perm: string) => perms.has(perm);
}

export function useMe() {
  return $api.useQuery("get", "/api/v1/me", {}, { retry: false, staleTime: 60_000 });
}
