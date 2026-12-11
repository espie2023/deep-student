/**
 * SQLite WAL schema for `workspace_auth.db`.
 * Uses standard SQL constructs so it can migrate cleanly to PostgreSQL later.
 */
import type Database from 'better-sqlite3';
import { BUILTIN_ROLE_TEMPLATES, SYSTEM_SCOPES } from './scopes.ts';

export const DEFAULT_SCHOOL_ID = 'school_default';

export const WORKSPACE_AUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS grades (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(school_id, name)
);

CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  grade_id TEXT REFERENCES grades(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  academic_year TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classes_school_grade ON classes(school_id, grade_id);

CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(school_id, code)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  external_sub TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_school_status ON users(school_id, status);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, revoked_at);

CREATE TABLE IF NOT EXISTS scopes (
  code TEXT PRIMARY KEY,
  group_name TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(school_id, code)
);

CREATE TABLE IF NOT EXISTS role_scopes (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  scope_code TEXT NOT NULL REFERENCES scopes(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, scope_code)
);

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL DEFAULT 'school' CHECK (scope_type IN ('platform', 'school', 'grade', 'class')),
  scope_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, role_id, scope_type, scope_id)
);
CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);

CREATE TABLE IF NOT EXISTS teacher_subjects (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  grade_id TEXT REFERENCES grades(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teacher_subjects_teacher ON teacher_subjects(school_id, teacher_id, subject_id);

CREATE TABLE IF NOT EXISTS class_memberships (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role TEXT NOT NULL CHECK (member_role IN ('student', 'homeroom_teacher', 'subject_teacher')),
  subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_class_memberships_class ON class_memberships(class_id, status);
CREATE INDEX IF NOT EXISTS idx_class_memberships_user ON class_memberships(user_id, status);

CREATE TABLE IF NOT EXISTS teacher_student_links (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ts_links_lookup ON teacher_student_links(school_id, subject_id, teacher_id, student_id, status);
CREATE INDEX IF NOT EXISTS idx_ts_links_student ON teacher_student_links(student_id, status);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  result TEXT NOT NULL CHECK (result IN ('success', 'denied', 'failure')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_school_time ON audit_logs(school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action, created_at DESC);

CREATE TABLE IF NOT EXISTS user_llm_quotas (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_token_limit INTEGER,
  monthly_token_limit INTEGER,
  daily_request_limit INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_usage (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_llm_usage_user_created ON llm_usage(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS school_app_settings (
  school_id TEXT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
  hidden_app_ids_json TEXT NOT NULL DEFAULT '[]',
  default_desktop_app_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
`;

export function initializeWorkspaceAuthSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(WORKSPACE_AUTH_SCHEMA_SQL);

  const now = new Date().toISOString();

  const seed = db.transaction(() => {
    // 1. Default school
    db.prepare(
      `INSERT OR IGNORE INTO schools (id, name, code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(DEFAULT_SCHOOL_ID, '默认校区', 'default', now, now);

    // 2. Canonical scopes
    const upsertScope = db.prepare(
      `INSERT INTO scopes (code, group_name, description)
       VALUES (?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET group_name = excluded.group_name, description = excluded.description`,
    );
    for (const scope of SYSTEM_SCOPES) {
      upsertScope.run(scope.code, scope.groupName, scope.description);
    }

    // 3. Built-in roles and their default scopes (only seed scopes if role was newly created)
    const insertRole = db.prepare(
      `INSERT OR IGNORE INTO roles (id, school_id, code, name, description, is_system, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    );
    const insertRoleScope = db.prepare(
      `INSERT OR IGNORE INTO role_scopes (role_id, scope_code) VALUES (?, ?)`,
    );

    for (const template of BUILTIN_ROLE_TEMPLATES) {
      const roleId = `role_${template.code}`;
      const info = insertRole.run(roleId, DEFAULT_SCHOOL_ID, template.code, template.name, template.description, now);
      if (info.changes > 0) {
        for (const scopeCode of template.scopes) {
          insertRoleScope.run(roleId, scopeCode);
        }
      }
    }

    // 3b. Additive idempotent migration for newly introduced governance scopes on existing DBs
    db.exec(`CREATE TABLE IF NOT EXISTS auth_schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
    const migrationId = 'v2_admin_teaching_governance_scopes';
    const hasMig = db.prepare(`SELECT 1 FROM auth_schema_migrations WHERE id = ?`).get(migrationId);
    if (!hasMig) {
      for (const s of ['resource:share:manage:all', 'assignment:manage:all', 'feedback:read:all', 'resource:share:teacher']) {
        insertRoleScope.run('role_campus_admin', s);
      }
      insertRoleScope.run('role_teacher', 'resource:share:teacher');
      db.prepare(`INSERT INTO auth_schema_migrations (id, applied_at) VALUES (?, ?)`).run(migrationId, now);
    }

    // 4. Default subjects (only when school has none yet)
    const subjectCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM subjects WHERE school_id = ?`).get(DEFAULT_SCHOOL_ID) as { cnt: number }
    ).cnt;
    if (subjectCount === 0) {
      const defaultSubjects: Array<[string, string, number]> = [
        ['数学', 'math', 1],
        ['语文', 'chinese', 2],
        ['英语', 'english', 3],
        ['物理', 'physics', 4],
        ['化学', 'chemistry', 5],
      ];
      const insertSubject = db.prepare(
        `INSERT OR IGNORE INTO subjects (id, school_id, name, code, sort_order) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const [name, code, sortOrder] of defaultSubjects) {
        insertSubject.run(`subj_${code}`, DEFAULT_SCHOOL_ID, name, code, sortOrder);
      }
    }
  });

  seed();
}
