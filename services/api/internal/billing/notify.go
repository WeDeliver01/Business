package billing

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
)

var sast = func() *time.Location {
	if l, err := time.LoadLocation("Africa/Johannesburg"); err == nil {
		return l
	}
	return time.FixedZone("SAST", 2*3600)
}()

func day(t time.Time) string { return t.In(sast).Format("2 January 2006") }

func (s *Service) send(ctx context.Context, m mailer.Message) {
	if err := s.mail.Send(ctx, m); err != nil {
		slog.WarnContext(ctx, "billing email", "subject", m.Subject, "err", err)
	}
}

func (s *Service) billingLink() string { return s.cfg.PublicURL + "/billing" }

// email starts an email with the parts every billing email shares.
func (s *Service) email(to string) mailer.Email {
	return mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + to + " about your Mind your Business membership."}
}

func kindLabel(kind string) string {
	if kind == "lifetime" {
		return "Lifetime access"
	}
	return "One month"
}

// eftPanel is how to pay an invoice by EFT, or nil when bank details are not set up.
func eftPanel(inv *Invoice) *mailer.Panel {
	sel := inv.Seller
	if sel.BankName == "" || sel.AccountNumber == "" {
		return nil
	}
	rows := []mailer.Row{
		{Label: "Bank", Value: sel.BankName},
		{Label: "Account holder", Value: sel.AccountHolder},
		{Label: "Account number", Value: sel.AccountNumber, Mono: true},
		{Label: "Branch code", Value: sel.BranchCode, Mono: true},
	}
	if sel.AccountType != "" {
		rows = append(rows, mailer.Row{Label: "Account type", Value: sel.AccountType})
	}
	note := "Use the reference exactly as shown so we can match your payment."
	if sel.Email != "" {
		note += " Send proof of payment to " + sel.Email + " to have it confirmed sooner."
	}
	return &mailer.Panel{Title: "Pay by EFT", Rows: rows, Highlight: &mailer.Row{Label: "Payment reference", Value: inv.Reference}, Note: note}
}

const noBank = "Bank details for EFT are not set up yet; we will send them to you."

func (s *Service) sendIssued(ctx context.Context, inv *Invoice, replaced string) {
	e := s.email(inv.BillToEmail)
	e.Preheader = money.Format(inv.TotalCents) + " by EFT, with " + inv.Reference + " as the payment reference."
	e.Eyebrow = "Invoice " + inv.Number
	e.Title = "Your invoice is ready"
	e.Lead = []string{"Hello " + inv.BillToName + ", here is your invoice for Mind your Business membership. Your membership is extended as soon as the payment is confirmed."}
	if replaced != "" {
		e.Lead = append(e.Lead, "It replaces invoice "+replaced+", which has been cancelled.")
	}
	e.Figure = &mailer.Figure{Label: "Amount due", Value: money.Format(inv.TotalCents), Caption: "Due by " + day(inv.DueAt)}
	rows := []mailer.Row{
		{Label: "Invoice", Value: inv.Number, Mono: true},
		{Label: "For", Value: kindLabel(inv.Kind)},
		{Label: "Issued", Value: day(inv.IssuedAt)},
	}
	if inv.VATCents > 0 {
		rows = append(rows, mailer.Row{Label: "VAT included", Value: money.Format(inv.VATCents)})
	}
	e.Panels = []mailer.Panel{{Title: "Invoice", Rows: rows}}
	if p := eftPanel(inv); p != nil {
		e.Panels = append(e.Panels, *p)
	} else {
		e.Body = []string{noBank}
	}
	e.Button = &mailer.Button{Label: "View invoice", URL: s.billingLink()}
	s.send(ctx, e.Message(inv.BillToEmail, "Invoice "+inv.Number+": Mind your Business membership"))

	if to := s.cfg.Billing.Email; to != "" {
		n := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + to + ", the billing address for Mind your Business."}
		n.Preheader = inv.BillToName + " was invoiced " + money.Format(inv.TotalCents) + ". Record the EFT when it arrives."
		n.Eyebrow = "Payments desk"
		n.Title = "New invoice to collect"
		n.Lead = []string{inv.BillToName + " asked to pay for membership. Record the EFT on the payments desk when it shows on the bank statement."}
		n.Figure = &mailer.Figure{Label: "Invoiced", Value: money.Format(inv.TotalCents), Caption: kindLabel(inv.Kind)}
		n.Panels = []mailer.Panel{{Rows: []mailer.Row{
			{Label: "Member", Value: inv.BillToName},
			{Label: "Email", Value: inv.BillToEmail},
			{Label: "Issued", Value: day(inv.IssuedAt)},
		}, Highlight: &mailer.Row{Label: "Payment reference", Value: inv.Reference}}}
		if replaced != "" {
			n.Body = []string{"It replaces invoice " + replaced + ", which was cancelled."}
		}
		n.Button = &mailer.Button{Label: "Open payments desk", URL: s.cfg.PublicURL + "/admin/billing"}
		s.send(ctx, n.Message(to, "Membership invoice "+inv.Number+" issued"))
	}
}

func (s *Service) sendReceipt(ctx context.Context, inv *Invoice) {
	e := s.email(inv.BillToEmail)
	e.Eyebrow = "Receipt for invoice " + inv.Number
	e.Title = "Payment received"
	e.Lead = []string{"Thank you, " + inv.BillToName + ". We received your payment for invoice " + inv.Number + "."}
	rows := []mailer.Row{{Label: "Invoice", Value: inv.Number, Mono: true}, {Label: "For", Value: kindLabel(inv.Kind)}}
	if inv.Kind == "lifetime" {
		e.Preheader = "You now have lifetime access. There is nothing more to pay."
		e.Lead = append(e.Lead, "You now have lifetime access to Mind your Business. There is nothing more to pay.")
		rows = append(rows, mailer.Row{Label: "Access", Value: "For life"})
	} else if inv.PeriodEnd != nil {
		e.Preheader = "Your membership is paid up to " + day(*inv.PeriodEnd) + "."
		e.Lead = append(e.Lead, "Your membership is paid up to "+day(*inv.PeriodEnd)+".")
		if inv.PeriodStart != nil {
			rows = append(rows, mailer.Row{Label: "Period", Value: day(*inv.PeriodStart) + " to " + day(*inv.PeriodEnd)})
		}
	}
	if inv.VATCents > 0 {
		rows = append(rows, mailer.Row{Label: "VAT included", Value: money.Format(inv.VATCents)})
	}
	e.Figure = &mailer.Figure{Label: "Paid", Value: money.Format(inv.TotalCents)}
	if inv.PaidAt != nil {
		e.Figure.Caption = "Confirmed on " + day(*inv.PaidAt)
	}
	e.Panels = []mailer.Panel{{Title: "Receipt", Rows: rows}}
	e.Button = &mailer.Button{Label: "View invoices and payments", URL: s.billingLink()}
	s.send(ctx, e.Message(inv.BillToEmail, "Payment received: invoice "+inv.Number))
}

// ---- reminders -------------------------------------------------------------------------------

// Run sends renewal reminders and lapse notices every hour until ctx ends.
func (s *Service) Run(ctx context.Context) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	s.Remind(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.Remind(ctx)
		}
	}
}

type due struct {
	UserID   uuid.UUID `db:"user_id"`
	Email    string    `db:"email"`
	Name     string    `db:"full_name"`
	Ends     time.Time `db:"ends"`
	Trialing bool      `db:"trialing"`
	Owner    bool      `db:"owner"`
	Open     *string   `db:"open_number"`
}

// Remind emails members whose access ends within ReminderBefore, and those whose access ended
// in the last week, once per period. Only people who own a business are written to: someone who
// only works in other people's businesses does not need a membership. Each person is claimed by
// an update that also marks them, so two API instances never send the same email.
func (s *Service) Remind(ctx context.Context) {
	type cand struct {
		UserID uuid.UUID `db:"user_id"`
		Ends   time.Time `db:"ends"`
		Kind   string    `db:"kind"`
	}
	var cands []cand
	err := s.db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		var err error
		cands, err = database.Collect[cand](tx.Query(ctx, `
			SELECT user_id, ends, CASE WHEN ends > now() THEN 'reminder' ELSE 'lapsed' END AS kind FROM (
				SELECT user_id, reminder_sent_for, lapsed_sent_for, greatest(trial_ends_at, coalesce(paid_through, '-infinity')) AS ends
				FROM memberships WHERE lifetime_since IS NULL) m
			WHERE (ends > now() AND ends <= now() + make_interval(secs => $1) AND reminder_sent_for IS DISTINCT FROM ends)
			   OR (ends <= now() AND ends > now() - interval '7 days' AND lapsed_sent_for IS DISTINCT FROM ends)
			LIMIT 500`, ReminderBefore.Seconds()))
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("membership reminders", "err", err)
		}
		return
	}
	for _, c := range cands {
		col := "reminder_sent_for"
		if c.Kind == "lapsed" {
			col = "lapsed_sent_for"
		}
		var d *due
		err := s.db.Tx(ctx, database.Scope{UserID: c.UserID}, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `UPDATE memberships SET `+col+` = $2 WHERE user_id = $1 AND `+col+` IS DISTINCT FROM $2`, c.UserID, c.Ends)
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
			row, err := database.One[due](tx.Query(ctx, `
				SELECT u.id AS user_id, u.email, u.full_name,
				       m.paid_through IS NULL OR m.paid_through <= m.trial_ends_at AS trialing,
				       EXISTS (SELECT 1 FROM business_members bm WHERE bm.user_id = u.id AND bm.role = 'owner' AND bm.status = 'active') AS owner,
				       (SELECT number FROM membership_invoices WHERE user_id = u.id AND status = 'awaiting_payment') AS open_number
				FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.id = $1`, c.UserID))
			if err != nil {
				return err
			}
			row.Ends = c.Ends
			d = &row
			return nil
		})
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("membership reminder", "user", c.UserID, "err", err)
			}
			continue
		}
		if d != nil && d.Owner {
			s.send(ctx, s.reminder(c.Kind, *d))
		}
	}
}

func (s *Service) reminder(kind string, d due) mailer.Message {
	what := "Your membership"
	if d.Trialing {
		what = "Your free trial"
	}
	e := s.email(d.Email)
	var subject string
	if kind == "reminder" {
		subject = what + " ends on " + day(d.Ends)
		e.Eyebrow = "Membership"
		e.Title = subject
		e.Preheader = "Pay before then to keep recording without a break."
		e.Lead = []string{
			"Hello " + d.Name + ", pay for membership before then to keep recording without a break.",
			"After that your businesses become read-only: everything stays there to view and export, but nothing new can be recorded until you pay.",
		}
	} else {
		subject = what + " has ended"
		e.Eyebrow = "Membership"
		e.Title = subject
		e.Preheader = "Your businesses are read-only until you pay. Nothing has been deleted."
		e.Lead = []string{
			"Hello " + d.Name + ", " + strings.ToLower(what[:1]) + what[1:] + " of Mind your Business ended on " + day(d.Ends) + ".",
			"Your businesses are now read-only: everything is still there and can be viewed and exported, but nothing new can be recorded. Pay for membership to carry on where you left off.",
		}
	}
	if d.Open != nil {
		e.Panels = []mailer.Panel{{
			Title:     "Waiting for your EFT",
			Rows:      []mailer.Row{{Label: "Invoice", Value: *d.Open, Mono: true}},
			Highlight: &mailer.Row{Label: "Payment reference", Value: *d.Open},
			Note:      "Pay by EFT with this reference. The bank details are on the invoice.",
		}}
		e.Button = &mailer.Button{Label: "View invoice", URL: s.billingLink()}
	} else {
		e.Panels = []mailer.Panel{{
			Title: "Membership",
			Rows: []mailer.Row{
				{Label: "Monthly", Value: money.Format(MonthlyPriceCents) + " a month"},
				{Label: "Lifetime", Value: money.Format(LifetimePriceCents) + " once"},
			},
			Note: "Press Pay for membership to get an invoice to pay by EFT.",
		}}
		e.Button = &mailer.Button{Label: "Pay for membership", URL: s.billingLink()}
	}
	return e.Message(d.Email, subject)
}
