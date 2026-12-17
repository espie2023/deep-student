import { it, expect } from 'vitest';
import {
  validate,
  totals,
  groups,
  markdown,
  restoreItemScoreFromMarks,
  reconcileLocalMarks,
  type Draft,
  type PageFacts,
  type Version,
} from '../../src/features/diagnosis/analysis.ts';
import { poster, html } from '../../src/features/diagnosis/report.ts';
import {
  diagnosisRequest,
  diagnosisUploadPages,
  diagnosisReadPageImage,
  diagnosisSwitchTemplate,
} from '../server/workspace-teaching/diagnosis.ts';
import { DiagnosisTaskManager, detectMixedStudents } from '../server/workspace-teaching/diagnosis-runner.ts';
import { WorkspaceTeachingStore } from '../server/workspace-teaching/store.ts';
import { DEFAULT_SCHOOL_ID } from '../server/workspace-auth/schema.ts';
import { WorkspaceAuthStore } from '../server/workspace-auth/store.ts';
import type { AuthPrincipal } from '../server/workspace-auth/types.ts';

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
  expect(
    validate({ mixed: true, rows: [{ id: 1, max: 10, score: 8, pages: [1] }] }, 1).issues.some((w) =>
      w.includes('不同学生'),
    ),
  ).toBe(true);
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


// =========================================================================
// V0.7 New Acceptance & Regression Tests (#26–#33)
// =========================================================================

it('V0.7 #29: restores deduction marks accurately and excludes 8-4=4 numerical coincidence', () => {
  // Max 8, deduction -4 => 4
  expect(
    restoreItemScoreFromMarks(8, [{ raw: '-4', color: '红', kind: 'deduction', value: 4, scope: 'question' }]),
  ).toMatchObject({ score: 4, source: '教师原判', issue: '' });

  // Max 8, deduction -3 => 5 (proves deduction semantics, not raw score)
  expect(
    restoreItemScoreFromMarks(8, [{ raw: '-3', color: '红', kind: 'deduction', value: 3, scope: 'question' }]),
  ).toMatchObject({ score: 5, source: '教师原判', issue: '' });

  // Max 10, two sub-question deductions -4 and -4 => 2
  expect(
    restoreItemScoreFromMarks(10, [
      { raw: '-4', color: '红', kind: 'deduction', value: 4, scope: 'subquestion', subLabel: '(2)' },
      { raw: '-4', color: '红', kind: 'deduction', value: 4, scope: 'subquestion', subLabel: '(3)' },
    ]),
  ).toMatchObject({ score: 2, source: '教师原判', issue: '' });

  // Conflicting deduction + positive score => unresolved
  expect(
    restoreItemScoreFromMarks(8, [
      { raw: '-3', kind: 'deduction', value: 3, scope: 'question' },
      { raw: '5', kind: 'score', value: 5, scope: 'question' },
    ]),
  ).toMatchObject({ score: null, source: '原判待核对' });
});

it('V0.7 #30: safeguards unmarked zones from being misgraded as all-correct while verifying marked zones', () => {
  const facts: PageFacts[] = [
    {
      page: 1,
      hash: 'h1',
      roleDetected: '答题卡',
      studentHint: '王杨淑雅',
      reportedTotal: 52,
      zones: [
        {
          name: '选择题',
          ids: ['1', '2', '3'],
          gradingStyle: 'only_wrong',
          wrongIds: ['3'],
          groupDeduction: 3,
          groupScore: null,
          page: 1,
          clear: true,
          evidence: '第3题划错，旁注-3',
        },
        {
          name: '未批改填空区',
          ids: ['4', '5'],
          gradingStyle: 'only_wrong',
          wrongIds: [],
          groupDeduction: null,
          groupScore: null,
          page: 1,
          clear: false,
          evidence: '',
        },
      ],
      items: [
        { id: '1', cardId: '1', type: '选择题', max: 3, stemSummary: '', studentAnswer: 'A', answerState: '已作答', marks: [], keyText: '', keyPage: null },
        { id: '2', cardId: '2', type: '选择题', max: 3, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [], keyText: '', keyPage: null },
        { id: '3', cardId: '3', type: '选择题', max: 3, stemSummary: '', studentAnswer: 'C', answerState: '已作答', marks: [{ raw: '红斜线', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
        { id: '4', cardId: '4', type: '填空题', max: 3, stemSummary: '', studentAnswer: '2x', answerState: '已作答', marks: [], keyText: '', keyPage: null },
        { id: '5', cardId: '5', type: '填空题', max: 3, stemSummary: '', studentAnswer: '5', answerState: '已作答', marks: [], keyText: '', keyPage: null },
      ],
      notes: '',
    },
  ];
  const res = reconcileLocalMarks(facts);
  expect(res.resolutions.get('1')).toMatchObject({ score: 3, locked: true, source: '原判（分组核对）' });
  expect(res.resolutions.get('3')).toMatchObject({ score: 0, locked: true, source: '原判（分组核对）' });
  // Unmarked items 4 & 5 MUST NOT be locked as full score!
  expect(res.resolutions.has('4')).toBe(false);
  expect(res.resolutions.has('5')).toBe(false);
});

it('V0.7 #5.4: allows clean partial grading to show share while withholding share on total discrepancy', () => {
  const cleanPartial = validate(
    {
      full: 100,
      rows: [
        { id: '1', max: 50, score: 40, pages: [1], topic: '代数' },
        { id: '2', max: 30, score: 20, pages: [1], topic: '几何' },
      ],
    },
    1,
  );
  const t = totals(cleanPartial);
  expect(t).toMatchObject({ complete: false, coverage: '80.0%', loss: 20, canShowShare: true });
  expect(poster({ a: cleanPartial, title: 'T', date: '2026-12-17', template: '失分分析与提分方案', teacher: '' } as Version)).toContain('占比≈50%');
});

it('V0.7 #26/#31/#32: background runner batches images once, caches zero-image reanalysis, switches template with 0 calls, and shares read-only page images', async () => {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const teacherA: AuthPrincipal = {
    userId: 't-a',
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'ta',
    displayName: '张老师',
    externalSub: null,
    status: 'active',
    mustChangePassword: false,
    roles: [{ id: 'ra1', roleId: 'role_teacher', code: 'teacher', name: '教师', scopeType: 'school', scopeId: DEFAULT_SCHOOL_ID }],
    scopes: ['qbank:item:manage:own'],
  };
  const teacherB: AuthPrincipal = {
    ...teacherA,
    userId: 't-b',
    username: 'tb',
    displayName: '李老师',
  };

  try {
    // 1. Create lightweight draft & upload 4 decoupled page images
    const fakeImg = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');
    const created = diagnosisRequest(teachingStore, teacherA, 'POST', new URL('http://local/api/teaching/diagnoses'), {
      title: '王杨淑雅 · 九年级数学 ｜ 期中',
      subjectId: 'math',
      subject: '数学',
      student: '王杨淑雅',
      grade: '九年级',
      exam: '期中',
      target: '85',
      template: '失分分析与提分方案',
      png: true,
      html: true,
      pages: [
        { hash: 'p1', name: '卷1', role: '试卷', rotation: 0 },
        { hash: 'p2', name: '卷2', role: '试卷', rotation: 0 },
        { hash: 'p3', name: '卡1', role: '答题卡', rotation: 0 },
        { hash: 'p4', name: '卡2', role: '答题卡', rotation: 0 },
      ],
      history: [],
    }) as { id: string; revision: number };

    diagnosisUploadPages(teachingStore, teacherA, created.id, [
      { hash: 'p1', image: fakeImg },
      { hash: 'p2', image: fakeImg },
      { hash: 'p3', image: fakeImg },
      { hash: 'p4', image: fakeImg },
    ]);

    // 2. Run background DiagnosisTaskManager with mocked host invoker
    const hostCalls: Array<{ action: string; imageCount: number }> = [];
    const manager = new DiagnosisTaskManager(teachingStore, async (_cmd, args) => {
      const parsed = JSON.parse((args as { content: string }).content) as {
        action: string;
        pages?: Array<{ page: number; hash: string; role: string }>;
        payload?: Record<string, unknown>;
      };
      hostCalls.push({ action: parsed.action, imageCount: parsed.pages?.length ?? 0 });
      if (parsed.action === 'extract_facts') {
        return JSON.stringify({
          requestId: 'req-vis',
          model: 'mock-vlm',
          durationMs: 12,
          imageCount: parsed.pages?.length ?? 0,
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          facts: {
            pages: (parsed.pages ?? []).map((pg) => ({
              page: pg.page,
              roleDetected: pg.role,
              studentHint: '王杨淑雅',
              reportedTotal: pg.page === 1 ? 52 : null,
              zones: [],
              items:
                pg.page === 3
                  ? [
                      {
                        id: '14',
                        cardId: '14',
                        type: '解答题',
                        max: 8,
                        stemSummary: '解方程',
                        studentAnswer: 'x=1',
                        answerState: '已作答',
                        marks: [{ raw: '-3', color: '红', kind: 'deduction', value: 3, scope: 'question' }],
                        keyText: '',
                        keyPage: null,
                      },
                    ]
                  : [],
              notes: '',
            })),
          },
        });
      }
      if (parsed.action === 'parse_revisions') {
        return JSON.stringify({
          requestId: 'req-parse',
          model: 'mock-text',
          durationMs: 8,
          imageCount: 0,
          usage: { totalTokens: 60 },
          result: { confirmTotal: 5, patches: [], alignments: [], issues: [] },
        });
      }
      return JSON.stringify({
        requestId: 'req-grade',
        model: 'mock-text',
        durationMs: 10,
        imageCount: 0,
        usage: { totalTokens: 200 },
        analysis: {
          full: 8,
          reported: 52,
          confirmed: null,
          issues: [],
          headline: '稳住基础计算',
          summary: '总体良好',
          rows: [
            {
              id: '14',
              card: '14',
              pages: [1, 2, 3, 4],
              type: '解答题',
              answer: 'x=1',
              key: 'x=1或2',
              mark: '红-3',
              source: 'AI判卷',
              max: 8,
              score: 3, // LLM tried to output 3, but local lock MUST enforce 8 - 3 = 5!
              topic: '一元二次方程',
              ability: '运算求解',
              cause: '思维卡顿',
              why: '漏根',
              issue: '',
              method: '检查判别式',
            },
          ],
          plans: [{ task: '方程专项', problem: '第14题漏根', goal: '每日5题', gain: '2-3分' }],
        },
      });
    });

    manager.start(created.id, teacherA, { action: 'diagnose' });
    // Wait until background job finishes
    for (let i = 0; i < 40 && manager.getJob(created.id)?.running; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(manager.getJob(created.id)?.stage).toBe('done');
    // 4 pages split into 2 small batches (2 exam pages + 2 card pages) => total 4 images, each page sent once!
    const firstVisCalls = hostCalls.filter((c) => c.action === 'extract_facts');
    expect(firstVisCalls.reduce((s, c) => s + c.imageCount, 0)).toBe(4);
    expect(firstVisCalls.every((c) => c.imageCount <= 3)).toBe(true);
    expect(hostCalls.some((c) => c.action === 'grade_and_diagnose' && c.imageCount === 0)).toBe(true);

    // Local deterministic lock MUST have enforced 8 - 3 = 5 over LLM's 3!
    const detail1 = diagnosisRequest(teachingStore, teacherA, 'GET', new URL(`http://local/api/teaching/diagnoses?id=${created.id}`), {}) as {
      body: Draft;
    };
    expect(detail1.body.history).toHaveLength(1);
    expect(detail1.body.history[0]!.a.rows[0]!.score).toBe(5);
    expect(detail1.body.history[0]!.a.rows[0]!.source).toBe('教师原判');

    // 3. Re-analyze with teacherPrompt => ZERO images sent!
    const callsBeforeReanalyze = hostCalls.length;
    manager.start(created.id, teacherA, {
      action: 'reanalyze',
      teacherPrompt: '确认总分5分',
    });
    for (let i = 0; i < 40 && manager.getJob(created.id)?.running; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const newCalls = hostCalls.slice(callsBeforeReanalyze);
    expect(newCalls.every((c) => c.imageCount === 0)).toBe(true);
    expect(newCalls.some((c) => c.action === 'extract_facts')).toBe(false);

    // 4. Switch template => ZERO model calls!
    const callsBeforeSwitch = hostCalls.length;
    const switched = diagnosisSwitchTemplate(teachingStore, teacherA, created.id, {
      template: '通用学情诊断',
    });
    expect(hostCalls.length).toBe(callsBeforeSwitch);
    expect(switched.body.template).toBe('通用学情诊断');

    // 5. Shared teacher gets read-only access to original page image (V0.7 Section 7)
    const sharerA: AuthPrincipal = {
      ...teacherA,
      scopes: [...teacherA.scopes, 'resource:share:school'],
    };
    teachingStore.createResourceShare(sharerA, {
      resourceType: 'diagnosis',
      resourceId: created.id,
      resourceTitle: '共享测试',
      shareLevel: 'school',
      permission: 'view',
    });
    const sharedDetail = diagnosisRequest(teachingStore, teacherB, 'GET', new URL(`http://local/api/teaching/diagnoses?id=${created.id}`), {}) as {
      mine: boolean;
      body: Draft;
    };
    expect(sharedDetail.mine).toBe(false);
    expect(sharedDetail.body.pages).toHaveLength(4);
    expect(sharedDetail.body.pages[0]!.imageUrl).toContain('/api/teaching/diagnoses/page');
    const pageImg = diagnosisReadPageImage(teachingStore, teacherB, created.id, 'p1');
    expect(pageImg.buffer.toString()).toBe('fake-jpeg-bytes');
  } finally {
    teachingStore.close();
    authStore.close();
  }
});


it('V0.7 regression: ignores parenthetical metadata, bleed-through notes, and 1-char handwriting variance in studentHint while catching genuinely mixed students', () => {
  const mk = (page: number, studentHint: string): PageFacts => ({
    page,
    hash: `h${page}`,
    roleDetected: '答题卡',
    studentHint,
    reportedTotal: null,
    zones: [],
    items: [],
    notes: '',
  });
  // Exact real-world case reported during live acceptance testing
  expect(
    detectMixedStudents([
      mk(1, '王树淑雅（学校：新华中学，班级：924，条码：1803010233）'),
      mk(2, '王树淑雅（左边缘透印残片可见“...树雅”）'),
      mk(3, '王杨淑雅'),
      mk(4, '左边缘透印残片可见“...树雅”'),
    ]),
  ).toEqual([]);

  // Genuine different student MUST still be detected
  expect(
    detectMixedStudents([
      mk(1, '王杨淑雅（学校：新华中学）'),
      mk(2, '林思琪（班级：924）'),
    ]),
  ).toEqual(['王杨淑雅（第 1 页）', '林思琪（第 2 页）']);
});


it('V0.7 regression: restores check-only full score on deduction exams and merges cross-page exam max with card only_wrong zone', () => {
  const examPage: PageFacts = {
    page: 1,
    hash: 'e1',
    roleDetected: '试卷',
    studentHint: '',
    reportedTotal: 52,
    zones: [
      {
        name: '选择题',
        ids: ['1.', '2.', '3.', '4.', '5.', '6.', '7.', '8.'],
        gradingStyle: 'unmarked',
        wrongIds: [],
        groupDeduction: null,
        groupScore: null,
        perItemMax: 3,
        zoneTotalMax: 24,
        page: 1,
        clear: false,
        evidence: '每小题3分',
      },
    ],
    items: [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        id: `${n}.`,
        cardId: '',
        type: '选择题',
        max: null,
        stemSummary: `题${n}`,
        studentAnswer: '',
        answerState: '缺失' as const,
        marks: [],
        keyText: '',
        keyPage: null,
      })),
      {
        id: '第15题',
        cardId: '',
        type: '解答题',
        max: 6,
        stemSummary: '作图与坐标',
        studentAnswer: '',
        answerState: '缺失',
        marks: [],
        keyText: '',
        keyPage: null,
      },
    ],
    notes: '',
  };

  const cardPage: PageFacts = {
    page: 7,
    hash: 'c1',
    roleDetected: '答题卡',
    studentHint: '王杨淑雅',
    reportedTotal: null,
    zones: [
      {
        name: '选择题',
        ids: ['1', '2', '3', '4', '5', '6', '7', '8'],
        // Even if VLM writes 'deduction' and clear=false, local reconciler verifies 2*3===6 mathematically!
        gradingStyle: 'deduction',
        wrongIds: ['7'],
        groupDeduction: 6,
        groupScore: null,
        page: 7,
        clear: false,
        evidence: '旁注-6',
      },
    ],
    items: [
      ...['B', 'D', 'A', 'C', 'C', 'B', 'A', 'C'].map((ans, idx) => ({
        id: String(idx + 1),
        cardId: String(idx + 1),
        type: '选择题',
        max: null,
        stemSummary: '',
        studentAnswer: ans,
        answerState: '已作答' as const,
        // Q8 has a red slash on the item itself even if omitted from zone.wrongIds
        marks: idx === 7 ? [{ raw: '红斜线', color: '红', kind: 'slash' as const, value: null, scope: 'question' as const }] : [],
        keyText: '',
        keyPage: null,
      })),
      {
        id: '15',
        cardId: '15',
        type: '解答题',
        max: 6,
        stemSummary: '',
        studentAnswer: 'Q(2a,-2b)',
        answerState: '已作答',
        marks: [
          { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', subLabel: '(1)' },
          { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', subLabel: '(2)' },
        ],
        keyText: '',
        keyPage: null,
      },
    ],
    notes: '',
  };

  const res = reconcileLocalMarks([examPage, cardPage]);
  // Q1–Q6 locked full score (3/3), Q7–Q8 locked 0/3 => 18/24!
  expect(res.resolutions.get('1')).toMatchObject({ score: 3, max: 3, locked: true, source: '原判（分组核对）' });
  expect(res.resolutions.get('7')).toMatchObject({ score: 0, max: 3, locked: true, source: '原判（分组核对）' });
  expect(res.resolutions.get('8')).toMatchObject({ score: 0, max: 3, locked: true, source: '原判（分组核对）' });
  // Q15 check-only on deduction-style exam => locked full score 6/6 as 教师原判 (NOT AI-graded)!
  expect(res.resolutions.get('15')).toMatchObject({ score: 6, max: 6, locked: true, source: '教师原判' });
});


it('V0.7 regression: isolates exam-sheet red-pen corrections from formal answer card grading and blocks check-only full score on partially blank or ambiguous questions', () => {
  const card1: PageFacts = {
    page: 1,
    hash: 'c1',
    roleDetected: '答题卡',
    studentHint: '王杨淑雅',
    reportedTotal: null,
    zones: [
      {
        name: '选择题',
        ids: ['1', '2', '3', '4', '5', '6', '7', '8'],
        gradingStyle: 'only_wrong',
        wrongIds: ['7', '8'],
        groupDeduction: 6,
        groupScore: null,
        perItemMax: 3,
        zoneTotalMax: 24,
        page: 1,
        clear: true,
        evidence: '右侧-6，7、8划错',
      },
      {
        name: '填空题',
        ids: ['9', '10', '11', '12', '13'],
        gradingStyle: 'only_wrong',
        wrongIds: ['9', '12', '13'],
        groupDeduction: 9,
        groupScore: null,
        perItemMax: 3,
        zoneTotalMax: 15,
        page: 1,
        clear: true,
        evidence: '右侧-9',
      },
    ],
    items: [
      ...['B', 'D', 'A', 'C', 'C', 'B', 'A', 'C'].map((ans, i) => ({
        id: String(i + 1),
        cardId: String(i + 1),
        type: '选择题',
        max: 3,
        stemSummary: '',
        studentAnswer: ans,
        answerState: '已作答' as const,
        marks: i >= 6 ? [{ raw: '红斜线', color: '红', kind: 'slash' as const, value: null, scope: 'question' as const }] : [],
        keyText: '',
        keyPage: null,
      })),
      { id: '9', cardId: '9', type: '填空题', max: 3, stemSummary: '', studentAnswer: '2/3', answerState: '已作答', marks: [{ raw: '红斜线', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      { id: '10', cardId: '10', type: '填空题', max: 3, stemSummary: '', studentAnswer: 'y=4x^2', answerState: '已作答', marks: [], keyText: '', keyPage: null },
      { id: '11', cardId: '11', type: '填空题', max: 3, stemSummary: '', studentAnswer: '(3,-1)', answerState: '已作答', marks: [], keyText: '', keyPage: null },
      { id: '12', cardId: '12', type: '填空题', max: 3, stemSummary: '', studentAnswer: '11/4 或 9/4', answerState: '已作答', marks: [{ raw: '红斜线', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      { id: '13', cardId: '13', type: '填空题', max: 3, stemSummary: '', studentAnswer: '', answerState: '空白', marks: [{ raw: '红斜线', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      {
        id: '20',
        cardId: '20',
        type: '解答题',
        max: 12,
        stemSummary: '',
        studentAnswer: '(1)证明过程 (2)只有印刷图形，没有写出文字或算式作答 (3)横线未填写',
        answerState: '已作答',
        marks: [
          { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', subLabel: '(1)' },
          { raw: '红色大勾状笔迹（形似“8”或大“✓”）', color: '红', kind: 'check', value: null, scope: 'question' },
        ],
        keyText: '',
        keyPage: null,
      },
    ],
    notes: '',
  };

  // Exam sheet with post-exam red-pen corrections on Q2, Q4, Q5 and Q13="5/4"
  const examSheet: PageFacts = {
    page: 4,
    hash: 'e4',
    roleDetected: '试卷',
    studentHint: '',
    reportedTotal: 52,
    zones: [],
    items: [
      { id: '2', cardId: '', type: '选择题', max: 3, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [{ raw: '/', color: '红', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      { id: '4', cardId: '', type: '选择题', max: 3, stemSummary: '', studentAnswer: '', answerState: '不清', marks: [{ raw: '/', color: '红', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      { id: '5', cardId: '', type: '选择题', max: 3, stemSummary: '', studentAnswer: 'C', answerState: '已作答', marks: [{ raw: '/', color: '红', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
      { id: '13', cardId: '', type: '填空题', max: 3, stemSummary: '', studentAnswer: '5/4', answerState: '已作答', marks: [{ raw: '5/4', color: '红', kind: 'other', value: null, scope: 'question' }], keyText: '', keyPage: null },
    ],
    notes: '',
  };

  const res = reconcileLocalMarks([card1, examSheet]);
  // Choice zone MUST NOT be contaminated by exam sheet slashes on Q2/Q4/Q5!
  expect(res.resolutions.get('1')).toMatchObject({ score: 3, locked: true, source: '原判（分组核对）' });
  expect(res.resolutions.get('2')).toMatchObject({ score: 3, locked: true, answer: 'D' });
  expect(res.resolutions.get('7')).toMatchObject({ score: 0, locked: true });
  expect(res.resolutions.get('8')).toMatchObject({ score: 0, locked: true });
  // Q13 MUST remain 未作答 (NOT overwritten by exam sheet red "5/4")!
  expect(res.resolutions.get('13')).toMatchObject({ score: 0, locked: true, answer: '未作答' });
  // Q20 has blank sub-questions & ambiguous "形似8" mark => MUST NOT be locked as 12/12!
  expect(res.resolutions.has('20')).toBe(false);
});
