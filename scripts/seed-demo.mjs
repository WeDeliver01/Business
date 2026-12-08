#!/usr/bin/env node
// Builds a fictional demo business through the public API, so every figure the app shows is
// derived from journals the ledger actually posted. Nothing is written to the database directly.
//
//   API_URL=http://localhost:8080 node scripts/seed-demo.mjs
//
// The business, its customers and suppliers are invented. Re-running creates a new demo user.

const API = (process.env.API_URL ?? "http://localhost:8080").replace(/\/$/, "");
const EMAIL = process.env.DEMO_EMAIL ?? "demo@business-os.local";
const PASSWORD = process.env.DEMO_PASSWORD ?? "harbour and vine local seed";

let token = "";
let biz = "";

async function call(method, path, body, expect = [200, 201, 204], attempt = 0) {
  const url = path.startsWith("/api") ? API + path : `${API}/api/v1/businesses/${biz}${path}`;
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 429 && attempt < 30) {
    // The API rate-limits each user; wait for the bucket to refill rather than fail.
    await new Promise((r) => setTimeout(r, 2000));
    return call(method, path, body, expect, attempt + 1);
  }
  if (!expect.includes(res.status)) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// Deterministic pseudo-random numbers, so every run builds the same books.
let seed = 20261205;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const between = (lo, hi) => Math.round(lo + rnd() * (hi - lo));

const sast = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Johannesburg" }));
const TODAY = sast();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monthDay = (monthsBack, day) => { const d = new Date(TODAY.getFullYear(), TODAY.getMonth() - monthsBack, 1); d.setDate(Math.min(day, 28)); return d; };
const past = (d) => d <= TODAY;

async function main() {
  // Sign up, or sign in if the demo user exists already.
  try {
    const r = await call("POST", "/api/v1/auth/register?tokens=body", { email: EMAIL, password: PASSWORD, full_name: "Thandi Mokoena", accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true }, [201]);
    token = r.tokens.access_token;
  } catch {
    const r = await call("POST", "/api/v1/auth/login?tokens=body", { email: EMAIL, password: PASSWORD });
    token = r.tokens.access_token;
  }
  const b = await call("POST", "/api/v1/businesses", {
    legal_name: "Harbour & Vine Catering (Pty) Ltd", trading_name: "Harbour & Vine", registration_number: "2019/482117/07",
    industry: "Hospitality and events", vat_registered: true, vat_number: "4870293315", financial_year_end_month: 2,
    email: "accounts@harbourandvine.example", phone: "021 555 0142", address: "14 Bree Street, Cape Town, 8001",
  });
  biz = b.id;
  console.log(`business ${biz}`);

  const accounts = (await call("GET", "/accounts")).data;
  const acc = (code) => accounts.find((a) => a.code === code).id;

  const opening = monthDay(13, 28);
  const bank = await call("POST", "/bank-accounts", { name: "FNB Business Cheque", bank_name: "FNB", account_number_last4: "4412", opening_balance_cents: 38500000, opening_balance_date: iso(opening) });

  const customers = {};
  for (const [name, terms] of [["Coastal Events Co", 30], ["Meridian Hotels Group", 30], ["Fynbos Wine Estate", 14], ["Atlantic Law Chambers", 30], ["Ubuntu Tech Hub", 7]]) {
    customers[name] = (await call("POST", "/customers", { name, payment_terms_days: terms, email: `accounts@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example` })).id;
  }
  const suppliers = {};
  for (const [name, terms] of [["Cape Fresh Produce", 30], ["Atlantic Seafood Traders", 30], ["Winelands Beverages", 30], ["EventHire Equipment", 14]]) {
    suppliers[name] = (await call("POST", "/suppliers", { name, payment_terms_days: terms })).id;
  }
  const project = await call("POST", "/projects", { name: "Meridian year-end functions", customer_id: customers["Meridian Hotels Group"], budget_revenue_cents: 48000000, budget_cost_cents: 26000000 });

  // Twelve months of trading, oldest first.
  const overdueKeep = new Set();
  let ref = 1000;
  for (let m = 12; m >= 0; m--) {
    const season = 1 + 0.25 * Math.cos(((TODAY.getMonth() - m + 1) / 12) * 2 * Math.PI); // busier in summer
    const invoices = [
      ["Coastal Events Co", "4000", "Event catering", between(42000, 68000)],
      ["Meridian Hotels Group", "4000", "Banqueting service", between(55000, 90000)],
      ["Fynbos Wine Estate", "4000", "Tasting-room platters", between(18000, 32000)],
      ["Atlantic Law Chambers", "4100", "Boardroom lunches", between(12000, 22000)],
      ["Ubuntu Tech Hub", "4100", "Staff canteen service", between(26000, 38000)],
    ];
    for (const [i, [cust, code, desc, rand]] of invoices.entries()) {
      const issue = monthDay(m, 3 + i * 5);
      if (!past(issue)) continue;
      const price = Math.round(rand * season * 1.4) * 100;
      const meridian = cust === "Meridian Hotels Group" && m <= 2;
      const inv = await call("POST", "/invoices", {
        customer_id: customers[cust], issue_date: iso(issue), issue: true,
        lines: [{ description: desc, quantity: "1", unit_price_cents: price, account_id: acc(code), ...(meridian ? { project_id: project.id } : {}) }],
      });
      // Most customers pay within terms; Meridian's September invoice is still outstanding.
      const late = cust === "Meridian Hotels Group" && m === 3;
      const paid = addDays(issue, cust === "Ubuntu Tech Hub" ? 6 : between(18, 40));
      if (late) { overdueKeep.add(inv.id); continue; }
      if (past(paid)) {
        await call("POST", "/payments", { direction: "received", payment_date: iso(paid), bank_account_id: bank.id, customer_id: customers[cust],
          amount_cents: inv.total_cents, reference: inv.number, allocations: [{ invoice_id: inv.id, amount_cents: inv.total_cents }] });
      }
    }

    const bills = [
      ["Cape Fresh Produce", "5100", "Fresh produce", 0.16],
      ["Atlantic Seafood Traders", "5100", "Seafood", 0.12],
      ["Winelands Beverages", "5000", "Beverages", 0.07],
      ["EventHire Equipment", "5400", "Equipment hire", 0.04],
    ];
    const revenue = invoices.reduce((s, x) => s + x[3], 0) * season * 140;
    for (const [i, [sup, code, desc, share]] of bills.entries()) {
      const date = monthDay(m, 6 + i * 6);
      if (!past(date)) continue;
      const bill = await call("POST", "/bills", { supplier_id: suppliers[sup], supplier_reference: `${sup.split(" ")[0].toUpperCase()}-${ref++}`, bill_date: iso(date),
        due_date: iso(addDays(date, 30)), post: true, lines: [{ description: desc, quantity: "1", unit_price_cents: Math.round(revenue * share * (0.9 + rnd() * 0.2)), account_id: acc(code) }] });
      const pay = addDays(date, between(26, 34));
      if (past(pay)) {
        await call("POST", "/payments", { direction: "made", payment_date: iso(pay), bank_account_id: bank.id, supplier_id: suppliers[sup],
          amount_cents: bill.total_cents, reference: bill.supplier_reference, allocations: [{ bill_id: bill.id, amount_cents: bill.total_cents }] });
      }
    }

    const fixed = [
      [1, "6500", "Rent: Bree Street kitchen", 2850000],
      [25, "6600", "Salaries and wages", between(9100000, 9600000)],
      [8, "6200", "City of Cape Town: electricity and water", between(560000, 820000)],
      [2, "6300", "Insurance premium", 325000],
      [3, "6100", "Software subscriptions", 214900],
      [12, "6250", "Fuel: delivery vans", between(380000, 520000)],
      [28, "6050", "Bank charges", between(38000, 52000)],
      [15, "6700", "Fibre and mobile", 119900],
      [20, "6000", "Instagram and Google ads", between(150000, 300000)],
    ];
    for (const [day, code, description, cents] of fixed) {
      const d = monthDay(m, day);
      if (!past(d)) continue;
      await call("POST", "/transactions", { kind: "expense", txn_date: iso(d), bank_account_id: bank.id, account_id: acc(code), description, total_cents: cents });
    }
  }

  // Commitments the forecast should know about.
  const next = (day) => iso(TODAY.getDate() < day ? new Date(TODAY.getFullYear(), TODAY.getMonth(), day) : new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, day));
  for (const [name, code, cents, day] of [["Kitchen rent", "6500", 2850000, 1], ["Payroll", "6600", 9400000, 25], ["Insurance", "6300", 325000, 2], ["Software", "6100", 214900, 3]]) {
    await call("POST", "/recurring-commitments", { name, direction: "outflow", frequency: "monthly", amount_cents: cents, next_date: next(day), account_id: acc(code) });
  }

  // A supplier catalogue to compare on landed cost.
  const prawns = await call("POST", "/products", { name: "Tiger prawns 2kg", kind: "product", unit: "box", expense_account_id: acc("5100") });
  await call("POST", "/supplier-products", { supplier_id: suppliers["Atlantic Seafood Traders"], product_id: prawns.id, name: "Tiger prawns 2kg IQF", unit: "box",
    unit_price_cents: 48500, delivery_fee_cents: 35000, free_delivery_over_cents: 500000, lead_time_days: 2, payment_terms_days: 30 });
  await call("POST", "/supplier-products", { supplier_id: suppliers["Cape Fresh Produce"], product_id: prawns.id, name: "Prawns 2kg frozen", unit: "box",
    unit_price_cents: 52900, price_includes_vat: true, delivery_fee_cents: 0, min_order_qty: "6", lead_time_days: 1, payment_terms_days: 30 });

  // An order waiting for approval, above the R5 000 threshold.
  await call("POST", "/purchase-orders", { supplier_id: suppliers["EventHire Equipment"], order_date: iso(TODAY), expected_date: iso(addDays(TODAY, 10)), submit: true,
    lines: [{ description: "Marquee and furniture hire: Meridian gala", quantity: "1", unit_price_cents: 1840000, account_id: acc("5400") }] });

  // A planning scenario.
  await call("POST", "/forecast/scenarios", { name: "Meridian contract ends in February", horizon_days: 180, description: "Banqueting revenue stops after the summer season.",
    assumptions: [{ kind: "revenue_change", label: "Lose Meridian banqueting", change_bp: -2500, start_date: iso(new Date(TODAY.getFullYear(), TODAY.getMonth() + 3, 1)) }] });

  // Months up to the one before last are reviewed and closed, as a bookkeeper would.
  for (let m = 13; m >= 2; m--) {
    const d = new Date(TODAY.getFullYear(), TODAY.getMonth() - m, 1);
    await call("POST", "/accounting-periods/close", { month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` }, [200, 201, 422]);
  }

  // A bank statement for the last three weeks: most lines are already in the ledger, a few are not.
  const lines = [["Date", "Description", "Amount"]];
  const ledger = await call("GET", `/ledger?account_id=${bank.ledger_account_id}&from=${iso(addDays(TODAY, -21))}&to=${iso(TODAY)}`);
  for (const l of (ledger.lines ?? ledger.data ?? []).slice(0, 40)) {
    const amt = (l.debit_cents ?? 0) - (l.credit_cents ?? 0);
    // Banks narrate in capitals and truncate; the ledger wording is the closest honest source for the demo.
    const narration = (l.line_description || l.entry_description || l.reference).toUpperCase().replace(/[^A-Z0-9 &.-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    if (amt !== 0) lines.push([l.entry_date, narration, (amt / 100).toFixed(2)]);
  }
  lines.push([iso(addDays(TODAY, -4)), "CARD PURCHASE MAKRO MILNERTON", "-1849.50"]);
  lines.push([iso(addDays(TODAY, -3)), "EFT CREDIT FYNBOS WINE DEPOSIT", "5000.00"]);
  lines.push([iso(addDays(TODAY, -2)), "MONTHLY ACCOUNT FEE", "-195.00"]);
  const csv = lines.map((r) => r.join(",")).join("\n");
  const form = new FormData();
  form.set("bank_account_id", bank.id);
  form.set("file", new Blob([csv], { type: "text/csv" }), "fnb-statement.csv");
  const imp = await fetch(`${API}/api/v1/businesses/${biz}/bank-imports`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  console.log(`statement import ${imp.status}: ${(await imp.text()).slice(0, 160)}`);

  await seedBusiness({ customers, suppliers, project, prawns, acc });

  console.log(`\nDemo ready. Sign in as ${EMAIL} / ${PASSWORD}`);
}

// Business Management: people, pipeline, delivery, checklists, assets and stock. Operational
// records only; none of this posts to the ledger.
async function seedBusiness({ customers, suppliers, project, prawns }) {
  const me = await call("GET", "/api/v1/me");
  const day = (n) => iso(addDays(TODAY, n));

  const kitchen = await call("POST", "/teams", { name: "Kitchen", description: "Prep, cooking and plating" });
  const events = await call("POST", "/teams", { name: "Events", description: "Front of house, set-up and logistics" });
  const office = await call("POST", "/teams", { name: "Office", description: "Sales, admin and accounts" });
  const owner = await call("POST", "/employees", { full_name: "Thandi Mokoena", user_id: me.id, job_title: "Managing director", team_id: office.id, status: "active",
    employment_type: "full_time", start_date: "2019-03-01", annual_leave_days: 21, email: EMAIL, accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true });
  const staff = {};
  for (const [name, title, team, start, mgr] of [
    ["Sipho Ndlovu", "Head chef", kitchen, "2019-06-01", owner],
    ["Aisha Daniels", "Events manager", events, "2020-02-10", owner],
    ["Johan van Wyk", "Sous chef", kitchen, "2021-08-16", "Sipho Ndlovu"],
    ["Lerato Khumalo", "Sales coordinator", office, "2022-04-04", owner],
    ["Pieter Botha", "Logistics lead", events, "2023-01-09", "Aisha Daniels"],
  ]) {
    const manager = typeof mgr === "string" ? staff[mgr] : mgr;
    staff[name] = await call("POST", "/employees", { full_name: name, job_title: title, team_id: team.id, manager_id: manager.id, status: "active",
      employment_type: "full_time", start_date: start, annual_leave_days: 15, email: `${name.split(" ")[0].toLowerCase()}@harbourandvine.example` });
  }

  const onboarding = await call("POST", "/workflow-templates", { name: "New starter onboarding", category: "onboarding", description: "From signed contract to first shift.",
    steps: [
      { title: "Signed contract and ID copy on file", assign_to: "owner", offset_days: 0, requires_evidence: true },
      { title: "Banking details captured for payroll", assign_to: "owner", offset_days: 1 },
      { title: "Food safety and hygiene briefing", assign_to: "owner", offset_days: 2, requires_evidence: true },
      { title: "Uniform and knife roll issued", assign_to: "owner", offset_days: 3 },
      { title: "First-week check-in", assign_to: "owner", offset_days: 7 },
    ] });
  await call("POST", "/workflow-templates", { name: "Event close-down", category: "operations", description: "After every function.",
    steps: [
      { title: "Count and return hired equipment", assign_to: "starter", offset_days: 0 },
      { title: "Fridge and freezer temperatures logged", assign_to: "starter", offset_days: 0, requires_evidence: true },
      { title: "Client feedback requested", assign_to: "starter", offset_days: 1 },
    ] });
  await call("POST", "/employees", { full_name: "Naledi Mthembu", job_title: "Commis chef", team_id: kitchen.id, manager_id: staff["Sipho Ndlovu"].id, status: "onboarding",
    employment_type: "full_time", start_date: day(-2), annual_leave_days: 15, onboarding_template_id: onboarding.id, accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true });

  await call("POST", "/leave-requests", { employee_id: staff["Aisha Daniels"].id, leave_type: "annual", start_date: day(3), end_date: day(5), reason: "Family wedding in Durban" });
  await call("POST", "/leave-requests", { employee_id: staff["Johan van Wyk"].id, leave_type: "annual", start_date: day(16), end_date: day(20) });

  // Customer relationships: who looks after whom, and how they are grouped.
  const tag = async (name, owner, tags, source) => call("PATCH", `/customers/${customers[name]}/relationship`, { owner_user_id: owner, tags, source });
  await tag("Meridian Hotels Group", me.id, ["hotel", "key account"], "referral");
  await tag("Coastal Events Co", me.id, ["events agency"], "website");
  await tag("Fynbos Wine Estate", me.id, ["wine estate"], "event");
  await call("POST", "/customers/" + customers["Meridian Hotels Group"] + "/contacts", { name: "Ruth Abrahams", role: "Banqueting manager", email: "ruth@meridianhotels.example", phone: "021 555 0190", is_primary: true });
  await call("POST", "/customers/" + customers["Meridian Hotels Group"] + "/contacts", { name: "Graham Pillay", role: "Accounts payable", email: "ap@meridianhotels.example" });
  await call("POST", "/interactions", { kind: "meeting", subject: "Year-end functions menu tasting", body: "Ruth approved the canape menu; wants a vegan option for the gala.",
    customer_id: customers["Meridian Hotels Group"], occurred_at: addDays(TODAY, -6).toISOString(),
    follow_up: { title: "Send revised gala menu with vegan option", due_date: day(-1) } });

  // The sales pipeline.
  const stages = (await call("GET", "/pipeline-stages")).data.filter((x) => x.outcome === "open");
  const lead = async (stage, l) => call("POST", "/leads", { ...l, stage_id: stages[Math.min(stage, stages.length - 1)].id });
  const leads = [
    await lead(0, { contact_name: "Megan Fourie", company: "Fourie & Partners", email: "megan@fourie.example", source: "website", interest: "Office year-end lunch for 40", estimated_value_cents: 3600000, next_action: "Call to confirm numbers", next_action_date: day(1) }),
    await lead(1, { contact_name: "David Okafor", company: "Lagos Link Shipping", phone: "082 555 0101", source: "referral", interest: "Quarterly client cocktail evenings", estimated_value_cents: 14500000, next_action: "Send quote", next_action_date: day(-2) }),
    await lead(2, { contact_name: "Zanele Dube", company: "Kirstenbosch Weddings", email: "zanele@kbweddings.example", source: "event", interest: "Preferred caterer for 12 weddings", estimated_value_cents: 52000000, next_action: "Tasting for the bride's family", next_action_date: day(4) }),
    await lead(1, { contact_name: "Hennie Smit", company: "Smit Logistics", email: "hennie@smitlog.example", source: "phone", interest: "Staff canteen contract", estimated_value_cents: 28000000, next_action: "Site visit", next_action_date: day(6) }),
    await lead(0, { contact_name: "Priya Naidoo", email: "priya@example.org", source: "social", interest: "50th birthday dinner for 25", estimated_value_cents: 1800000 }),
  ];
  await call("POST", "/interactions", { kind: "call", subject: "Discovery call", body: "Four events a year, 80 to 120 guests. Halal required.", lead_id: leads[1].id, occurred_at: addDays(TODAY, -9).toISOString() });
  await call("POST", "/interactions", { kind: "visit", subject: "Venue walk-through", lead_id: leads[2].id, occurred_at: addDays(TODAY, -3).toISOString(),
    follow_up: { title: "Price the 12-wedding package", due_date: day(2), assignee_user_id: me.id } });

  // Delivery: the Meridian project gets milestones, a team and tasks.
  await call("PATCH", `/work/projects/${project.id}`, { status: "active", start_date: day(-40), end_date: day(35), owner_user_id: me.id,
    description: "Five year-end functions across two Meridian hotels, from menu sign-off to the New Year's gala." });
  const m1 = await call("POST", `/work/projects/${project.id}/milestones`, { name: "Menus signed off", due_date: day(-5) });
  const m2 = await call("POST", `/work/projects/${project.id}/milestones`, { name: "Staff Christmas lunch delivered", due_date: day(12) });
  const m3 = await call("POST", `/work/projects/${project.id}/milestones`, { name: "New Year's gala delivered", due_date: day(30) });
  await call("PATCH", `/milestones/${m1.id}`, { completed: true });
  const task = (t) => call("POST", "/tasks", { project_id: project.id, customer_id: customers["Meridian Hotels Group"], ...t });
  const t1 = await task({ title: "Confirm final guest numbers for the Christmas lunch", milestone_id: m2.id, due_date: day(-1), priority: "high", assignee_user_id: me.id });
  await task({ title: "Book marquee and furniture for the gala", milestone_id: m3.id, due_date: day(5), priority: "urgent", assignee_user_id: me.id,
    checklist: ["Get two quotes", "Raise purchase order", "Confirm delivery window with the hotel"] });
  await task({ title: "Roster front-of-house staff", milestone_id: m2.id, due_date: day(7), assignee_user_id: me.id });
  await task({ title: "Allergen matrix for all five menus", milestone_id: m1.id, due_date: day(-8), assignee_user_id: me.id });
  await call("POST", `/tasks/${t1.id}/complete`);
  await call("POST", "/tasks", { title: "Renew liquor licence", due_date: day(20), priority: "high", labels: ["compliance"], assignee_user_id: me.id });
  await call("POST", "/tasks", { title: "Service the walk-in fridge compressor", due_date: day(-3), labels: ["maintenance"] });

  // The asset register: what the business owns and who holds it.
  await call("POST", "/asset-register", { name: "Toyota Hiace refrigerated van", category: "vehicle", serial_number: "CA 482-117", status: "active", condition: "good",
    location: "Bree Street depot", custodian_id: staff["Pieter Botha"].id, purchase_date: "2022-05-12", purchase_value_cents: 54500000, maintenance_interval_days: 180, next_maintenance_date: day(-4) });
  await call("POST", "/asset-register", { name: "Rational combi oven", category: "equipment", serial_number: "RAT-E6-20931", status: "active", condition: "good",
    location: "Main kitchen", custodian_id: staff["Sipho Ndlovu"].id, purchase_date: "2021-09-01", purchase_value_cents: 21800000, warranty_expires: day(20), maintenance_interval_days: 365, next_maintenance_date: day(45) });
  await call("POST", "/asset-register", { name: "Chafing dish set (24)", category: "equipment", status: "active", condition: "fair", location: "Events store", custodian_id: staff["Aisha Daniels"].id });
  await call("POST", "/asset-register", { name: "MacBook Air", category: "it", serial_number: "C02FX1Y2", status: "active", condition: "good", custodian_id: owner.id, purchase_date: "2023-02-20", warranty_expires: day(80) });

  // Stock: count the prawns and a few dry goods.
  await call("PATCH", `/stock/${prawns.id}/settings`, { track_stock: true, reorder_point: "6", reorder_quantity: "20", preferred_supplier_id: suppliers["Atlantic Seafood Traders"], category: "Frozen" });
  await call("POST", "/stock-movements", { product_id: prawns.id, kind: "opening", quantity: "12", reason: "Opening count" });
  await call("POST", "/stock-movements", { product_id: prawns.id, kind: "issue", quantity: "8", project_id: project.id, reason: "Meridian canapes" });
  for (const [name, unit, open, point] of [["Basmati rice 10kg", "bag", "9", "4"], ["Olive oil 5L", "tin", "3", "4"], ["Linen napkins", "each", "240", "150"]]) {
    const p = await call("POST", "/products", { name, kind: "product", unit, expense_account_id: (await call("GET", "/accounts")).data.find((a) => a.code === "5100").id });
    await call("PATCH", `/stock/${p.id}/settings`, { track_stock: true, reorder_point: point, category: name.includes("napkin") ? "Linen" : "Dry goods" });
    await call("POST", "/stock-movements", { product_id: p.id, kind: "opening", quantity: open, reason: "Opening count" });
  }
  console.log("business management data seeded");
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
