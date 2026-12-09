-- Applied on every start; every statement is idempotent.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  color         INT NOT NULL DEFAULT 0,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  id                 INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  app_name           TEXT NOT NULL DEFAULT 'WorkDesk',
  feat_project_stages BOOLEAN NOT NULL DEFAULT TRUE,
  feat_milestones    BOOLEAN NOT NULL DEFAULT TRUE,
  feat_dependencies  BOOLEAN NOT NULL DEFAULT TRUE,
  feat_recurring     BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS partners (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT,
  phone      TEXT,
  address    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tags (
  id    SERIAL PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE,
  color INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS project_stages (
  id       SERIAL PRIMARY KEY,
  name     TEXT NOT NULL,
  sequence INT NOT NULL DEFAULT 0,
  fold     BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS projects (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  partner_id      INT REFERENCES partners(id) ON DELETE SET NULL,
  manager_id      INT REFERENCES users(id) ON DELETE SET NULL,
  stage_id        INT REFERENCES project_stages(id) ON DELETE SET NULL,
  date_start      DATE,
  date_end        DATE,
  allocated_hours NUMERIC(10, 2) NOT NULL DEFAULT 0,
  description     TEXT,
  task_label      TEXT NOT NULL DEFAULT 'Tasks',
  status          TEXT CHECK (status IN ('on_track', 'at_risk', 'off_track', 'on_hold', 'done')),
  color           INT NOT NULL DEFAULT 0,
  sequence        INT NOT NULL DEFAULT 0,
  share_token     TEXT UNIQUE,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_tags (
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tag_id     INT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, tag_id)
);

CREATE TABLE IF NOT EXISTS project_favorites (
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_updates (
  id          SERIAL PRIMARY KEY,
  project_id  INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id   INT REFERENCES users(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('on_track', 'at_risk', 'off_track', 'on_hold', 'done')),
  progress    INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  description TEXT,
  date        DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS task_stages (
  id         SERIAL PRIMARY KEY,
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sequence   INT NOT NULL DEFAULT 0,
  fold       BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS milestones (
  id         SERIAL PRIMARY KEY,
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  deadline   DATE,
  reached    BOOLEAN NOT NULL DEFAULT FALSE,
  reached_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS task_recurrences (
  id     SERIAL PRIMARY KEY,
  every  INT NOT NULL DEFAULT 1 CHECK (every BETWEEN 1 AND 365),
  unit   TEXT NOT NULL DEFAULT 'week' CHECK (unit IN ('day', 'week', 'month', 'year')),
  until  DATE
);

CREATE TABLE IF NOT EXISTS tasks (
  id              SERIAL PRIMARY KEY,
  project_id      INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_id        INT REFERENCES task_stages(id) ON DELETE SET NULL,
  parent_id       INT REFERENCES tasks(id) ON DELETE CASCADE,
  milestone_id    INT REFERENCES milestones(id) ON DELETE SET NULL,
  partner_id      INT REFERENCES partners(id) ON DELETE SET NULL,
  recurrence_id   INT REFERENCES task_recurrences(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  priority        BOOLEAN NOT NULL DEFAULT FALSE,
  state           TEXT NOT NULL DEFAULT 'in_progress'
                  CHECK (state IN ('in_progress', 'changes_requested', 'approved', 'done', 'cancelled')),
  sequence        INT NOT NULL DEFAULT 0,
  deadline        DATE,
  date_start      DATE,
  date_end        DATE,
  allocated_hours NUMERIC(10, 2) NOT NULL DEFAULT 0,
  next_spawned    BOOLEAN NOT NULL DEFAULT FALSE,
  created_by      INT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project_id, stage_id);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_id);

CREATE TABLE IF NOT EXISTS task_assignees (
  task_id INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE IF NOT EXISTS task_tags (
  task_id INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id  INT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
);

CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id       INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);

CREATE TABLE IF NOT EXISTS task_followers (
  task_id INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE IF NOT EXISTS activity_types (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  icon         TEXT NOT NULL DEFAULT 'todo',
  default_days INT NOT NULL DEFAULT 0
);
INSERT INTO activity_types (name, icon, default_days) VALUES
  ('To-Do', 'todo', 5), ('Call', 'call', 2), ('Email', 'email', 2),
  ('Meeting', 'meeting', 3), ('Upload Document', 'upload', 5)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS activities (
  id         SERIAL PRIMARY KEY,
  task_id    INT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  type_id    INT NOT NULL REFERENCES activity_types(id),
  summary    TEXT,
  note       TEXT,
  due_date   DATE NOT NULL,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS activities_open ON activities (user_id, due_date) WHERE done_at IS NULL;

-- Chatter: messages, internal notes and automatic change tracking.
CREATE TABLE IF NOT EXISTS messages (
  id         SERIAL PRIMARY KEY,
  task_id    INT REFERENCES tasks(id) ON DELETE CASCADE,
  project_id INT REFERENCES projects(id) ON DELETE CASCADE,
  author_id  INT REFERENCES users(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('message', 'note', 'tracking', 'activity')),
  body       TEXT,
  tracking   JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_task ON messages (task_id, created_at);
CREATE INDEX IF NOT EXISTS messages_project ON messages (project_id, created_at);

-- Default project stages on a fresh install.
INSERT INTO project_stages (name, sequence, fold)
SELECT * FROM (VALUES ('To Do', 1, FALSE), ('In Progress', 2, FALSE), ('Done', 3, FALSE), ('Cancelled', 4, TRUE)) v(name, sequence, fold)
WHERE NOT EXISTS (SELECT 1 FROM project_stages);
