const classificationFields = ['学科', '年级', '知识点'] as const;
const classificationPattern = /^(学科|年级|知识点)\s*[:：]\s*(.*)$/u;
const pending = '待分类';

/** Keep ordinary tags and make every classification field searchable. */
export function completeClassificationTags(tags: string[]): string[] {
  const ordinary = new Set<string>();
  const values = new Map<string, Set<string>>();
  for (const tag of tags) {
    const trimmed = tag.trim();
    const match = classificationPattern.exec(trimmed);
    if (!match) {
      if (trimmed) ordinary.add(trimmed);
      continue;
    }
    const [, field, value] = match;
    if (!field || value === undefined) continue;
    const clean = value.trim();
    if (!clean || /^(待分类|未知|不确定|未分类|无)$/u.test(clean)) continue;
    const collected = values.get(field) ?? new Set<string>();
    if (field === '知识点' || collected.size === 0) collected.add(clean);
    values.set(field, collected);
  }
  for (const field of classificationFields) {
    for (const value of values.get(field) ?? [pending]) ordinary.add(`${field}：${value}`);
  }
  return [...ordinary];
}
