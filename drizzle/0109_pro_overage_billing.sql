-- Pro overage billing: an owner-set monthly overage budget with an optional
-- stop, a per-org override for the trial's automated reply allowance, card
-- presence and paid start on the subscription, a ledger of monthly overage
-- charges, and a record of usage alerts already sent.
--
-- The statements can be applied twice.

ALTER TABLE orgs ADD COLUMN IF NOT EXISTS overage_budget_cents integer;
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS overage_stop_at_budget boolean NOT NULL DEFAULT false;
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS trial_reply_allowance integer;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orgs_overage_budget_cents_check') THEN
    ALTER TABLE orgs ADD CONSTRAINT orgs_overage_budget_cents_check
      CHECK (overage_budget_cents IS NULL OR overage_budget_cents >= 0);
  END IF;
  -- The stop needs an amount to stop at.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orgs_overage_stop_requires_budget') THEN
    ALTER TABLE orgs ADD CONSTRAINT orgs_overage_stop_requires_budget
      CHECK (NOT overage_stop_at_budget OR overage_budget_cents IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orgs_trial_reply_allowance_check') THEN
    ALTER TABLE orgs ADD CONSTRAINT orgs_trial_reply_allowance_check
      CHECK (trial_reply_allowance IS NULL OR trial_reply_allowance > 0);
  END IF;
END $$;

-- When the org started paying, so the month a trial converts counts usage from
-- that moment rather than from the 1st.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS paid_started_at timestamptz;

-- Whether the Stripe subscription has a card to charge. Existing subscriptions
-- with a Stripe id came through card checkout, so they start out true; the
-- webhook keeps the value current from then on. Only backfilled the first time
-- the column is added, so a second application never overwrites what the
-- webhook has since recorded.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'subscriptions' AND column_name = 'has_payment_method'
  ) THEN
    ALTER TABLE subscriptions ADD COLUMN has_payment_method boolean NOT NULL DEFAULT false;
    UPDATE subscriptions SET has_payment_method = true WHERE stripe_subscription_id IS NOT NULL;
  END IF;
END $$;

-- One row per org per closed UTC calendar month with overage. The snapshot
-- columns are written once; only the Stripe ids, status and error change after.
CREATE TABLE IF NOT EXISTS overage_charges (
  id serial PRIMARY KEY,
  org_id integer NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  period text NOT NULL,
  plan_id text NOT NULL,
  deflections integer,
  included integer,
  overage_units integer,
  blocks integer,
  rate_cents integer,
  amount_cents integer,
  status text NOT NULL DEFAULT 'pending',
  stripe_invoice_id text,
  stripe_invoice_item_id text,
  hosted_invoice_url text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT overage_charges_org_period_unique UNIQUE (org_id, period),
  CONSTRAINT overage_charges_period_check CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT overage_charges_status_check CHECK (status IN ('pending', 'invoiced', 'paid', 'payment_failed', 'void'))
);
CREATE INDEX IF NOT EXISTS overage_charges_stripe_invoice_idx ON overage_charges (stripe_invoice_id);

-- Usage alerts already sent. Keyed by what they fired against (basis), so a
-- changed budget or a raised allowance alerts again against the new number,
-- and a burst of replies can never send the same alert twice.
CREATE TABLE IF NOT EXISTS billing_alerts (
  id serial PRIMARY KEY,
  org_id integer NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  scope text NOT NULL,
  kind text NOT NULL,
  basis integer NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_alerts_unique UNIQUE (org_id, scope, kind, basis),
  CONSTRAINT billing_alerts_kind_check CHECK (kind IN ('budget_75', 'budget_90', 'budget_100', 'cap_90'))
);
