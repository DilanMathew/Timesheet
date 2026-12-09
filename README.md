# WorkDesk

Projects, tasks and timesheets for your team: kanban boards, sub-tasks, dependencies,
milestones, recurring tasks, activities, a chatter on every task, timesheets with a timer,
automation rules, tasks from email and web forms, and customer ratings.

Stages 1 and 2 are done. Invoicing and the profitability dashboard come in stage 3.

## What it does

- **Projects** on a kanban board (with project stages) or a list. You can favourite projects, give each a status dot, post project updates, and share a read-only link with your customer.
- **Task boards** per project. Stages can be added, renamed, folded, reordered and deleted right on the board. Tasks move by drag and drop. Each column has a coloured bar showing how many of its tasks are in each status.
- **Tasks** have assignees, tags, a customer, a deadline, planned dates, allocated time, a milestone and a checklist inside the description. Each task also has sub-tasks, "blocked by" dependencies, and can repeat on a schedule.
- **Status:** In Progress, Changes Requested, Approved, Done or Cancelled. A task shows as Waiting while a task it depends on is still open.
- **Five task views:** kanban, list, calendar (drag a task to move its deadline), timeline, and analysis (pivot table and chart). Each view has filters and group-by.
- **Chatter on every task:** messages, internal notes, followers, and automatic tracking of changes to the main fields.
- **Activities** (To-Do, Call, Email, Meeting, Upload Document, or your own types). The top bar shows how many are open, and the My Activities page lists them.
- **Timesheets:** a weekly grid (type 1:30 or 1.5), a timer on every task (rounded, with a minimum), time per task with spent against allocated, a list with filters, grouping and CSV export, validation that locks entries (by administrators and project managers), and a monthly leaderboard against each person's hours target.
- **Automation rules:** when a task is created, enters a stage, changes status or gets a tag, the rule can set the status or stage, assign someone, add a tag, star the task, set a deadline, schedule an activity, log a note, or ask for a rating.
- **Tasks from outside:** each project can have a public web form, and an email alias that turns incoming emails into tasks. A reply with "[#123]" in the subject is added to task 123.
- **Customer ratings:** mark a stage on the board, and tasks that enter it send the customer a link to rate the work (satisfied, okay or dissatisfied, plus feedback). Each project gets a ratings page.
- **Configuration:** turn features on or off, and manage project stages, tags, activity types, customers and users.

## Run it locally

You need Node 20+ and PostgreSQL.

```bash
npm install
```

```bash
DATABASE_URL=postgres://localhost/workdesk npm start
```

Open http://localhost:3000. The first visit asks you to create the administrator. Add your
team under **Configuration › Users**. An empty Projects page offers a sample project to look around.

## Settings (environment variables)

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (required). Tables are created on start. |
| `SESSION_SECRET` | Long random string that signs session cookies. Set it in production. |
| `SETUP_TOKEN` | If set, creating the first administrator also needs this token. Use it on public hosting. |
| `NODE_ENV=production` | Sends cookies over HTTPS only. |
| `PGSSLMODE=require` | Use TLS to the database, if your host needs it. |
| `INBOUND_EMAIL_TOKEN` | Secret for the inbound email webhook `POST /inbound/email?token=…`. It accepts JSON or form posts in the Postmark, Mailgun or SendGrid style (from, to, subject, text). |
| `SMTP_URL`, `MAIL_FROM` | Optional outgoing email, for example `smtps://user:pass@smtp.example.com:465`. Without it, rating requests give you a link to send yourself. |
| `PUBLIC_URL` | Base address used in emailed links. On Railway it defaults to the service domain. |

## Tests

The end-to-end test drives the whole app over HTTP. It **wipes** the database you give it, so use an empty one:

```bash
TEST_DATABASE_URL=postgres://localhost/workdesk_test npm test
```

## Deploying on Railway

Add a PostgreSQL service and a service from this repository. On the app service, set
`DATABASE_URL` to `${{Postgres.DATABASE_URL}}`, plus `SESSION_SECRET`, `SETUP_TOKEN` and
`NODE_ENV=production`, then generate a domain. Railway runs `npm start`, and `/healthz` answers health checks.
