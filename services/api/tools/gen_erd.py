#!/usr/bin/env python3
"""Writes docs/reference/erd.md: Mermaid entity diagrams per domain, read from a migrated database.

    MIGRATE_DATABASE_URL=postgres://... python3 tools/gen_erd.py ../../docs/reference/erd.md

Reads columns, primary keys and foreign keys from the catalogue, so the diagrams match the
migrations exactly. Needs only psql on the PATH.
"""
import csv, io, os, subprocess, sys

DOMAINS = [
    ("Tenancy, identity and access", "Every business-owned row carries business_id; row-level security limits each query to the caller's business.",
     ["businesses", "users", "business_members", "role_permissions", "invitations", "sessions", "password_resets", "security_events", "audit_logs", "notifications", "idempotency_keys", "number_sequences", "integration_connections"]),
    ("Ledger", "The double-entry core. Every financial document posts one balanced journal entry; reports read only journal lines.",
     ["accounts", "tax_rates", "accounting_periods", "journal_entries", "journal_lines", "cost_centres", "projects", "jobs", "customers", "suppliers"]),
    ("Sales, purchases and payments", "Invoices and bills post to receivables and payables; payments settle them through allocations.",
     ["customers", "suppliers", "products", "invoices", "invoice_lines", "bills", "bill_lines", "payments", "payment_allocations", "transactions", "journal_entries"]),
    ("Banking and reconciliation", "Imported statement lines are immutable; a match links each line to the ledger entries that explain it.",
     ["bank_accounts", "bank_imports", "bank_transactions", "reconciliation_matches", "accounts", "journal_entries", "documents"]),
    ("Operations", "Dimensions for profitability, fixed assets with their depreciation, budgets and recurring commitments.",
     ["cost_centres", "projects", "jobs", "customers", "assets", "depreciation_records", "budgets", "budget_lines", "recurring_commitments", "accounts", "journal_entries"]),
    ("Procurement", "Request, quote, order, receive, bill: each step keeps a link to the one before it.",
     ["purchase_requests", "purchase_request_lines", "supplier_quotes", "supplier_quote_lines", "purchase_orders", "purchase_order_lines", "goods_receipts", "goods_receipt_lines", "suppliers", "supplier_products", "products", "bills"]),
    ("Forecasting, reports and readiness", "Saved outputs: scenario inputs, forecast snapshots for accuracy tracking, report snapshots and readiness scores.",
     ["forecast_scenarios", "forecast_assumptions", "forecast_snapshots", "financial_reports", "readiness_assessments", "documents", "customers"]),
    ("Customers and pipeline (Business management)", "Leads move through stages and convert to the same customers row Finance invoices. None of these tables is read by the ledger.",
     ["pipeline_stages", "leads", "lead_stage_history", "interactions", "customers", "customer_contacts", "tasks"]),
    ("Work and people (Business management)", "Projects are the same rows Finance tags journal lines with; tasks, milestones and members are operational only.",
     ["projects", "project_members", "milestones", "tasks", "task_checklist_items", "comments", "teams", "employees", "leave_requests", "workflow_templates", "workflow_runs", "workflow_run_steps"]),
    ("Assets, stock and shared documents (Business management)", "The asset register optionally links to a fixed asset; stock movements hold quantities, never values. One document can link to many records.",
     ["asset_register", "maintenance_records", "assets", "stock_movements", "products", "goods_receipts", "documents", "document_links"]),
    ("Online stores", "Orders and products read from WooCommerce or Shopify, or pushed by a custom store. An order posts to the ledger only when its store records sales in the books.",
     ["stores", "store_orders", "store_order_lines", "store_products", "store_sync_runs", "store_sync_queue", "bank_accounts", "accounts", "customers", "products", "journal_entries"]),
    ("Membership billing", "A membership belongs to a person and covers every business they own. Invoices are paid by EFT; each payment recorded against one extends the membership. Global tables, read by user id.",
     ["users", "memberships", "membership_invoices", "membership_payments"]),
    ("Platform console", "Every console and command-line action by a platform admin, append-only; actions on a business are also written to its audit_logs.",
     ["platform_audit", "users", "businesses"]),
    ("Privacy and data governance", "Versioned legal documents whose published wording never changes, and an append-only record of every acknowledgement and permission decision. Requests, incidents and retention are the Information Officer's.",
     ["legal_documents", "legal_document_notices", "processing_purposes", "permission_records", "privacy_requests", "security_incidents", "retention_rules", "users", "businesses"]),
    ("Financial intelligence", "A versioned score model and recorded assessments. Figures are calculated from journal lines per request; an assessment stores its result as calculated.",
     ["health_score_models", "financial_health_assessments", "businesses"]),
    ("Funding", "Providers and opportunities are global; interests, events, sharing authorisations and disclosure logs are tenant rows. Nothing is disclosed without an active authorisation, and every attempt is logged.",
     ["funding_providers", "funding_opportunities", "funding_interests", "funding_interest_events", "data_sharing_authorisations", "data_disclosure_logs", "legal_documents", "businesses"]),
]

def query(url, sql):
    out = subprocess.run(["psql", url, "-X", "-q", "--csv", "-c", sql], check=True, capture_output=True, text=True).stdout
    return list(csv.DictReader(io.StringIO(out)))

def main():
    url = os.environ.get("MIGRATE_DATABASE_URL") or os.environ["DATABASE_URL"]
    out = sys.argv[1] if len(sys.argv) > 1 else "../../docs/reference/erd.md"
    cols = query(url, """
        select c.table_name, c.column_name, case when c.data_type = 'USER-DEFINED' then c.udt_name else c.data_type end as data_type, c.is_nullable, c.ordinal_position
        from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
        where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.table_name <> 'goose_db_version'
        order by c.table_name, c.ordinal_position""")
    keys = query(url, """
        select tc.table_name, kcu.column_name, tc.constraint_type, ccu.table_name as ref_table
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
        left join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and tc.constraint_type = 'FOREIGN KEY'
        where tc.table_schema = 'public' and tc.constraint_type in ('PRIMARY KEY', 'FOREIGN KEY')""")
    tables = {}
    for c in cols:
        tables.setdefault(c["table_name"], []).append(c)
    pk, fk = set(), {}
    for k in keys:
        if k["constraint_type"] == "PRIMARY KEY":
            pk.add((k["table_name"], k["column_name"]))
        elif k["ref_table"]:
            fk.setdefault((k["table_name"], k["column_name"]), set()).add(k["ref_table"])
    rls = {r["relname"] for r in query(url, "select relname from pg_class where relrowsecurity and relnamespace = 'public'::regnamespace")}

    covered = set()
    lines = ["# Entity relationships", "",
             "Generated by `python3 tools/gen_erd.py` from a migrated database. Do not edit by hand.", "",
             f"{len(tables)} tables; {len(rls)} enforce row-level security. Money columns are bigint cents; quantities and rates are numeric. "
             "`business_id` links are omitted from the diagrams below because every tenant table has one.", ""]
    for title, note, names in DOMAINS:
        names = [n for n in names if n in tables]
        covered.update(names)
        lines += [f"## {title}", "", note, "", "```mermaid", "erDiagram"]
        for t in names:
            lines.append(f"    {t} {{")
            for c in tables[t]:
                tag = "PK" if (t, c["column_name"]) in pk else "FK" if (t, c["column_name"]) in fk else ""
                typ = c["data_type"].replace(" ", "_").replace("timestamp_with_time_zone", "timestamptz").replace("character_varying", "varchar")
                lines.append(f"        {typ} {c['column_name']}{' ' + tag if tag else ''}")
            lines.append("    }")
        seen = set()
        for (t, col), refs in sorted(fk.items()):
            for ref in sorted(refs):
                if t in names and ref in names and ref != "businesses" and col != "business_id" and (t, ref, col) not in seen:
                    seen.add((t, ref, col))
                    nullable = next(c["is_nullable"] for c in tables[t] if c["column_name"] == col) == "YES"
                    lines.append(f'    {ref} ||--{"o{" if nullable else "|{"} {t} : "{col}"')
        lines += ["```", ""]
    missing = sorted(set(tables) - covered)
    if missing:
        sys.exit(f"tables not assigned to a domain: {', '.join(missing)}")
    lines += ["## Row-level security", "", "Tables without a policy hold no tenant data (users, sessions and global reference rows):", "",
              ", ".join(f"`{t}`" for t in sorted(set(tables) - rls)) or "none", ""]
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    open(out, "w").write("\n".join(lines))
    print(f"wrote {out}: {len(tables)} tables")

main()
