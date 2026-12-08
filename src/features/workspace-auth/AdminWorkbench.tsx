import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { setPendingSettingsTab } from '@/utils/pendingSettingsTab';
import { saveSetting } from '@/utils/settingsApi';
import { invoke } from '@tauri-apps/api/core';
import { useViewStore } from '@/stores/viewStore';
import { useWorkspaceAuthStore } from './authStore';
import {
  workspaceAuthApi,
  type AdminUserItem,
  type AuditLogItem,
  type ClassItem,
  type ClassMembershipItem,
  type GradeItem,
  type RoleItem,
  type ScopeDefinition,
  type SubjectItem,
  type TeacherStudentLinkItem,
  type UserLlmQuotaItem,
} from './api';

type AdminTab = 'users' | 'roles' | 'org' | 'links' | 'llm' | 'audit';

export const AdminWorkbench: React.FC = () => {
  const [tab, setTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [scopes, setScopes] = useState<ScopeDefinition[]>([]);
  const [grades, setGrades] = useState<GradeItem[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [classMemberships, setClassMemberships] = useState<ClassMembershipItem[]>([]);
  const [memberClassId, setMemberClassId] = useState('');
  const [memberUserId, setMemberUserId] = useState('');
  const [memberRole, setMemberRole] = useState<'student' | 'subject_teacher' | 'homeroom_teacher'>('student');
  const [memberSubjectId, setMemberSubjectId] = useState('');
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [links, setLinks] = useState<TeacherStudentLinkItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // New user form
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserRoleIds, setNewUserRoleIds] = useState<string[]>(['role_student']);

  // New custom role form
  const [newRoleCode, setNewRoleCode] = useState('');
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [newRoleScopes, setNewRoleScopes] = useState<string[]>([]);

  // Org forms
  const [newGradeName, setNewGradeName] = useState('');
  const [newClassName, setNewClassName] = useState('');
  const [newClassGradeId, setNewClassGradeId] = useState('');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectCode, setNewSubjectCode] = useState('');

  // Teaching link form
  const [linkSubjectId, setLinkSubjectId] = useState('');
  const [linkTeacherId, setLinkTeacherId] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');

  // LLM quota management
  const setActiveMode = useWorkspaceAuthStore((s) => s.setActiveMode);
  const [quotaUserId, setQuotaUserId] = useState('');
  const [quotaDailyTokens, setQuotaDailyTokens] = useState('');
  const [quotaMonthlyTokens, setQuotaMonthlyTokens] = useState('');
  const [quotaDailyRequests, setQuotaDailyRequests] = useState('');
  const [currentQuota, setCurrentQuota] = useState<UserLlmQuotaItem | null>(null);
  const [examSheetOcrEntryMode, setExamSheetOcrEntryMode] = useState<'default' | 'baidu_paddleocr_vl'>('default');
  const [savingOcrEntryMode, setSavingOcrEntryMode] = useState(false);

  useEffect(() => {
    if (tab !== 'llm') return;
    invoke<string | null>('get_setting', { key: 'ocr.exam_sheet_entry_mode' })
      .then((val) => {
        setExamSheetOcrEntryMode(val === 'baidu_paddleocr_vl' ? 'baidu_paddleocr_vl' : 'default');
      })
      .catch(() => {});
  }, [tab]);

  const handleExamSheetOcrEntryModeChange = async (mode: 'default' | 'baidu_paddleocr_vl') => {
    const prev = examSheetOcrEntryMode;
    setExamSheetOcrEntryMode(mode);
    setSavingOcrEntryMode(true);
    try {
      await saveSetting('ocr.exam_sheet_entry_mode', mode);
      setBanner({
        kind: 'ok',
        text: mode === 'baidu_paddleocr_vl'
          ? '已将题目集导入默认 OCR 入口切换为百度 PaddleOCR-VL'
          : '已将题目集导入 OCR 入口恢复为默认入口',
      });
    } catch (error) {
      setExamSheetOcrEntryMode(prev);
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '保存 OCR 入口配置失败' });
    } finally {
      setSavingOcrEntryMode(false);
    }
  };

  const loadQuotaForUser = useCallback(async (userId: string) => {
    setQuotaUserId(userId);
    if (!userId) {
      setCurrentQuota(null);
      setQuotaDailyTokens('');
      setQuotaMonthlyTokens('');
      setQuotaDailyRequests('');
      return;
    }
    try {
      const { quota } = await workspaceAuthApi.getUserQuota(userId);
      setCurrentQuota(quota);
      setQuotaDailyTokens(quota?.dailyTokenLimit != null ? String(quota.dailyTokenLimit) : '');
      setQuotaMonthlyTokens(quota?.monthlyTokenLimit != null ? String(quota.monthlyTokenLimit) : '');
      setQuotaDailyRequests(quota?.dailyRequestLimit != null ? String(quota.dailyRequestLimit) : '');
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '读取用户配额失败' });
    }
  }, []);

  const handleSaveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quotaUserId) return;
    const parseOptNum = (v: string): number | null => {
      const t = v.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
    };
    try {
      const { quota } = await workspaceAuthApi.setUserQuota(quotaUserId, {
        dailyTokenLimit: parseOptNum(quotaDailyTokens),
        monthlyTokenLimit: parseOptNum(quotaMonthlyTokens),
        dailyRequestLimit: parseOptNum(quotaDailyRequests),
      });
      setCurrentQuota(quota);
      setBanner({ kind: 'ok', text: '已保存该用户的 AI 用量限额' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '保存配额失败' });
    }
  };

  const handleOpenSystemLlmSettings = () => {
    setPendingSettingsTab('apis');
    useViewStore.getState().setCurrentView('settings');
    setActiveMode('workbench');
  };

  const loadAll = useCallback(async () => {
    try {
      const [uRes, rRes, sRes, gRes, cRes, mRes, subRes, lRes, aRes] = await Promise.all([
        workspaceAuthApi.listUsers(),
        workspaceAuthApi.listRoles(),
        workspaceAuthApi.listScopes(),
        workspaceAuthApi.listGrades(),
        workspaceAuthApi.listClasses(),
        workspaceAuthApi.listClassMemberships(),
        workspaceAuthApi.listSubjects(),
        workspaceAuthApi.listTeachingLinks(true),
        workspaceAuthApi.listAuditLogs(100),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setScopes(sRes.scopes);
      setGrades(gRes.grades);
      setClasses(cRes.classes);
      setClassMemberships(mRes.memberships);
      setSubjects(subRes.subjects);
      setLinks(lRes.links);
      setAuditLogs(aRes.logs);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '加载管理数据失败' });
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const subjectMap = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const gradeMap = useMemo(() => new Map(grades.map((g) => [g.id, g])), [grades]);

  const scopesByGroup = useMemo(() => {
    const map = new Map<string, ScopeDefinition[]>();
    for (const s of scopes) {
      const list = map.get(s.groupName) ?? [];
      list.push(s);
      map.set(s.groupName, list);
    }
    return [...map.entries()];
  }, [scopes]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await workspaceAuthApi.createUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        roleIds: newUserRoleIds,
      });
      setBanner({
        kind: 'ok',
        text: `已创建账号 ${res.user.username}，初始临时密码：${res.tempPassword}（请妥善告知用户，首次登录须修改）`,
      });
      setNewUsername('');
      setNewDisplayName('');
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '创建失败' });
    }
  };

  const handleToggleSuspend = async (user: AdminUserItem) => {
    try {
      if (user.status === 'active') {
        await workspaceAuthApi.suspendUser(user.id);
        setBanner({ kind: 'ok', text: `已停用账号 ${user.username}，并强制下线其所有活跃会话` });
      } else {
        await workspaceAuthApi.reactivateUser(user.id);
        setBanner({ kind: 'ok', text: `已重新启用账号 ${user.username}` });
      }
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '操作失败' });
    }
  };

  const handleResetPassword = async (user: AdminUserItem) => {
    try {
      const res = await workspaceAuthApi.resetPassword(user.id);
      setBanner({
        kind: 'ok',
        text: `已重置 ${user.username} 密码并下线旧会话，新临时密码：${res.tempPassword}`,
      });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '重置失败' });
    }
  };

  const handleCreateRole = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await workspaceAuthApi.createRole({
        code: newRoleCode.trim(),
        name: newRoleName.trim(),
        description: newRoleDesc.trim(),
        scopes: newRoleScopes,
      });
      setBanner({ kind: 'ok', text: `已创建自定义角色 ${newRoleName}` });
      setNewRoleCode('');
      setNewRoleName('');
      setNewRoleDesc('');
      setNewRoleScopes([]);
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '创建角色失败' });
    }
  };

  const handleToggleRoleScope = async (role: RoleItem, scopeCode: string) => {
    const next = role.scopes.includes(scopeCode)
      ? role.scopes.filter((s) => s !== scopeCode)
      : [...role.scopes, scopeCode];
    try {
      await workspaceAuthApi.updateRole(role.id, { scopes: next });
      setBanner({ kind: 'ok', text: `已更新角色「${role.name}」的 Scope 权限` });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '更新角色失败' });
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await workspaceAuthApi.createTeachingLink({
        subjectId: linkSubjectId,
        teacherId: linkTeacherId,
        studentId: linkStudentId,
      });
      setBanner({ kind: 'ok', text: '已建立师生教学关联' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '建立关联失败' });
    }
  };

  const handleRevokeLink = async (linkId: string) => {
    try {
      await workspaceAuthApi.revokeTeachingLink(linkId);
      setBanner({ kind: 'ok', text: '已解除该科目的师生关联' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '解除关联失败' });
    }
  };

  const teachers = users.filter((u) => u.roles.some((r) => r.code === 'teacher'));
  const students = users.filter((u) => u.roles.some((r) => r.code === 'student'));

  return (
    <div className="h-full w-full overflow-y-auto bg-background text-foreground p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <h1 className="text-xl font-semibold text-foreground">校区管理工作台</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              账号开通与停用、多角色 Scope 配置、年级班级与学科、师生教学关联及操作审计
            </p>
          </div>
          <nav className="flex flex-wrap gap-2">
            {(
              [
                ['users', '账号管理'],
                ['roles', '角色与 Scope'],
                ['org', '年级/班级/学科'],
                ['links', '师生关联'],
                ['llm', 'LLM 模型与配额'],
                ['audit', '操作审计'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  tab === key
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-card text-muted-foreground border border-border hover:text-foreground hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>

        {banner && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between ${
              banner.kind === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-600 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-destructive'
            }`}
          >
            <span>{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} className="text-xs opacity-70 hover:opacity-100">
              关闭
            </button>
          </div>
        )}

        {/* ---------------- Users Tab ---------------- */}
        {tab === 'users' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateUser}
              className="rounded-xl border border-border bg-card p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-foreground">开通新账号</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  placeholder="登录用户名（唯一）"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="显示姓名（如：张老师）"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-primary hover:opacity-90 px-4 py-2 text-sm font-medium text-primary-foreground"
                >
                  创建账号并生成临时密码
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-muted-foreground">分配角色（支持多选）：</span>
                {roles.map((r) => {
                  const checked = newUserRoleIds.includes(r.id);
                  return (
                    <label key={r.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setNewUserRoleIds((prev) =>
                            checked ? prev.filter((id) => id !== r.id) : [...prev, r.id],
                          )
                        }
                      />
                      <span>{r.name}</span>
                    </label>
                  );
                })}
              </div>
            </form>

            <div className="rounded-xl border border-border bg-card overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-card text-muted-foreground text-xs">
                  <tr>
                    <th className="px-4 py-3">用户名 / 姓名</th>
                    <th className="px-4 py-3">角色</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">{u.displayName}</div>
                        <div className="text-xs text-muted-foreground">{u.username}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {u.roles.map((r) => (
                            <span
                              key={r.id}
                              className="px-2 py-0.5 rounded bg-muted text-xs text-foreground"
                            >
                              {r.name}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-xs ${
                            u.status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'bg-red-500/15 text-destructive'
                          }`}
                        >
                          {u.status === 'active' ? '正常' : '已停用'}
                        </span>
                        {u.mustChangePassword && (
                          <span className="ml-2 text-xs text-amber-600 dark:text-amber-400">待改初始密码</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => void handleResetPassword(u)}
                          className="px-2.5 py-1 rounded border border-border hover:bg-muted text-xs"
                        >
                          重置密码
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleSuspend(u)}
                          className={`px-2.5 py-1 rounded text-xs ${
                            u.status === 'active'
                              ? 'bg-red-600/80 hover:bg-red-600 text-white'
                              : 'bg-emerald-600/80 hover:bg-emerald-600 text-white'
                          }`}
                        >
                          {u.status === 'active' ? '停用' : '启用'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ---------------- Roles & Scopes Tab ---------------- */}
        {tab === 'roles' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateRole}
              className="rounded-xl border border-border bg-card p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-foreground">新增自定义扩展角色</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  placeholder="角色编码（如 grade_director）"
                  value={newRoleCode}
                  onChange={(e) => setNewRoleCode(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  required
                  placeholder="角色名称（如 年级主任）"
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="角色说明"
                  value={newRoleDesc}
                  onChange={(e) => setNewRoleDesc(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
              <div className="space-y-2">
                {scopesByGroup.map(([group, list]) => (
                  <div key={group} className="text-xs">
                    <div className="text-muted-foreground font-medium mb-1">{group}</div>
                    <div className="flex flex-wrap gap-3">
                      {list.map((s) => (
                        <label key={s.code} className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={newRoleScopes.includes(s.code)}
                            onChange={() =>
                              setNewRoleScopes((prev) =>
                                prev.includes(s.code) ? prev.filter((c) => c !== s.code) : [...prev, s.code],
                              )
                            }
                          />
                          <span title={s.description}>{s.code}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="submit"
                className="rounded-lg bg-primary hover:opacity-90 px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                创建自定义角色
              </button>
            </form>

            <div className="space-y-4">
              {roles.map((role) => (
                <div key={role.id} className="rounded-xl border border-border bg-card p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-semibold text-foreground">{role.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">({role.code})</span>
                      {role.isSystem && (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-blue-500/20 text-primary text-xs">系统内置</span>
                      )}
                      <p className="text-xs text-muted-foreground mt-0.5">{role.description}</p>
                    </div>
                  </div>
                  <div className="space-y-2 pt-2 border-t border-border">
                    {scopesByGroup.map(([group, list]) => (
                      <div key={group} className="text-xs">
                        <span className="text-muted-foreground mr-2">{group}：</span>
                        <span className="inline-flex flex-wrap gap-2">
                          {list.map((s) => {
                            const active = role.scopes.includes(s.code);
                            return (
                              <button
                                key={s.code}
                                type="button"
                                title={s.description}
                                onClick={() => void handleToggleRoleScope(role, s.code)}
                                className={`px-2 py-0.5 rounded border text-xs transition-colors ${
                                  active
                                    ? 'border-blue-500/60 bg-blue-500/20 text-primary'
                                    : 'border-border bg-background text-muted-foreground hover:text-foreground/80'
                                }`}
                              >
                                {s.code}
                              </button>
                            );
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---------------- Org Tab ---------------- */}
        {tab === 'org' && (
          <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h2 className="text-sm font-semibold text-foreground">年级管理</h2>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="如：高一"
                  value={newGradeName}
                  onChange={(e) => setNewGradeName(e.target.value)}
                  className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!newGradeName.trim()) return;
                    await workspaceAuthApi.createGrade(newGradeName.trim());
                    setNewGradeName('');
                    await loadAll();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-primary text-xs font-medium text-primary-foreground"
                >
                  添加
                </button>
              </div>
              <ul className="space-y-1.5 text-sm">
                {grades.map((g) => (
                  <li key={g.id} className="px-3 py-1.5 rounded bg-background border border-border">
                    {g.name}
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h2 className="text-sm font-semibold text-foreground">班级管理</h2>
              <div className="space-y-2">
                <select
                  value={newClassGradeId}
                  onChange={(e) => setNewClassGradeId(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                >
                  <option value="">选择所属年级（可选）</option>
                  {grades.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="如：高一(1)班"
                    value={newClassName}
                    onChange={(e) => setNewClassName(e.target.value)}
                    className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!newClassName.trim()) return;
                      await workspaceAuthApi.createClass({
                        name: newClassName.trim(),
                        gradeId: newClassGradeId || null,
                      });
                      setNewClassName('');
                      await loadAll();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-primary text-xs font-medium text-primary-foreground"
                  >
                    添加
                  </button>
                </div>
              </div>
              <ul className="space-y-1.5 text-sm">
                {classes.map((c) => (
                  <li key={c.id} className="px-3 py-1.5 rounded bg-background border border-border flex justify-between">
                    <span>{c.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {c.gradeId ? gradeMap.get(c.gradeId)?.name ?? '' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h2 className="text-sm font-semibold text-foreground">学科管理</h2>
              <div className="space-y-2">
                <input
                  type="text"
                  placeholder="学科名称（如：生物）"
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="编码（如：biology）"
                    value={newSubjectCode}
                    onChange={(e) => setNewSubjectCode(e.target.value)}
                    className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!newSubjectName.trim() || !newSubjectCode.trim()) return;
                      await workspaceAuthApi.createSubject({
                        name: newSubjectName.trim(),
                        code: newSubjectCode.trim(),
                      });
                      setNewSubjectName('');
                      setNewSubjectCode('');
                      await loadAll();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-primary text-xs font-medium text-primary-foreground"
                  >
                    添加
                  </button>
                </div>
              </div>
              <ul className="space-y-1.5 text-sm">
                {subjects.map((s) => (
                  <li key={s.id} className="px-3 py-1.5 rounded bg-background border border-border flex justify-between">
                    <span>{s.name}</span>
                    <span className="text-xs text-muted-foreground">{s.code}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* 班级成员管理（将学生 / 任课老师加入或移出班级） */}
          <div className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-foreground">班级成员管理（学生与任课教师入班）</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                将学生加入班级后，学生即可在「班级共享」中看到老师共享给该班级的题目集、笔记、导图、文档与翻译。
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
              <select
                value={memberClassId}
                onChange={(e) => setMemberClassId(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择班级</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={memberUserId}
                onChange={(e) => setMemberUserId(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择学生或老师</option>
                {users
                  .filter((u) => u.status === 'active')
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.displayName} ({u.username})
                    </option>
                  ))}
              </select>
              <select
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as 'student' | 'subject_teacher' | 'homeroom_teacher')}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="student">学生</option>
                <option value="subject_teacher">任课老师</option>
                <option value="homeroom_teacher">班主任</option>
              </select>
              <select
                value={memberSubjectId}
                onChange={(e) => setMemberSubjectId(e.target.value)}
                disabled={memberRole === 'student'}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-50"
              >
                <option value="">任教学科（老师可选）</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={async () => {
                  if (!memberClassId || !memberUserId) {
                    setBanner({ kind: 'err', text: '请先选择班级和成员账号' });
                    return;
                  }
                  try {
                    await workspaceAuthApi.addClassMembership({
                      classId: memberClassId,
                      userId: memberUserId,
                      memberRole,
                      subjectId: memberRole === 'student' ? null : memberSubjectId || null,
                    });
                    setBanner({ kind: 'ok', text: '已将成员加入班级' });
                    setMemberUserId('');
                    await loadAll();
                  } catch (err) {
                    setBanner({ kind: 'err', text: err instanceof Error ? err.message : '加入班级失败' });
                  }
                }}
                className="px-3 py-2 rounded-lg bg-primary text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                加入班级
              </button>
            </div>

            {classMemberships.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无班级成员记录，请先在上方将学生和老师加入对应班级。</p>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border bg-background">
                {classMemberships.map((m) => {
                  const cls = classes.find((c) => c.id === m.classId);
                  const usr = users.find((u) => u.id === m.userId);
                  const subj = m.subjectId ? subjects.find((s) => s.id === m.subjectId) : null;
                  return (
                    <div key={m.id} className="flex items-center justify-between px-3.5 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{cls?.name ?? m.classId}</span>
                        <span className="text-muted-foreground">·</span>
                        <span className="text-foreground">
                          {usr ? `${usr.displayName} (${usr.username})` : m.userId}
                        </span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          {m.memberRole === 'student' ? '学生' : m.memberRole === 'homeroom_teacher' ? '班主任' : '任课老师'}
                          {subj ? ` / ${subj.name}` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await workspaceAuthApi.removeClassMembership(m.id);
                            setBanner({ kind: 'ok', text: '已移出班级' });
                            await loadAll();
                          } catch (err) {
                            setBanner({ kind: 'err', text: err instanceof Error ? err.message : '移出失败' });
                          }
                        }}
                        className="rounded px-2 py-0.5 text-destructive hover:bg-destructive/10"
                      >
                        移出
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          </div>
        )}

        {/* ---------------- Teaching Links Tab ---------------- */}
        {tab === 'links' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateLink}
              className="rounded-xl border border-border bg-card p-5 grid grid-cols-1 md:grid-cols-4 gap-3"
            >
              <select
                required
                value={linkSubjectId}
                onChange={(e) => setLinkSubjectId(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择学科</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                required
                value={linkTeacherId}
                onChange={(e) => setLinkTeacherId(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择老师</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.displayName} ({t.username})
                  </option>
                ))}
              </select>
              <select
                required
                value={linkStudentId}
                onChange={(e) => setLinkStudentId(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择学生</option>
                {students.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.displayName} ({st.username})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="rounded-lg bg-primary hover:opacity-90 px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                建立师生关联
              </button>
            </form>

            <div className="rounded-xl border border-border bg-card overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-card text-muted-foreground text-xs">
                  <tr>
                    <th className="px-4 py-3">学科</th>
                    <th className="px-4 py-3">老师</th>
                    <th className="px-4 py-3">学生</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {links.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-3">{subjectMap.get(l.subjectId)?.name ?? l.subjectId}</td>
                      <td className="px-4 py-3">{userMap.get(l.teacherId)?.displayName ?? l.teacherId}</td>
                      <td className="px-4 py-3">{userMap.get(l.studentId)?.displayName ?? l.studentId}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-xs ${
                            l.status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {l.status === 'active' ? '有效' : '已解除'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {l.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeLink(l.id)}
                            className="px-2.5 py-1 rounded border border-red-500/40 text-destructive hover:bg-red-500/10 text-xs"
                          >
                            解除关联
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ---------------- LLM & Quotas Tab ---------------- */}
        {tab === 'llm' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-border bg-card p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-foreground">服务端模型服务商与 API Key 配置</h2>
                <p className="text-xs text-muted-foreground">
                  DeepSeek 等大模型凭据仅由校区管理员统一维护，老师与学生端已自动隐藏模型配置入口，无法查看或修改原始密钥。
                </p>
              </div>
              <button
                type="button"
                onClick={handleOpenSystemLlmSettings}
                className="rounded-lg bg-primary hover:opacity-90 px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                配置模型服务商与 API Key
              </button>
            </div>

            <div className="rounded-xl border border-border bg-card p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-foreground">题目集导入 OCR 入口配置</h2>
                <p className="text-xs text-muted-foreground">
                  选择题目集导入时优先使用的 OCR 入口：默认入口按设置中的 OCR 引擎优先级调度；选择百度 PaddleOCR-VL 时将优先使用百度智能云文档解析服务。
                </p>
              </div>
              <select
                aria-label="题目集导入 OCR 入口"
                value={examSheetOcrEntryMode}
                disabled={savingOcrEntryMode}
                onChange={(e) =>
                  void handleExamSheetOcrEntryModeChange(
                    e.target.value === 'baidu_paddleocr_vl' ? 'baidu_paddleocr_vl' : 'default',
                  )
                }
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground min-w-[220px]"
              >
                <option value="default">默认入口（按 OCR 引擎优先级）</option>
                <option value="baidu_paddleocr_vl">百度 PaddleOCR-VL</option>
              </select>
            </div>

            <form
              onSubmit={handleSaveQuota}
              className="rounded-xl border border-border bg-card p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-foreground">按账号配置 AI 用量限额</h2>
                <p className="text-xs text-muted-foreground mt-0.5">留空表示不限制；超额后仅限制 AI 调用，不影响录题、交作业、订正与分享。</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <select
                  required
                  value={quotaUserId}
                  onChange={(e) => void loadQuotaForUser(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">选择账号</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.displayName} ({u.username})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  placeholder="每日 Token 上限"
                  value={quotaDailyTokens}
                  onChange={(e) => setQuotaDailyTokens(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="number"
                  min={0}
                  placeholder="每月 Token 上限"
                  value={quotaMonthlyTokens}
                  onChange={(e) => setQuotaMonthlyTokens(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="number"
                  min={0}
                  placeholder="每日请求次数上限"
                  value={quotaDailyRequests}
                  onChange={(e) => setQuotaDailyRequests(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {currentQuota ? `上次更新：${currentQuota.updatedAt}` : '选择账号以查看或修改配额'}
                </span>
                <button
                  type="submit"
                  disabled={!quotaUserId}
                  className="rounded-lg bg-primary hover:opacity-90 disabled:opacity-50 px-4 py-2 text-sm font-medium text-primary-foreground"
                >
                  保存配额
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ---------------- Audit Tab ---------------- */}
        {tab === 'audit' && (
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-card text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">时间</th>
                  <th className="px-4 py-3">操作者</th>
                  <th className="px-4 py-3">动作</th>
                  <th className="px-4 py-3">对象</th>
                  <th className="px-4 py-3">结果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2.5 text-muted-foreground">{log.createdAt}</td>
                    <td className="px-4 py-2.5">
                      {log.actorId ? userMap.get(log.actorId)?.displayName ?? log.actorId : '系统'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-primary">{log.action}</td>
                    <td className="px-4 py-2.5 text-foreground/80">
                      {log.targetType}
                      {log.targetId ? `:${log.targetId}` : ''}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          log.result === 'success'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                            : 'bg-red-500/15 text-destructive'
                        }`}
                      >
                        {log.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
