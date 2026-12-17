import { it, expect } from 'vitest';
import {
  validate,
  totals,
  groups,
  markdown,
  type Draft,
  type Version,
} from '../../src/features/diagnosis/analysis.ts';
import { poster, html } from '../../src/features/diagnosis/report.ts';

const sample = () =>
  validate(
    {
      reported: 52,
      full: 100,
      rows: [
        [24, 18],
        [15, 6],
        [8, 4],
        [6, 6],
        [8, 7],
        [8, 4],
        [9, 0],
        [10, 2],
        [12, 4],
      ].map(([max, score], i) => ({
        max,
        score,
        id: String(i + 1),
        pages: [1,2,3,4,5,6,7,8,9],
        topic: '数学',
        answer: '</details><script>alert(1)</script>',
      })),
    },
    9,
  );
it('preserves 52 vs 51 until explicit total correction', () => {
  const a = sample();
  expect(totals(a)).toMatchObject({ diff: 1, base: 100, sum: 51, loss: 49 });
  a.confirmed = 52;
  expect(totals(a).diff).toBe(1);
  a.confirmed = 51;
  expect(totals(a).diff).toBe(0);
  expect(groups(a, 'topic')[0]!.lost).toBe(49);
});
it('does not count missing and invalid scores as zero', () => {
  const a = validate(
    {
      full: 100,
      rows: [
        { id: 1, max: 80, score: 64, pages: [1] },
        { id: 2, max: 20, score: 25, pages: [1] },
      ],
    },
    1,
  );
  expect(totals(a)).toMatchObject({ base: 80, sum: 64, coverage: '80.0%', rate: '80.0%' });
  expect(a.rows[1]!.score).toBeNull();
  expect(() => validate({ rows: [{ id: 1 }, { id: 1 }] }, 1)).toThrow();
  expect(() => validate({ mixed: true }, 1)).toThrow();
});
it('escapes student content and withholds percentages until reconciled', () => {
  const v = {
    a: sample(),
    title: '<math>',
    date: '2026-12-17',
    template: '失分分析与提分方案',
    teacher: '复核',
  } as Version;
  expect(html(v)).not.toContain('<script>alert');
  expect(poster(v)).not.toContain('占比≈');
  v.a.confirmed = 51;
  expect(poster(v)).toContain('占比≈100%');
  expect(markdown({ pages: [], history: [] } as unknown as Draft, v)).toContain('教师确认 51');
});

import Database from 'better-sqlite3';
import {
  initializeWorkspaceTeachingSchema,
  WORKSPACE_TEACHING_SCHEMA_SQL,
} from '../server/workspace-teaching/schema.ts';
it('keeps pre-diagnosis grants through repeated migration', () => {
  const db = new Database(':memory:');
  try {
    db.exec(WORKSPACE_TEACHING_SCHEMA_SQL.replace(", 'diagnosis'", ''));
    db.exec(
      "INSERT INTO resource_shares(id,school_id,resource_type,resource_id,resource_title,granter_id,share_level,created_at) VALUES('legacy','school','question','q','题库','teacher','school','today')",
    );
    initializeWorkspaceTeachingSchema(db);
    initializeWorkspaceTeachingSchema(db);
    expect(db.prepare('SELECT id,resource_title FROM resource_shares').all()).toEqual([
      { id: 'legacy', resource_title: '题库' },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

const choiceCard = () => ({
  rows: [...'BDACCBAC'].map((answer, i) => ({
    id: i + 1, pages: [1], answer, max: 3, source: 'AI判卷', score: i === 0 || i === 6 ? 0 : 3,
  })),
  markGroups: [{ ids: [1,2,3,4,5,6,7,8], wrong: [7,8], deduction: 6, page: 1, clear: true }],
});
it('uses marked items on the card even when AI has the same total with different mistakes', () => {
  const a = validate(choiceCard(), 1);
  expect(a.rows.map(r => r.score)).toEqual([3,3,3,3,3,3,0,0]);
  expect(a.rows.every(r => r.source === '原判（分组核对）')).toBe(true);
  expect(totals(a)).toMatchObject({ sum: 18, base: 24 });
});
it('does not guess missing marks from a deduction or rely on text-only images', () => {
  const card = choiceCard();
  expect(totals(validate(card, 1, false)).base).toBe(0);
  card.markGroups[0]!.wrong = [7];
  expect(totals(validate(card, 1)).base).toBe(0);
});
it('separates a teacher slash on an empty answer line from student writing', () => {
  const row = { id: 13, pages: [1], max: 3, score: 0, answerState: '空白', mark: '红色斜线' };
  expect(validate({ rows: [row] }, 1).rows[0]).toMatchObject({ answer: '未作答', score: 0 });
  expect(validate({ rows: [{ ...row, answer: '4' }] }, 1).rows[0]).toMatchObject({ answer: '未作答', score: null });
});
it('requires a referenced key without relabeling it as AI', () => {
  const row = { id: 1, max: 3, score: 3, pages: [1,2], key: 'B', source: '标准答案' };
  expect(validate({ rows: [row] }, 2).rows[0]).toMatchObject({ score: null, source: '判分依据待核对' });
  expect(validate({ rows: [{ ...row, keyPage: 2 }] }, 2).rows[0]?.source).toBe('标准答案（第 2 页）');
});

it('does not present candidate numbers or inferred judgments as card evidence', () => {
  const row = { id: 1, card: '1234567890', pages: [1], mark: '错', max: 3, score: 0 };
  expect(validate({ rows: [row] }, 1).rows[0]).toMatchObject({ card: '', mark: '未提供具体卷面标记' });
});
