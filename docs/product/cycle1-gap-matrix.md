# Cycle 1: what is built against the specification

This compares the Cycle 1 specification (Business management layer and workspace separation) with what is merged, and lists what is left. "Tested" names the Go integration test (`services/api/tests`) or the browser test (`apps/web/e2e`) that covers the item. The decision record is [ADR 0011](../adr/0011-two-workspaces-one-data-layer.md).

## Workspace separation

| Requirement | State | Where | Tested |
|---|---|---|---|
| Business and Finance as separate workspaces, each with its own navigation, dashboard and screens | Built | `components/shell/nav.ts`, `sidebar.tsx`, `topbar.tsx`; Business at `/b/{id}`, Finance at `/b/{id}/finance` | `business.spec.ts`: workspace separation |
| Business Management is the primary landing page | Built | Sign-in and onboarding land on the Business overview | `onboarding.spec.ts`, `invitation.spec.ts` |
| Shared identity, permissions, documents and integrations | Built (unchanged layer) | One API and database; documents linked to many records | `TestDocumentLinkedToManyRecords` |
| One customer profile seen from both workspaces | Built | `/crm/customers/{id}` (relationship) and `/finance/invoices/customers/{id}` (invoices, receipts, ageing) | `TestSharedCustomerProfileSeparatesFinance`, `business.spec.ts`: shared customer, `TestPaymentsFilterByCustomer` |
| Projects connect to budgets, cost and profitability without turning Business into accounting | Built | Read-only finance panel on the project page; budgets need `operations.manage` | `TestPurchasingAndStockStayOffTheLedger` |
| Old finance URLs keep working | Built | Redirects in `next.config.ts` | `figures.spec.ts` |

## Functional areas (P0 unless marked)

| Area | Item | State | Tested |
|---|---|---|---|
| Overview | Owner dashboard with operational tiles, action list, my work, financial snapshot; every count opens its records | Built | `TestOverviewDrillsMatchLists`, `business.spec.ts`: overview drills |
| CRM | Customer directory, contacts, lead records, pipeline stages, interactions, follow-up tasks | Built | `TestLeadConversionDoesNotDuplicateCustomers`, `business.spec.ts`: lead capture |
| CRM | Lead conversion without duplicating the customer | Built, with duplicate check | `TestLeadConversionDoesNotDuplicateCustomers` |
| CRM | Quotes | Not built. The document category exists; a quote document type is still open | None |
| CRM (P1) | Email and calendar integrations, web lead forms, sequences | Not built | None |
| Work | Tasks with assignment, due dates, status, checklist, comments, board and list | Built | `TestTaskVisibilityAndStaleEdits`, `business.spec.ts`: task |
| Work | Projects, milestones, members, link to customer, progress from tasks | Built | `TestBusinessEndpointsSmoke`, `business.spec.ts` |
| Work (P1) | Project budgets and profitability | Built (budget fields plus posted figures) | `TestPurchasingAndStockStayOffTheLedger` |
| Work (P1) | Time tracking, dependencies, project templates | Not built | None |
| Team | Directory, teams, manager, employment status, leave requests and balances, leave calendar | Built | `TestLeaveApprovalSegregation`, `business.spec.ts`: leave |
| Team | Onboarding checklist | Built (template started when an employee is added) | `TestOnboardingChecklist` |
| Team (P1) | Shifts, attendance, performance reviews | Not built | None |
| Workflows | Checklist templates, runs, evidence, approvals inbox for purchasing and leave | Built | `TestOnboardingChecklist`, `TestSegregationOfDuties` |
| Workflows | Expense claim approvals | Not built. No expense claim record exists yet | None |
| Workflows (P1) | Conditional multi-step approvals, escalations, recurring schedules | Not built | None |
| Inventory | Catalogue and stock quantities, explicitly non-accounting | Built: quantities only, labelled on screen | `TestPurchasingAndStockStayOffTheLedger`, `business.spec.ts`: stock |
| Inventory (P1) | Movements, receiving from purchase orders, reorder alerts | Built | `TestPurchasingAndStockStayOffTheLedger` |
| Inventory (P1) | Valuation | Not built, by decision | None |
| Suppliers | Directory and bills connected to accounting | Built (earlier cycle) | `TestBillDuplicatesAndVATInput`, `TestProcureToPayWithThreeWayMatch` |
| Assets | Register with custodian, location, warranty; maintenance schedule and history | Built | `TestBusinessEndpointsSmoke` |
| Documents | Central library, links to many records, categories | Built. Versions and folders are not | `TestDocumentLinkedToManyRecords` |
| Activity | Notifications page, recent activity feed, record timelines | Built | `TestBusinessEndpointsSmoke` |
| Insights | Operational performance page (sales, delivery, people, upkeep) | Built. Financial performance stays in Finance reports | None (reads the same lists the overview tests cover) |
| Finance (added) | Manual money entry: accounts including savings and investments, income with sources, transfers, balance updates | Built, Money page at `/finance/money` | `TestManualMoneyEntry`, `money.spec.ts` |

## Acceptance scenarios (specification section 12.1)

| # | Scenario | State |
|---|---|---|
| 17 | Lead, interaction, follow-up, conversion without duplicate | Passes: Go and browser tests |
| 18 | Project with milestones and tasks; progress updates on completion | Passes |
| 19 | Employees see only permitted tasks and records | Passes: another person's task returns 403; employment details only for managers and the person |
| 20 | Purchase request routes to the approver; no self-approval | Passes (`TestSegregationOfDuties`) |
| 21 | Approved purchase order creates no expense journal | Passes |
| 22 | Partial goods receipt updates stock for accepted quantities only | Passes |
| 23 | A bill linked to an order posts once; a retry does not duplicate it | Passes (idempotency keys, `TestProcureToPayWithThreeWayMatch`) |
| 24 | Invoice from an accepted quote | Not met: quotes are not built |
| 25 | Dashboard counts link to the exact filtered records | Passes |
| 26 | Financial regression suite passes; ledger totals unchanged by the migration | Passes: the whole Go suite, and migration 00003 touches no ledger table |

## Known limits

- Leave days skip weekends but not South African public holidays.
- Received cash is not attributed to projects. Project revenue is accrual revenue from tagged invoice lines.
- On the Insights page, the lead source breakdown counts the last 30 days only.
