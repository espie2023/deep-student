export const PRESET_REVIEW_TAGS = [
  '待编辑',
  '待校对',
] as const;

const CUSTOM_TAGS_STORAGE_KEY = 'deepstudent.custom_review_tags';

export function loadCustomReviewTags(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TAGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function saveCustomReviewTag(tag: string): string[] {
  const clean = tag.trim();
  if (!clean) return loadCustomReviewTags();
  const presetSet = new Set<string>(PRESET_REVIEW_TAGS);
  const existing = loadCustomReviewTags();
  if (presetSet.has(clean) || existing.includes(clean)) return existing;
  const next = [...existing, clean];
  try {
    localStorage.setItem(CUSTOM_TAGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}
