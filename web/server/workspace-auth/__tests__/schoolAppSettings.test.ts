import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SCHOOL_DESKTOP_ICON_APP_IDS,
  DEFAULT_SCHOOL_HIDDEN_APP_IDS,
  WorkspaceAuthStore,
} from '../store.ts';
import { DEFAULT_SCHOOL_ID } from '../schema.ts';

describe('WorkspaceAuthStore school app settings', () => {
  const stores: WorkspaceAuthStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  function createStore(): WorkspaceAuthStore {
    const store = new WorkspaceAuthStore(':memory:');
    stores.push(store);
    return store;
  }

  it('returns code default hidden apps and default desktop icon apps before admin customization', () => {
    const store = createStore();
    const settings = store.getSchoolAppSettings(DEFAULT_SCHOOL_ID);

    expect(settings.schoolId).toBe(DEFAULT_SCHOOL_ID);
    expect(settings.hiddenAppIds).toEqual([
      'flashcards',
      'taskDashboard',
      'pluginWorkshop',
      'templates',
      'essay',
      'aiDashboard',
      'todo',
      'student-assignments',
    ]);
    expect(settings.defaultDesktopAppIds).toEqual([
      'handout-studio',
      'exam',
      'diagnosis',
    ]);
    expect(settings.hiddenAppIds).toEqual([...DEFAULT_SCHOOL_HIDDEN_APP_IDS]);
    expect(settings.defaultDesktopAppIds).toEqual([...DEFAULT_SCHOOL_DESKTOP_ICON_APP_IDS]);
    expect(settings.updatedAt).toBeNull();
  });

  it('persists admin updates and strips protected app IDs from hiddenAppIds', () => {
    const store = createStore();
    const saved = store.setSchoolAppSettings(
      DEFAULT_SCHOOL_ID,
      {
        hiddenAppIds: ['todo', 'settings', 'todo', 'essay'],
        defaultDesktopAppIds: ['handout-studio', 'exam', 'chat', 'exam'],
      },
      'admin_1',
    );

    expect(saved.hiddenAppIds).toEqual(['todo', 'essay']);
    expect(saved.defaultDesktopAppIds).toEqual(['handout-studio', 'exam', 'chat']);
    expect(saved.updatedBy).toBe('admin_1');
    expect(saved.updatedAt).toBeTruthy();

    const loaded = store.getSchoolAppSettings(DEFAULT_SCHOOL_ID);
    expect(loaded.hiddenAppIds).toEqual(['todo', 'essay']);
    expect(loaded.defaultDesktopAppIds).toEqual(['handout-studio', 'exam', 'chat']);
  });
});
