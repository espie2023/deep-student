/**
 * Universal Multi-Tenant Isolation Hook for Host IPC Commands.
 *
 * Enforces strict per-user ownership isolation across ALL DeepStudent objects
 * (translations, exams, notes, mindmaps, files, folders, essays, chat sessions,
 * chat groups, todos, flashcard decks, media) without altering upstream plugin schemas:
 *
 * 1. On CREATE / IMPORT / UPLOAD / DUPLICATE: records `(schoolId, entityId, ownerId)` in `resource_owners`.
 * 2. On LIST / SEARCH / TREE / RECENT / FAVORITE: filters results so "我的" ONLY contains
 *    objects owned by `principal.userId` (shared objects live in `/api/resources/shares/received`,
 *    never polluting "我的").
 * 3. On READ / OPEN: allows owner, or active share recipient for Class-A objects; blocks
 *    cross-user reads on unshared objects and ALL Class-C private objects (chat, essay, todo, memory).
 * 4. On UPDATE / DELETE / RENAME / MOVE / SEND: allows owner ONLY (shared objects are read-only).
 */
import type { CallPrincipal } from '../../../host/kernel/api.ts';
import type { CommandTenantHook } from '../../../host/kernel/commands.ts';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import type { WorkspaceTeachingStore } from './store.ts';

const SYSTEM_FOLDER_IDS = new Set([
  'root',
  'fld_root',
  'fld_inbox',
  'fld_desktop',
  'fld_memory',
  'memory',
  'desktop',
  'inbox',
  'trash',
]);

const SYSTEM_PATHS = new Set(['/', '/memory', '/desktop', '/inbox', '/trash']);

/** Commands whose responses represent user-owned entity lists/trees that must be filtered to `ownerId === principal.userId`. */
function isListOrSearchCommand(cmd: string): boolean {
  const c = cmd.toLowerCase();
  // Exclude system/config/metadata/model/skill/plugin listings
  if (
    c.startsWith('plugin:') ||
    c.startsWith('get_ocr_') ||
    c.startsWith('llm_') ||
    c.startsWith('api_') ||
    c.startsWith('vendor_') ||
    c.startsWith('model_') ||
    c.startsWith('skill') ||
    c.startsWith('mcp_') ||
    c.startsWith('workspace_list_agent_') ||
    c.startsWith('essay_grading_get_') ||
    c.startsWith('essay_grading_list_custom_') ||
    c.startsWith('qbank_list_questions') ||
    c.startsWith('qbank_get_') ||
    c.startsWith('chat_v2_list_messages') ||
    c.startsWith('chat_v2_get_messages')
  ) {
    return false;
  }
  return (
    c.includes('list') ||
    c.includes('search') ||
    c.includes('recent') ||
    c.includes('favorite') ||
    c.includes('tree') ||
    c.includes('trash') ||
    c === 'dstu_list' ||
    c === 'vfs_get_folder_contents' ||
    c === 'vfs_get_folder_tree' ||
    c === 'chat_v2_get_sessions' ||
    c === 'get_all_notes' ||
    c === 'get_all_decks' ||
    c === 'get_all_todos'
  );
}

/** Commands that create/import/upload/duplicate entities owned by `principal.userId`. */
function isCreateCommand(cmd: string): boolean {
  const c = cmd.toLowerCase();
  if (c.startsWith('plugin:') || c.startsWith('qbank_create_question')) return false;
  return (
    c.includes('create') ||
    c.includes('import') ||
    c.includes('upload') ||
    c.includes('duplicate') ||
    c.includes('copy') ||
    c === 'dstu_create' ||
    c === 'vfs_save_new_note' ||
    c === 'vfs_create_resource'
  );
}

/** Commands that mutate/delete a specific entity. */
function isWriteOrDeleteCommand(cmd: string): boolean {
  const c = cmd.toLowerCase();
  if (c.startsWith('plugin:') || isCreateCommand(c)) return false;
  return (
    c.includes('delete') ||
    c.includes('remove') ||
    c.includes('purge') ||
    c.includes('rename') ||
    c.includes('update') ||
    c.includes('save') ||
    c.includes('move') ||
    c.includes('send') ||
    c.includes('edit') ||
    c.includes('archive') ||
    c.includes('restore')
  );
}

/** Commands that read a specific entity by ID. */
function isReadByIdCommand(cmd: string): boolean {
  const c = cmd.toLowerCase();
  if (c.startsWith('plugin:') || isCreateCommand(c) || isListOrSearchCommand(c)) return false;
  return (
    c.includes('_get') ||
    c.startsWith('get_') ||
    c.includes('_read') ||
    c.includes('_load') ||
    c.includes('_open') ||
    c.includes('_export') ||
    c === 'dstu_get' ||
    c === 'qbank_list_questions' ||
    c === 'chat_v2_list_messages'
  );
}

function isPrivateDomainCommand(cmd: string): boolean {
  const c = cmd.toLowerCase();
  return (
    c.startsWith('chat_v2_') ||
    c.startsWith('essay_') ||
    c.startsWith('todo_') ||
    c.startsWith('pomodoro_') ||
    c.startsWith('memory_')
  );
}

function isSystemEntity(item: Record<string, unknown>): boolean {
  const id = typeof item.id === 'string' ? item.id : '';
  const path = typeof item.path === 'string' ? item.path : '';
  if (SYSTEM_FOLDER_IDS.has(id) || SYSTEM_PATHS.has(path)) return true;
  if (item.isSystem === true || item.is_system === true || item.is_system === 1) return true;
  if (item.isInbox === true || item.is_inbox === true || item.is_inbox === 1) return true;
  if (path.startsWith('/memory') || item.name === '记忆' || item.title === '记忆') return true;
  // Nested folder wrapper `{ folder: { id, name, isSystem } }`
  if (item.folder && typeof item.folder === 'object' && !Array.isArray(item.folder)) {
    return isSystemEntity(item.folder as Record<string, unknown>);
  }
  return false;
}

function extractEntityIdsFromItem(item: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const key of [
    'id',
    'resourceId',
    'resource_id',
    'docId',
    'doc_id',
    'sourceId',
    'source_id',
    'fileId',
    'file_id',
    'sessionId',
    'session_id',
    'deckId',
    'deck_id',
    'examId',
    'exam_id',
  ]) {
    const v = item[key];
    if (typeof v === 'string' && v.trim()) ids.push(v.trim());
  }
  if (item.folder && typeof item.folder === 'object' && !Array.isArray(item.folder)) {
    const f = item.folder as Record<string, unknown>;
    if (typeof f.id === 'string' && f.id.trim()) ids.push(f.id.trim());
  }
  if (item.node && typeof item.node === 'object' && !Array.isArray(item.node)) {
    const n = item.node as Record<string, unknown>;
    if (typeof n.id === 'string' && n.id.trim()) ids.push(n.id.trim());
  }
  if (item.item && typeof item.item === 'object' && !Array.isArray(item.item)) {
    const inner = item.item as Record<string, unknown>;
    if (typeof inner.id === 'string' && inner.id.trim()) ids.push(inner.id.trim());
  }
  return ids;
}

function extractTargetIdsFromArgs(args: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const key of [
    'id',
    'resourceId',
    'resource_id',
    'nodeId',
    'node_id',
    'sessionId',
    'session_id',
    'examId',
    'exam_id',
    'examSheetId',
    'sheetId',
    'noteId',
    'note_id',
    'mindmapId',
    'mindmap_id',
    'translationId',
    'translation_id',
    'essayId',
    'essay_id',
    'fileId',
    'file_id',
    'folderId',
    'folder_id',
    'todoId',
    'todo_id',
    'deckId',
    'deck_id',
    'mediaId',
    'media_id',
  ]) {
    const v = args[key];
    if (typeof v === 'string' && v.trim() && !SYSTEM_FOLDER_IDS.has(v.trim())) {
      ids.push(v.trim());
    }
  }
  return [...new Set(ids)];
}

function collectIdsFromValue(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const el of value) collectIdsFromValue(el, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const id of extractEntityIdsFromItem(obj)) {
      if (!SYSTEM_FOLDER_IDS.has(id)) out.add(id);
    }
    for (const key of ['items', 'nodes', 'folders', 'resources', 'sessions', 'groups', 'results', 'children', 'decks', 'tasks', 'lists', 'files', 'data']) {
      if (key in obj) collectIdsFromValue(obj[key], out, depth + 1);
    }
  }
}

function inferEntityTypeFromCmd(cmd: string): string {
  const c = cmd.toLowerCase();
  if (c.includes('translation')) return 'translation';
  if (c.includes('exam') || c.includes('qbank')) return 'exam';
  if (c.includes('mindmap')) return 'mindmap';
  if (c.includes('note')) return 'note';
  if (c.includes('essay')) return 'essay';
  if (c.includes('chat')) return 'chat_session';
  if (c.includes('todo')) return 'todo';
  if (c.includes('deck') || c.includes('anki')) return 'deck';
  if (c.includes('media')) return 'media';
  if (c.includes('folder')) return 'folder';
  return 'resource';
}

export function createTenantIsolationHook(teachingStore: WorkspaceTeachingStore): CommandTenantHook {
  return {
    beforeInvoke(cmd, args, principal) {
      if (cmd === 'qbank_diagnosis' && !principal.scopes.includes('qbank:item:manage:own') && !principal.scopes.includes('admin:org:manage')) {
        return { allowed: false, reason: '仅教师可使用学情诊断' };
      }
      const authPrincipal = principal as unknown as AuthPrincipal;
      const targetIds = extractTargetIdsFromArgs(args);
      if (targetIds.length === 0) return { allowed: true };

      const ownerMap = teachingStore.getResourceOwnerMap(principal.schoolId, targetIds);
      const isCopyOrDuplicate = cmd.toLowerCase().includes('copy') || cmd.toLowerCase().includes('duplicate');
      const isWrite = isWriteOrDeleteCommand(cmd);
      const isRead = isReadByIdCommand(cmd) || isCopyOrDuplicate;
      const isPrivate = isPrivateDomainCommand(cmd);

      for (const id of targetIds) {
        const ownerId = ownerMap.get(id);
        if (!ownerId || ownerId === principal.userId) continue;

        // Owner exists and is someone else!
        if (isWrite && !isCopyOrDuplicate) {
          return {
            allowed: false,
            reason: 'Forbidden: 仅资源拥有者可修改或删除该对象（共享资源仅支持只读查看或复制到我的）',
          };
        }
        if (isRead) {
          if (isPrivate) {
            return {
              allowed: false,
              reason: 'Forbidden: 无权访问他人的私有数据',
            };
          }
          if (!teachingStore.hasActiveShareAccessById(authPrincipal, id)) {
            return {
              allowed: false,
              reason: 'Forbidden: 无权访问未共享给你的资源',
            };
          }
        }
      }
      return { allowed: true };
    },

    afterInvoke(cmd, args, principal, value) {
      if (value === null || value === undefined) return value;

      // 1. On CREATE/IMPORT/UPLOAD/DUPLICATE -> claim ownership of all returned entity IDs
      if (isCreateCommand(cmd)) {
        const createdIds = new Set<string>();
        // Exclude parent folderId from being overwritten as newly created
        const parentFolderId = typeof args.folderId === 'string' ? args.folderId : typeof args.parentId === 'string' ? args.parentId : null;
        if (typeof value === 'string' && value.trim() && !SYSTEM_FOLDER_IDS.has(value.trim())) {
          createdIds.add(value.trim());
        } else {
          collectIdsFromValue(value, createdIds);
        }
        if (parentFolderId) createdIds.delete(parentFolderId);
        const entityType = inferEntityTypeFromCmd(cmd);
        for (const id of createdIds) {
          teachingStore.claimResourceOwnership(principal.schoolId, id, entityType, principal.userId);
        }
        return value;
      }

      // 2. On LIST/SEARCH/TREE/RECENT -> filter strictly to items owned by `principal.userId`
      if (isListOrSearchCommand(cmd)) {
        const allIds = new Set<string>();
        collectIdsFromValue(value, allIds);
        const ownerMap = teachingStore.getResourceOwnerMap(principal.schoolId, [...allIds]);
        const isAdmin = principal.scopes.includes('admin:org:manage') || principal.scopes.includes('resource:share:manage:all');

        const isItemOwnedByMe = (item: unknown): boolean => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
          const obj = item as Record<string, unknown>;
          if (isSystemEntity(obj)) return true;
          const ids = extractEntityIdsFromItem(obj);
          if (ids.length === 0) return true;
          for (const id of ids) {
            const owner = ownerMap.get(id);
            if (owner) {
              return owner === principal.userId;
            }
          }
          // Unowned legacy items (created before multi-user isolation):
          // Only campus_admin can see unowned legacy items; teachers & students strictly see their own items!
          return isAdmin;
        };

        const filterRecursive = (node: unknown, depth = 0): unknown => {
          if (depth > 5 || node === null || node === undefined) return node;
          if (Array.isArray(node)) {
            return node
              .filter((el) => isItemOwnedByMe(el))
              .map((el) => {
                if (el && typeof el === 'object' && !Array.isArray(el)) {
                  const obj = el as Record<string, unknown>;
                  if (Array.isArray(obj.children)) {
                    return { ...obj, children: filterRecursive(obj.children, depth + 1) };
                  }
                }
                return el;
              });
          }
          if (typeof node === 'object') {
            const obj = node as Record<string, unknown>;
            let changed = false;
            const copy: Record<string, unknown> = { ...obj };
            for (const key of ['items', 'nodes', 'folders', 'resources', 'sessions', 'groups', 'results', 'children', 'decks', 'tasks', 'lists', 'files']) {
              if (Array.isArray(obj[key])) {
                const filtered = filterRecursive(obj[key], depth + 1) as unknown[];
                copy[key] = filtered;
                changed = true;
                if (key === 'items' && typeof copy.total === 'number') {
                  copy.total = filtered.length;
                }
              }
            }
            return changed ? copy : node;
          }
          return node;
        };

        return filterRecursive(value);
      }

      return value;
    },
  };
}
