"use client";
import type { Schemas } from "@/lib/api/client";
import { AgeingView, BalanceSheetView, BreakEvenView, CashFlowView, ProfitabilityView, ProfitAndLossView, TrialBalanceView, VATView } from "./views";

/** Renders any report payload by its slug: the live report and a saved snapshot use the same view. */
export function ReportBody({ slug, data, businessId }: { slug: string; data: unknown; businessId: string }) {
  switch (slug) {
    case "profit-and-loss": return <ProfitAndLossView r={data as Schemas["ProfitAndLoss"]} businessId={businessId} />;
    case "balance-sheet": return <BalanceSheetView r={data as Schemas["BalanceSheet"]} businessId={businessId} />;
    case "cash-flow": return <CashFlowView r={data as Schemas["CashFlow"]} businessId={businessId} />;
    case "trial-balance": return <TrialBalanceView r={data as Schemas["TrialBalance"]} businessId={businessId} />;
    case "vat": return <VATView r={data as Schemas["VATReport"]} businessId={businessId} />;
    case "aged-receivables":
    case "aged-payables": return <AgeingView r={data as Schemas["Ageing"]} businessId={businessId} />;
    case "profitability": return <ProfitabilityView r={data as Schemas["Profitability"]} businessId={businessId} />;
    case "break-even": return <BreakEvenView r={data as Schemas["BreakEven"]} businessId={businessId} />;
    default: return null;
  }
}
