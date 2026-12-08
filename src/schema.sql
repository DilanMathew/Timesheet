-- Applied on every start; every statement is idempotent.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('employee', 'manager', 'admin')),
  manager_id    INT REFERENCES users(id) ON DELETE SET NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  contact_name TEXT,
  email        TEXT,
  address      TEXT,
  tax_id       TEXT,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id          SERIAL PRIMARY KEY,
  client_id   INT REFERENCES clients(id) ON DELETE RESTRICT,
  name        TEXT NOT NULL,
  code        TEXT,
  billable    BOOLEAN NOT NULL DEFAULT TRUE,
  hourly_rate NUMERIC(10, 2),
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS timesheets (
  id           SERIAL PRIMARY KEY,
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start   DATE NOT NULL,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  submitted_at TIMESTAMPTZ,
  reviewed_by  INT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at  TIMESTAMPTZ,
  review_note  TEXT,
  UNIQUE (user_id, week_start)
);

-- Single-row company settings used on proformas.
CREATE TABLE IF NOT EXISTS settings (
  id               INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  company_name     TEXT NOT NULL DEFAULT 'My Company',
  company_address  TEXT,
  company_email    TEXT,
  company_phone    TEXT,
  company_tax_id   TEXT,
  bank_details     TEXT,
  currency         TEXT NOT NULL DEFAULT 'USD',
  tax_label        TEXT NOT NULL DEFAULT 'Tax',
  tax_rate         NUMERIC(5, 2) NOT NULL DEFAULT 0,
  payment_days     INT NOT NULL DEFAULT 30,
  proforma_prefix  TEXT NOT NULL DEFAULT 'PF',
  proforma_footer  TEXT,
  next_number      INT NOT NULL DEFAULT 1
);
INSERT INTO settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS proformas (
  id             SERIAL PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,
  client_id      INT NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  period_from    DATE NOT NULL,
  period_to      DATE NOT NULL,
  issue_date     DATE NOT NULL,
  due_date       DATE NOT NULL,
  currency       TEXT NOT NULL,
  tax_label      TEXT NOT NULL,
  tax_rate       NUMERIC(5, 2) NOT NULL,
  subtotal       NUMERIC(12, 2) NOT NULL,
  tax            NUMERIC(12, 2) NOT NULL,
  total          NUMERIC(12, 2) NOT NULL,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'cancelled')),
  notes          TEXT,
  -- Snapshots so the document never changes after it is issued.
  client_snapshot  JSONB NOT NULL,
  company_snapshot JSONB NOT NULL,
  created_by     INT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at        TIMESTAMPTZ,
  cancelled_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS proforma_lines (
  id          SERIAL PRIMARY KEY,
  proforma_id INT NOT NULL REFERENCES proformas(id) ON DELETE CASCADE,
  position    INT NOT NULL,
  description TEXT NOT NULL,
  hours       NUMERIC(10, 2) NOT NULL,
  rate        NUMERIC(10, 2) NOT NULL,
  amount      NUMERIC(12, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS time_entries (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  INT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  work_date   DATE NOT NULL,
  hours       NUMERIC(5, 2) NOT NULL CHECK (hours > 0 AND hours <= 24),
  notes       TEXT,
  proforma_id INT REFERENCES proformas(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS time_entries_user_date ON time_entries (user_id, work_date);
CREATE INDEX IF NOT EXISTS time_entries_project_date ON time_entries (project_id, work_date);
CREATE INDEX IF NOT EXISTS time_entries_proforma ON time_entries (proforma_id);
