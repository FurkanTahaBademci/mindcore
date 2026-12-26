-- Projenin ortak görev listesi (docs/TASKS.md): birden fazla kişi ve yapay zekâ aracı
-- aynı projede işi bölüşür. Üstlenme (claim) tek bir koşullu UPDATE ile atomiktir.
CREATE TABLE project_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description       text CHECK (char_length(description) <= 10000),
  status            text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done')),
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  assignee_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Görevi üstlenen aracın kendi bildirdiği ad (ör. claude-code); doğrulanmış kimlik değildir.
  claimed_by_tool   text CHECK (char_length(claimed_by_tool) <= 80),
  status_note       text CHECK (char_length(status_note) <= 2000),
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX project_tasks_project_idx ON project_tasks (project_id, status, created_at);
-- ON DELETE SET NULL / CASCADE denetimleri ve "bana ait" süzgeci için.
CREATE INDEX project_tasks_assignee_idx ON project_tasks (assignee_user_id) WHERE assignee_user_id IS NOT NULL;
CREATE INDEX project_tasks_creator_idx ON project_tasks (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX project_tasks_org_idx ON project_tasks (org_id);
