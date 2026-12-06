package billing

import (
	"context"
	"fmt"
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

// howToPay is the EFT instruction block, or a plain note when bank details are not set up.
func howToPay(inv *Invoice) string {
	sel := inv.Seller
	var b strings.Builder
	if sel.BankName == "" || sel.AccountNumber == "" {
		b.WriteString("Bank details for EFT are not set up yet; we will send them to you.\n")
		return b.String()
	}
	fmt.Fprintf(&b, "Pay by EFT to:\n  Bank: %s\n  Account holder: %s\n  Account number: %s\n  Branch code: %s\n", sel.BankName, sel.AccountHolder, sel.AccountNumber, sel.BranchCode)
	if sel.AccountType != "" {
		fmt.Fprintf(&b, "  Account type: %s\n", sel.AccountType)
	}
	fmt.Fprintf(&b, "  Reference: %s\n", inv.Reference)
	b.WriteString("\nUse the reference exactly as shown so we can match your payment.\n")
	if sel.Email != "" {
		fmt.Fprintf(&b, "Send proof of payment to %s to have it confirmed sooner.\n", sel.Email)
	}
	return b.String()
}

func (s *Service) sendIssued(ctx context.Context, inv *Invoice, replaced string) {
	var b strings.Builder
	fmt.Fprintf(&b, "Hello %s,\n\nInvoice %s for %s: %s.\n\n", inv.BillToName, inv.Number, money.Format(inv.TotalCents), inv.Description)
	if replaced != "" {
		fmt.Fprintf(&b, "It replaces invoice %s, which has been cancelled.\n\n", replaced)
	}
	b.WriteString(howToPay(inv))
	fmt.Fprintf(&b, "\nYour membership is extended as soon as the payment is confirmed. Invoices and payments: %s\n", s.billingLink())
	s.send(ctx, mailer.Message{To: inv.BillToEmail, Subject: "Invoice " + inv.Number + ": Mind your Business membership", Text: b.String()})
	if e := s.cfg.Billing.Email; e != "" {
		s.send(ctx, mailer.Message{To: e, Subject: "Membership invoice " + inv.Number + " issued",
			Text: fmt.Sprintf("%s (%s) was issued invoice %s for %s: %s.\nRecord the EFT when it arrives: %s/admin/billing\n",
				inv.BillToName, inv.BillToEmail, inv.Number, money.Format(inv.TotalCents), inv.Description, s.cfg.PublicURL)})
	}
}

func (s *Service) sendReceipt(ctx context.Context, inv *Invoice) {
	var b strings.Builder
	fmt.Fprintf(&b, "Hello %s,\n\nThank you. We received %s for invoice %s.\n\n", inv.BillToName, money.Format(inv.TotalCents), inv.Number)
	if inv.Kind == "lifetime" {
		b.WriteString("You now have lifetime access to Mind your Business. There is nothing more to pay.\n")
	} else if inv.PeriodEnd != nil {
		fmt.Fprintf(&b, "Your membership is paid up to %s.\n", day(*inv.PeriodEnd))
	}
	fmt.Fprintf(&b, "\nInvoices and payments: %s\n", s.billingLink())
	s.send(ctx, mailer.Message{To: inv.BillToEmail, Subject: "Payment received: invoice " + inv.Number, Text: b.String()})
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
	var b strings.Builder
	fmt.Fprintf(&b, "Hello %s,\n\n", d.Name)
	subject := ""
	if kind == "reminder" {
		subject = what + " ends on " + day(d.Ends)
		fmt.Fprintf(&b, "%s of Mind your Business ends on %s.\n\n", what, day(d.Ends))
	} else {
		subject = what + " has ended"
		fmt.Fprintf(&b, "%s of Mind your Business ended on %s. Your businesses are now read-only: everything is still there and can be viewed and exported, but nothing new can be recorded.\n\n", what, day(d.Ends))
	}
	if d.Open != nil {
		fmt.Fprintf(&b, "Invoice %s is waiting for your EFT. Use %s as the payment reference.\n", *d.Open, *d.Open)
	} else {
		fmt.Fprintf(&b, "Membership is %s a month, or %s once for lifetime access. Press Pay for membership to get an invoice to pay by EFT.\n",
			money.Format(MonthlyPriceCents), money.Format(LifetimePriceCents))
	}
	fmt.Fprintf(&b, "\n%s\n", s.billingLink())
	return mailer.Message{To: d.Email, Subject: subject, Text: b.String()}
}
