/**
 * SQLite WAL schema for `workspace_teaching.db`.
 * Standard SQL constructs so it migrates cleanly to PostgreSQL later.
 */
import type Database from 'better-sqlite3';

export const WORKSPACE_TEACHING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS teacher_diagnoses (
  id TEXT PRIMARY KEY, school_id TEXT NOT NULL, owner_id TEXT NOT NULL,
  subject_id TEXT NOT NULL, title TEXT NOT NULL, updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diagnoses_owner ON teacher_diagnoses(school_id, owner_id, updated_at);
CREATE TABLE IF NOT EXISTS diagnosis_pages (
  diagnosis_id TEXT NOT NULL,
  page_hash TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'image/jpeg',
  image_data TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (diagnosis_id, page_hash)
);
CREATE INDEX IF NOT EXISTS idx_diag_pages_diag ON diagnosis_pages(diagnosis_id);
CREATE TABLE IF NOT EXISTS diagnosis_fact_cache (
  diagnosis_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  page_hash TEXT NOT NULL,
  rotation INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL,
  facts_json TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (diagnosis_id, cache_key)
);
CREATE INDEX IF NOT EXISTS idx_diag_cache_diag ON diagnosis_fact_cache(diagnosis_id);
CREATE TABLE IF NOT EXISTS teacher_questions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  grade_id TEXT,
  question_type TEXT NOT NULL CHECK (question_type IN ('single_choice', 'multi_choice', 'fill_blank', 'true_false', 'subjective')),
  stem TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  knowledge_points_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  version INTEGER NOT NULL DEFAULT 1,
  origin_question_id TEXT,
  origin_owner_id TEXT,
  allow_reshare INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tq_school_owner ON teacher_questions(school_id, owner_id, subject_id);
CREATE INDEX IF NOT EXISTS idx_tq_school_subject_grade ON teacher_questions(school_id, subject_id, grade_id);

CREATE TABLE IF NOT EXISTS question_personal_tags (
  question_id TEXT NOT NULL REFERENCES teacher_questions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (question_id, user_id)
);

CREATE TABLE IF NOT EXISTS resource_shares (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('question', 'exam', 'exam_sheet', 'note', 'mindmap', 'translation', 'file', 'folder', 'media', 'deck', 'rubric', 'diagnosis', 'diagnosis_folder')),
  resource_id TEXT NOT NULL,
  resource_title TEXT NOT NULL DEFAULT '',
  resource_meta_json TEXT NOT NULL DEFAULT '{}',
  granter_id TEXT NOT NULL,
  share_level TEXT NOT NULL CHECK (share_level IN ('user', 'class', 'subject_grade', 'school')),
  target_user_id TEXT,
  target_class_id TEXT,
  target_subject_id TEXT,
  target_grade_id TEXT,
  permission TEXT NOT NULL DEFAULT 'view' CHECK (permission IN ('view', 'copy', 'use_in_assignment', 'edit')),
  allow_reshare INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rs_resource ON resource_shares(school_id, resource_type, resource_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_rs_target_user ON resource_shares(school_id, resource_type, target_user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_rs_target_level ON resource_shares(school_id, resource_type, share_level, revoked_at);

CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'recalled')),
  due_at TEXT,
  answer_release_policy TEXT NOT NULL DEFAULT 'after_grade' CHECK (answer_release_policy IN ('after_grade', 'after_deadline')),
  recall_reason TEXT,
  publish_idempotency_key TEXT UNIQUE,
  draft_items_json TEXT NOT NULL DEFAULT '[]',
  draft_student_ids_json TEXT NOT NULL DEFAULT '[]',
  draft_class_ids_json TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asg_teacher ON assignments(school_id, teacher_id, created_at DESC);

CREATE TABLE IF NOT EXISTS assignment_items (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 10,
  source_question_id TEXT NOT NULL,
  source_question_version INTEGER NOT NULL DEFAULT 1,
  question_snapshot_json TEXT NOT NULL,
  answer_snapshot_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asg_items_assignment ON assignment_items(assignment_id, sort_order);

CREATE TABLE IF NOT EXISTS student_assignments (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'graded', 'expired', 'recalled')),
  due_at_override TEXT,
  latest_submission_id TEXT,
  final_score REAL,
  published_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(assignment_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_sa_student ON student_assignments(student_id, published_at DESC);

CREATE TABLE IF NOT EXISTS assignment_submissions (
  id TEXT PRIMARY KEY,
  student_assignment_id TEXT NOT NULL REFERENCES student_assignments(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'returned', 'graded')),
  submitted_at TEXT,
  graded_at TEXT,
  graded_by TEXT,
  total_score REAL,
  teacher_comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(student_assignment_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_sub_sa ON assignment_submissions(student_assignment_id, attempt_no DESC);

CREATE TABLE IF NOT EXISTS submission_answers (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES assignment_submissions(id) ON DELETE CASCADE,
  assignment_item_id TEXT NOT NULL REFERENCES assignment_items(id) ON DELETE CASCADE,
  answer_text TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  auto_score REAL,
  final_score REAL,
  is_correct INTEGER,
  teacher_feedback TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(submission_id, assignment_item_id)
);

CREATE TABLE IF NOT EXISTS grading_revisions (
  id TEXT PRIMARY KEY,
  submission_answer_id TEXT NOT NULL REFERENCES submission_answers(id) ON DELETE CASCADE,
  operator_id TEXT NOT NULL,
  old_score REAL,
  new_score REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS student_mistakes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  origin_type TEXT NOT NULL CHECK (origin_type IN ('assignment_auto', 'manual_record', 'student_authored', 'ai_variant')),
  question_type TEXT NOT NULL DEFAULT 'subjective',
  stem TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  reference_answer TEXT NOT NULL DEFAULT '',
  student_answer TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  knowledge_points_json TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  error_reason_type TEXT,
  error_reason_note TEXT NOT NULL DEFAULT '',
  correction_content TEXT NOT NULL DEFAULT '',
  correction_images_json TEXT NOT NULL DEFAULT '[]',
  mastery_status TEXT NOT NULL DEFAULT 'pending_correction' CHECK (mastery_status IN ('pending_correction', 'corrected', 'mastered')),
  is_hidden INTEGER NOT NULL DEFAULT 0,
  source_question_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sm_student ON student_mistakes(school_id, student_id, is_hidden, updated_at DESC);

CREATE TABLE IF NOT EXISTS mistake_sources (
  id TEXT PRIMARY KEY,
  mistake_id TEXT NOT NULL REFERENCES student_mistakes(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL,
  submission_answer_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  assignment_title TEXT NOT NULL,
  question_stem TEXT NOT NULL,
  student_answer TEXT NOT NULL,
  teacher_feedback TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL DEFAULT 0,
  max_score REAL NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(student_id, submission_answer_id)
);
CREATE INDEX IF NOT EXISTS idx_ms_mistake ON mistake_sources(mistake_id, is_active);

CREATE TABLE IF NOT EXISTS student_shares (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ss_student ON student_shares(school_id, student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ss_teacher ON student_shares(school_id, teacher_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS share_comments (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES student_shares(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(recipient_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS resource_owners (
  school_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'resource',
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (school_id, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_ro_owner ON resource_owners(school_id, owner_id);

CREATE TABLE IF NOT EXISTS handout_presets (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  template_id TEXT NOT NULL,
  options_json TEXT NOT NULL,
  items_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hp_owner ON handout_presets(school_id, owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS qbank_folders (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'school', 'subject')),
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  subject_id TEXT,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_qf_school_scope ON qbank_folders(school_id, scope, owner_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_qf_parent ON qbank_folders(school_id, parent_id, deleted_at);

CREATE TABLE IF NOT EXISTS qbank_folder_items (
  school_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  folder_id TEXT,
  exam_title TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (school_id, owner_id, exam_id)
);
CREATE INDEX IF NOT EXISTS idx_qfi_folder ON qbank_folder_items(school_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_qfi_exam ON qbank_folder_items(school_id, exam_id);

CREATE TABLE IF NOT EXISTS diagnosis_folders (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'school', 'subject')),
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  subject_id TEXT,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_df_school_scope ON diagnosis_folders(school_id, scope, owner_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_df_parent ON diagnosis_folders(school_id, parent_id, deleted_at);

CREATE TABLE IF NOT EXISTS diagnosis_folder_items (
  school_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  diagnosis_id TEXT NOT NULL,
  folder_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (school_id, owner_id, diagnosis_id)
);
CREATE INDEX IF NOT EXISTS idx_dfi_folder ON diagnosis_folder_items(school_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_dfi_diag ON diagnosis_folder_items(school_id, diagnosis_id);
`;

export function initializeWorkspaceTeachingSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(WORKSPACE_TEACHING_SCHEMA_SQL);

  // Migrate existing `resource_shares` table if it uses the older narrow CHECK constraint or lacks title/meta columns
  const tbl = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'resource_shares'`)
    .get() as { sql?: string } | undefined;
  if (tbl?.sql && (!tbl.sql.includes("'diagnosis_folder'") || !tbl.sql.includes("'diagnosis'") || !tbl.sql.includes('resource_title'))) {
    const cols = (db.prepare(`PRAGMA table_info(resource_shares)`).all() as Array<{ name: string }>).map((c) => c.name);
    const hasTitle = cols.includes('resource_title');
    const hasMeta = cols.includes('resource_meta_json');
    db.transaction(() => {
      db.exec(`ALTER TABLE resource_shares RENAME TO resource_shares_legacy;`);
      db.exec(`
        CREATE TABLE resource_shares (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL,
          resource_type TEXT NOT NULL CHECK (resource_type IN ('question', 'exam', 'exam_sheet', 'note', 'mindmap', 'translation', 'file', 'folder', 'media', 'deck', 'rubric', 'diagnosis', 'diagnosis_folder')),
          resource_id TEXT NOT NULL,
          resource_title TEXT NOT NULL DEFAULT '',
          resource_meta_json TEXT NOT NULL DEFAULT '{}',
          granter_id TEXT NOT NULL,
          share_level TEXT NOT NULL CHECK (share_level IN ('user', 'class', 'subject_grade', 'school')),
          target_user_id TEXT,
          target_class_id TEXT,
          target_subject_id TEXT,
          target_grade_id TEXT,
          permission TEXT NOT NULL DEFAULT 'view' CHECK (permission IN ('view', 'copy', 'use_in_assignment', 'edit')),
          allow_reshare INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        );
        INSERT INTO resource_shares (
          id, school_id, resource_type, resource_id, resource_title, resource_meta_json,
          granter_id, share_level, target_user_id, target_class_id, target_subject_id, target_grade_id,
          permission, allow_reshare, created_at, revoked_at
        )
        SELECT
          id, school_id, resource_type, resource_id,
          ${hasTitle ? 'resource_title' : "''"},
          ${hasMeta ? 'resource_meta_json' : "'{}'"},
          granter_id, share_level, target_user_id, target_class_id, target_subject_id, target_grade_id,
          permission, allow_reshare, created_at, revoked_at
        FROM resource_shares_legacy;
        DROP TABLE resource_shares_legacy;
        CREATE INDEX IF NOT EXISTS idx_rs_resource ON resource_shares(school_id, resource_type, resource_id, revoked_at);
        CREATE INDEX IF NOT EXISTS idx_rs_target_user ON resource_shares(school_id, resource_type, target_user_id, revoked_at);
        CREATE INDEX IF NOT EXISTS idx_rs_target_level ON resource_shares(school_id, resource_type, share_level, revoked_at);
      `);
    })();
  }
}
