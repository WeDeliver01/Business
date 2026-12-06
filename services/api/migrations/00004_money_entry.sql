-- +goose Up
-- Manual money entry: investment accounts beside bank, savings, cash and credit cards, and two
-- journal sources for money moved between accounts and for a balance brought up to date.
-- Every amount still posts as a balanced journal entry; nothing here bypasses the ledger.
ALTER TABLE bank_accounts DROP CONSTRAINT bank_accounts_account_type_check;
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_account_type_check CHECK (account_type IN ('current','savings','credit_card','cash','investment'));

ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_type_check CHECK (source_type IN (
  'manual','opening_balance','invoice','invoice_void','bill','bill_void',
  'payment','transaction','bank','reversal','depreciation','transfer','balance_update'));

-- +goose Down
SELECT 'irreversible: restore from the backup taken before upgrading';
