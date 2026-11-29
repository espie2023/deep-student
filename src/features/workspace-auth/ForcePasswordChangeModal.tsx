import React, { useState } from 'react';
import { useWorkspaceAuthStore } from './authStore';

export const ForcePasswordChangeModal: React.FC = () => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const changePassword = useWorkspaceAuthStore((s) => s.changePassword);
  const logout = useWorkspaceAuthStore((s) => s.logout);
  const loading = useWorkspaceAuthStore((s) => s.loading);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('新密码长度至少为 8 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    try {
      await changePassword(oldPassword, newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改密码失败');
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-amber-500/30 bg-card p-8 shadow-2xl space-y-5"
      >
        <div className="space-y-1">
          <div className="text-xs font-medium text-amber-600 dark:text-amber-400">首次登录安全校验</div>
          <h1 className="text-xl font-semibold text-foreground">请修改初始密码</h1>
          <p className="text-sm text-muted-foreground">
            当前账号 <span className="text-foreground font-medium">{principal?.displayName}</span>（{principal?.username}）
            需修改临时密码后方可访问工作台数据。
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-foreground/80 mb-1">当前临时密码</label>
            <input
              type="password"
              required
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground/80 mb-1">新密码（至少 8 位）</label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground/80 mb-1">确认新密码</label>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={loading}
            className="flex-1 rounded-lg bg-primary hover:opacity-90 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-primary-foreground"
          >
            {loading ? '正在提交…' : '确认修改并进入'}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-lg border border-border hover:bg-muted px-4 py-2.5 text-sm text-foreground/80"
          >
            退出
          </button>
        </div>
      </form>
    </div>
  );
};
