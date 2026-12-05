# 0011. Two workspaces over one data layer

Status: accepted

## Context

Cycle 1 adds the everyday running of a business: customers and pipeline, tasks and projects, people and leave, checklists, assets, stock and approvals. Putting these screens beside the accounting screens in one menu made the product read as an accounting application with extra tools attached. The owner asked for Business Management and Financial Management to be two separate, equally important workspaces. The guardrails were: no rewrite of authentication, the ledger or reconciliation, and operational records never write to ledger tables.

## Decision

The separation happens in the web app only. Underneath, there is one API, one database, one identity and permission model, one document store and one integration layer.

- **Navigation.** Each workspace has its own sidebar, dashboard and top bar label. Business Management is the default landing page (`/b/{id}`). Financial Management lives under `/b/{id}/finance/...`, and the old finance URLs redirect there. A switch at the top of the sidebar moves between the two. Shared pages (settings, documents, notifications) keep whichever workspace the user came from.
- **Shared records, two views.** A customer is one `customers` row. The Business view (`/crm/customers/{id}`) shows the relationship: people, interactions, tasks, projects, leads and a timeline. The Finance view (`/finance/invoices/customers/{id}`) shows invoices, receipts, ageing and billing terms. Each view links to the other. Projects work the same way. The project page shows delivery work (milestones, tasks, members) and a read-only budget and profitability panel from posted journal lines, which links into Finance.
- **Permissions decide what crosses over.** The relationship endpoint includes a commercial summary only for callers with `sales.view`. Credit limits and terms need `sales.manage`. Business users without finance permissions see no money.
- **Operational modules do not post.** CRM, work, people, workflows, the asset register and stock movements have their own tables. None of them inserts into `journal_entries` or `journal_lines`. Stock holds quantities only. The asset register links to a fixed asset when there is one, but it does not depreciate anything.
- **Documents** are stored once and can be linked to many records through `document_links`. The library moved out of Settings into its own page.

## Consequences

- Each workspace can grow without crowding the other, and a business user can work all day without seeing a ledger.
- Pages are duplicated where the two audiences differ, such as the two customer views and the two dashboards. That is intended, but a change to a shared concept like a customer's name now has to be checked in both.
- Because there is one data layer, nothing needs syncing: a lead converted in Business is the customer Finance invoices, with no copy in between.
- Stock is not valued, and received revenue is not attributed to projects. The UI says so where the numbers appear. Inventory accounting and cash attribution are separate decisions for a later cycle.
