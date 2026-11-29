import React, { useState } from 'react';
import { useWorkspaceAuthStore } from './authStore';

export const LoginPage: React.FC = () => {
  const login = useWorkspaceAuthStore((s) => s.login);
  const loading = useWorkspaceAuthStore((s) => s.loading);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await login(username.trim(), password);
      // Reload once after login so WebSocket reconnects with the fresh HttpOnly session cookie.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请检查用户名与密码');
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-border bg-card p-8 shadow-2xl space-y-5"
      >
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-xs text-emerald-400 font-medium">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            DeepStudent 师生工作台
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">账号登录</h1>
          <p className="text-sm text-muted-foreground">使用校区管理员分配的账号与密码登录对应工作台</p>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="ds-login-username" className="block text-xs font-medium text-foreground/80 mb-1.5">
              用户名
            </label>
            <input
              id="ds-login-username"
              type="text"
              autoComplete="username"
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="请输入用户名"
              className="w-full rounded-lg border border-border bg-background px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="ds-login-password" className="block text-xs font-medium text-foreground/80 mb-1.5">
              密码
            </label>
            <input
              id="ds-login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入密码"
              className="w-full rounded-lg border border-border bg-background px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-primary hover:opacity-90 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-primary-foreground transition-colors"
        >
          {loading ? '正在登录…' : '登录'}
        </button>

        <p className="text-xs text-muted-foreground text-center">
          忘记密码或需要开通账号，请联系校区管理员
        </p>
      </form>
    </div>
  );
};
