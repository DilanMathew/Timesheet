# Timesheet

Company timesheets in the browser: people log their hours, managers approve them,
and approved billable hours turn into proforma invoices for your customers.

## Features

- **Daily view** – log time against a project with notes; edit or delete entries.
- **Weekly grid** – enter a whole week at once (`7.5` or `7:30`), live totals,
  copy last week's projects, then **Save & submit** for approval.
- **Approvals** – each person has a manager who approves their week or sends it back
  with a note. Submitted and approved weeks are locked. Managers also see who on their
  team has not submitted last week.
- **Clients & projects** – billable or internal, with an optional code and hourly rate.
- **Reports** – hours by person, project, client or day for any date range, with a CSV
  export of every entry (for payroll or billing).
- **Proformas** – pick a client and period; the app gathers the *approved, billable*
  hours not already billed, prices them with each project's rate, adds tax, and creates
  a numbered proforma invoice (e.g. `PF-2026-0001`). Print it or save it as PDF from the
  browser and send it to your customer, then mark it as sent. Cancelling a proforma
  releases its hours so they can be billed again; hours are never billed twice.

### Roles

| Role     | Can |
|----------|-----|
| Employee | Log and submit their own time, see their own reports |
| Manager  | Everything above, plus approve their direct reports and see their reports |
| Admin    | Everything: approve anyone, manage people, clients, projects, billing and company settings |

## Run it locally

Requires Node.js 20+ and PostgreSQL.

```bash
npm install
DATABASE_URL=postgres://localhost/timesheet npm run dev
```

Open http://localhost:3000. The first visit asks you to create the admin account.
Then add clients and projects (**Admin → Clients & projects**), your company details
(**Admin → Company & billing**), and your team (**Admin → People**).

The database tables are created automatically on start.

## Configuration

| Variable          | Required | Description |
|-------------------|----------|-------------|
| `DATABASE_URL`    | yes      | PostgreSQL connection string |
| `SESSION_SECRET`  | in production | Long random string used to sign login cookies |
| `NODE_ENV`        | in production | Set to `production` (secure cookies, HTTPS-only) |
| `TZ`              | recommended | Your company's time zone, e.g. `Europe/London`, so "today" is right |
| `SETUP_TOKEN`     | optional | If set, the first-run setup page asks for this token |
| `PGSSLMODE`       | optional | Set to `require` if your database needs SSL |
| `PORT`            | optional | Defaults to 3000 |

## Deploy on Railway

1. Create a project with a **PostgreSQL** database and a service from this repository.
2. On the service, set `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `NODE_ENV=production`,
   a random `SESSION_SECRET`, `TZ`, and (recommended) `SETUP_TOKEN`.
3. Generate a domain, open it and create the admin account straight away.

`railway.json` sets the start command and the `/healthz` health check.

## Demo mode

Set `DEMO_MODE=1` on an **empty** database to try the app before setting it up for real.
On start it adds a fictional company, three clients, five staff, six weeks of hours in every
approval state and two proformas, and the sign-in page gets one-click
**Explore as Admin / Manager / Employee** buttons. Demo accounts have no usable password.

To go live afterwards: remove `DEMO_MODE` and start from an empty database; the first visit
then shows the setup page for your own admin account.

Locally, `npm run seed:demo` adds the same data (set `DEMO_PASSWORD` to sign in with a password).

## Tests

The end-to-end test runs the whole flow (setup, logging hours, submit, approve,
reports, proforma, cancel) against a real database. **It wipes the database you give it.**

```bash
createdb timesheet_test
TEST_DATABASE_URL=postgres://localhost/timesheet_test npm test
```
