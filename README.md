# WorkDesk

Projects and tasks for your team: kanban boards, sub-tasks, dependencies, milestones,
recurring tasks, activities and a chatter on every task.

This is stage 1. Timesheets, invoicing and the profitability dashboard come in later stages.

## What it does

- **Projects** on a kanban board (with project stages) or a list. You can favourite projects, give each a status dot, post project updates, and share a read-only link with your customer.
- **Task boards** per project. Stages can be added, renamed, folded, reordered and deleted right on the board. Tasks move by drag and drop. Each column has a coloured bar showing how many of its tasks are in each status.
- **Tasks** have assignees, tags, a customer, a deadline, planned dates, allocated time, a milestone and a checklist inside the description. Each task also has sub-tasks, "blocked by" dependencies, and can repeat on a schedule.
- **Status:** In Progress, Changes Requested, Approved, Done or Cancelled. A task shows as Waiting while a task it depends on is still open.
- **Five task views:** kanban, list, calendar (drag a task to move its deadline), timeline, and analysis (pivot table and chart). Each view has filters and group-by.
- **Chatter on every task:** messages, internal notes, followers, and automatic tracking of changes to the main fields.
- **Activities** (To-Do, Call, Email, Meeting, Upload Document, or your own types). The top bar shows how many are open, and the My Activities page lists them.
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

## Tests

The end-to-end test drives the whole app over HTTP. It **wipes** the database you give it, so use an empty one:

```bash
TEST_DATABASE_URL=postgres://localhost/workdesk_test npm test
```

## Deploying on Railway

Add a PostgreSQL service and a service from this repository. On the app service, set
`DATABASE_URL` to `${{Postgres.DATABASE_URL}}`, plus `SESSION_SECRET`, `SETUP_TOKEN` and
`NODE_ENV=production`, then generate a domain. Railway runs `npm start`, and `/healthz` answers health checks.
