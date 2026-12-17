import { randomUUID } from 'node:crypto';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import { TeachingError, type WorkspaceTeachingStore } from './store.ts';

type Entry = {
  status: string;
  id: string;
  owner_id: string;
  subject_id: string;
  title: string;
  revision: number;
  updated_at: string;
  body: string;
};
export function diagnosisRequest(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  method: string,
  url: URL,
  data: Record<string, unknown>,
) {
  if (!p.scopes.includes('qbank:item:manage:own') && !p.scopes.includes('admin:org:manage')) throw new TeachingError(403, '仅教师可用');
  const db = store.db,
    id = url.searchParams.get('id'),
    school = p.schoolId,
    owner = p.userId;
  const shares = () => store.listSharedResourcesForUser(p, { resourceType: 'diagnosis' });
  if (method === 'GET' && !id) {
    const shared = url.searchParams.has('shared');
    const levels = shared ? shares() : [];
    const rows = db
      .prepare(
        "SELECT id,title,owner_id,revision,updated_at,json_extract(body,'$.status') AS status FROM teacher_diagnoses WHERE school_id=? AND owner_id " +
          (shared ? '<>' : '=') +
          ' ? ORDER BY updated_at DESC',
      )
      .all(school, owner) as Entry[];
    return rows.flatMap((r) => {
      const matches = levels.filter((s) => s.resourceId === r.id && s.granterId === r.owner_id);
      return shared && !matches.length
        ? []
        : [
            {
              id: r.id,
              title: r.title,
              status: r.status,
              date: r.updated_at,
              levels: matches.map((s) => s.shareLevel),
            },
          ];
    });
  }
  const row = id
    ? (db.prepare('SELECT * FROM teacher_diagnoses WHERE school_id=? AND id=?').get(school, id) as
        Entry | undefined)
    : undefined;
  if (id && !row) throw new TeachingError(404, '记录不存在');
  const mine = row?.owner_id === owner;
  if (
    row &&
    !mine &&
    (method !== 'GET' || !shares().some((s) => s.resourceId === id && s.granterId === row.owner_id))
  )
    throw new TeachingError(403, '无权访问该记录');
  if (method === 'GET' && row) {
    const body = JSON.parse(row.body);
    if (!mine) body.pages = [];
    return { id, revision: row.revision, mine, body };
  }
  if (method === 'DELETE' && row && mine) {
    db.transaction(() => {
      db.prepare(
        "UPDATE resource_shares SET revoked_at=? WHERE resource_type='diagnosis' AND resource_id=? AND school_id=? AND revoked_at IS NULL",
      ).run(new Date().toISOString(), id, school);
      db.prepare('DELETE FROM teacher_diagnoses WHERE id=? AND owner_id=?').run(id, owner);
    })();
    return { id };
  }
  if (method !== 'POST') throw new TeachingError(405, '操作不支持');
  const { title, subjectId } = data;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 500 ||
    typeof subjectId !== 'string' ||
    !Array.isArray(data.pages) ||
    !Array.isArray(data.history)
  )
    throw new TeachingError(400, '诊断数据不完整');
  if (row && (row.revision !== Number(url.searchParams.get('revision')) || row.subject_id !== subjectId))
    throw new TeachingError(409, '记录已更新或学科发生变化，请重新打开');
  const key = row?.id ?? randomUUID(),
    revision = (row?.revision ?? 0) + 1;
  db.prepare(
    'INSERT INTO teacher_diagnoses(id,school_id,owner_id,subject_id,title,updated_at,revision,body) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,updated_at=excluded.updated_at,revision=excluded.revision,body=excluded.body WHERE teacher_diagnoses.owner_id=excluded.owner_id AND teacher_diagnoses.school_id=excluded.school_id',
  ).run(key, school, owner, subjectId, title, new Date().toISOString(), revision, JSON.stringify(data));
  return { id: key, revision };
}
