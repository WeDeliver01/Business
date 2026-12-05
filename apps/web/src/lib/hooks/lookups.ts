"use client";
import { $api } from "@/lib/api/client";
import { useBiz } from "./business";

const long = { staleTime: 5 * 60_000 };

export function useAccounts() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/accounts", { params: { path } }, long);
}
export function useTaxRates() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/tax-rates", { params: { path } }, long);
}
export function useCustomers() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/customers", { params: { path } });
}
export function useSuppliers() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/suppliers", { params: { path } });
}
export function useBankAccounts() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/bank-accounts", { params: { path } });
}
export function useProjects() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/projects", { params: { path } }, long);
}
export function useCostCentres() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/cost-centres", { params: { path } }, long);
}
