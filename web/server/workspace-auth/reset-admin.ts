/**
 * CLI utility to create or reset the campus admin password in `workspace_auth.db`.
 *
 * Usage:
 *   npm run auth:reset-admin -- [newPassword] [username]
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateTempPassword, LocalIdentityProvider } from './provider.ts';
import { WorkspaceAuthStore } from './store.ts';

function resolveDefaultAppDataDir(): string {
  const explicit = process.env.DS_WEB_DATA_DIR || process.env.DS_APP_DATA_DIR;
  if (explicit && explicit.trim()) return resolve(explicit.trim());
  const home = homedir();
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'com.deepstudent.app');
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'com.deepstudent.app');
  }
  return join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'com.deepstudent.app');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const requestedPassword = args[0]?.trim() || generateTempPassword(12);
  const username = args[1]?.trim() || process.env.DS_ADMIN_USERNAME || 'admin';

  const appDataDir = resolveDefaultAppDataDir();
  const dbPath = join(appDataDir, 'workspace_auth.db');
  const store = new WorkspaceAuthStore(dbPath);
  const provider = new LocalIdentityProvider(store);

  try {
    const existing = store.getUserByUsername(username);
    if (!existing) {
      await provider.ensureBootstrapAdmin({ username, password: requestedPassword });
      process.stdout.write(
        `\n[workspace-auth] 已初始化管理员账号:\n` +
          `  数据库: ${dbPath}\n` +
          `  用户名: ${username}\n` +
          `  密  码: ${requestedPassword}\n\n`,
      );
      return;
    }

    await provider.resetPassword(existing.id, requestedPassword);
    // If the user explicitly supplied a password, allow direct login without forcing another change.
    if (args[0]?.trim()) {
      const updated = store.getUserById(existing.id)!;
      store.updateUserPasswordHash(existing.id, updated.passwordHash, false);
    }
    process.stdout.write(
      `\n[workspace-auth] 已重置管理员密码:\n` +
        `  数据库: ${dbPath}\n` +
        `  用户名: ${username}\n` +
        `  新密码: ${requestedPassword}\n` +
        `  首次改密: ${args[0]?.trim() ? '否（可直接登录）' : '是（登录后需修改）'}\n\n`,
    );
  } finally {
    store.close();
  }
}

main().catch((err) => {
  process.stderr.write(`[workspace-auth] 重置失败: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
