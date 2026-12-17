import { it, expect } from 'vitest';
import {
  validate,
  totals,
  groups,
  markdown,
  restoreItemScoreFromMarks,
  reconcileLocalMarks,
  guessRoleFromFileName,
  needsTeacherReview,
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
import {
  createDiagnosisFolder,
  deleteDiagnosisFolder,
  listDiagnosisWorkspace,
  listSharedDiagnosisFolderContents,
  moveDiagnosisToFolder,
  updateDiagnosisFolder,
} from '../server/workspace-teaching/diagnosis-folders.ts';
import { DiagnosisTaskManager, detectMixedStudents } from '../server/workspace-teaching/diagnosis-runner.ts';
import { WorkspaceTeachingStore } from '../server/workspace-teaching/store.ts';
import { DEFAULT_SCHOOL_ID } from '../server/workspace-auth/schema.ts';
import { WorkspaceAuthStore } from '../server/workspace-auth/store.ts';
import { LocalIdentityProvider } from '../server/workspace-auth/provider.ts';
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

    // 4. Regenerate report with updated student/exam/target/template => ZERO model calls!
    const callsBeforeSwitch = hostCalls.length;
    const switched = diagnosisSwitchTemplate(teachingStore, teacherA, created.id, {
      student: '林思琪',
      grade: '九上',
      exam: '第一学期期中考试',
      target: '80-85',
      template: '失分分析与提分方案',
    });
    expect(hostCalls.length).toBe(callsBeforeSwitch);
    expect(switched.body.template).toBe('失分分析与提分方案');
    expect(switched.body.title).toBe('林思琪 · 九上数学 ｜ 第一学期期中考试');
    expect(switched.body.history.at(-1)!.title).toBe('林思琪 · 九上数学 ｜ 第一学期期中考试');
    expect(switched.body.history.at(-1)!.target).toBe('80-85');
    expect(switched.body.history.at(-1)!.log).toContain('林思琪');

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

it('renders clean template-matched HTML & PNG reports without disclaimers, hides unset stage target, and collapses per-question diagnosis by default', () => {
  const a = sample();
  a.headline = '稳住基础选择与作图，突破函数与几何综合题';
  a.summary =
    '本卷已锁定得分合计51分（卷面报告52分），具备一定基础计算能力，但在二次函数应用与相似证明上失分较多。';
  a.plans = [
    {
      task: '二次函数实际应用专项',
      tag: '易转化分数',
      problem: '第18题失分较多，列式建模不稳',
      method: '按“设变量—列解析式—求最值—检验”四步做专项',
      goal: '能独立完成常见利润与面积最值建模',
      gain: '预计可追回8–13分',
    },
  ];
  const baseVer: Version = {
    a,
    title: '王杨淑雅 · 九上数学 ｜ 期中考试',
    date: '2026-12-17T10:00:00Z',
    template: '通用学情诊断',
    target: '',
    teacher: '',
    model: 'mock',
    visual: true,
    png: true,
    html: true,
    log: '',
  };

  const outHtml = html(baseVer);
  const outSvg = poster(baseVer);

  for (const out of [outHtml, outSvg]) {
    const plain = out.replace(/<[^>]+>/g, '');
    expect(out).toContain('学情报告');
    expect(out).toContain('数学成绩');
    expect(plain).toContain('稳住基础选择与作图，突破函数与几何综合题');
    expect(plain).toContain('具备一定基础计算能力，但在二次函数应用与相似证明上失分较多。');
    expect(out).toContain('重点突破方向');
    expect(out).toContain('提分方案');
    expect(out).toContain('+8~13 分');

    // Unset target must be hidden
    expect(out).not.toContain('阶段目标');
    // Zero disclaimers or redundant template labels
    expect(out).not.toContain('存在待核对事项');
    expect(out).not.toContain('通用学情诊断');
    expect(out).not.toContain('待核对');
    expect(out).not.toContain('待设定');
    expect(out).not.toContain('点击图表筛选');
    expect(out).not.toContain('存在待核对分差或冲突');
    expect(out).not.toContain('AI 判卷涉及');
    expect(out).not.toContain('下列统计仅包含暂可计分的题目');
    expect(out).not.toContain('本卷已锁定得分合计');
  }

  // Per-question diagnosis collapsed by default (no open attribute) and no <aside> warning list
  expect(outHtml).toContain('<details class="q-section" id="q-diagnosis">');
  expect(outHtml).not.toContain('<details class="q-section" id="q-diagnosis" open');
  expect(outHtml).not.toContain('<aside>');

  // When target IS set, 阶段目标 card renders cleanly
  const withTarget = { ...baseVer, target: '70-75' };
  expect(html(withTarget)).toContain('阶段目标');
  expect(html(withTarget)).toContain('70-75 分');
  expect(poster(withTarget)).toContain('阶段目标');
  expect(poster(withTarget)).toContain('70-75 分');
});

it('defers mixed PDF filenames to auto-detection and isolates exam sheets from blue-pen answer cards', () => {
  expect(guessRoleFromFileName('历史试卷及答题卡.pdf')).toBe('自动识别');
  expect(guessRoleFromFileName('物理答题卡.pdf')).toBe('答题卡');
  expect(guessRoleFromFileName('物理试卷.pdf')).toBe('试卷');
  expect(guessRoleFromFileName('数学参考答案.pdf')).toBe('答案与批改');

  // Even if legacy cache labeled exam pages as 答题卡, notes identifying 学科问卷 isolate them from formal answer cards
  const historyFacts: PageFacts[] = [
    {
      page: 1,
      hash: 'h1',
      roleDetected: '答题卡',
      studentHint: '',
      reportedTotal: null,
      zones: [{ name: '选择题', ids: ['1', '2'], gradingStyle: 'unmarked', wrongIds: [], groupDeduction: null, groupScore: null, perItemMax: 2, zoneTotalMax: 4, page: 1, clear: false, evidence: '' }],
      items: [
        { id: '1', cardId: '', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'A', answerState: '已作答', marks: [{ raw: '红斜线', color: '红', kind: 'slash', value: null, scope: 'question' }], keyText: '', keyPage: null },
        { id: '2', cardId: '', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'C', answerState: '已作答', marks: [], keyText: '', keyPage: null },
      ],
      notes: '本页为九年级历史学科问卷第1页（共4页）。',
    },
    {
      page: 2,
      hash: 'h2',
      roleDetected: '答题卡',
      studentHint: '学生2',
      reportedTotal: null,
      zones: [{ name: '选择题', ids: ['1', '2'], gradingStyle: 'mixed', wrongIds: [], groupDeduction: null, groupScore: null, perItemMax: null, zoneTotalMax: null, page: 2, clear: false, evidence: '题号左侧蓝笔裸数字（无正负号）' }],
      items: [
        { id: '1', cardId: '1', type: '选择题', max: null, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [{ raw: '2', color: '蓝', kind: 'other', value: 2, scope: 'question' }], keyText: '', keyPage: null },
        { id: '2', cardId: '2', type: '选择题', max: null, stemSummary: '', studentAnswer: 'A', answerState: '已作答', marks: [{ raw: '0', color: '蓝', kind: 'other', value: 0, scope: 'question' }], keyText: '', keyPage: null },
        {
          id: '18',
          cardId: '18',
          type: '解答题',
          max: 18,
          stemSummary: '',
          studentAnswer: '(1)...(2)...(3)...',
          answerState: '已作答',
          marks: [
            { raw: '5', color: '蓝', kind: 'other', value: 5, scope: 'subquestion', subLabel: '(1)' },
            { raw: '3', color: '蓝', kind: 'other', value: 3, scope: 'subquestion', subLabel: '(2)' },
            { raw: '6', color: '蓝', kind: 'other', value: 6, scope: 'subquestion', subLabel: '(3)' },
          ],
          keyText: '',
          keyPage: null,
        },
      ],
      notes: '本页为第2页答题卡。',
    },
  ];
  // Round 1: bare unexplained numbers (kind='other') must NOT be hardcoded/auto-locked as scores or deductions
  const round1 = reconcileLocalMarks(historyFacts);
  expect(round1.resolutions.has('1')).toBe(false);
  expect(round1.resolutions.has('18')).toBe(false);

  // Round 2: after teacher explains "答题卡序号附近数字为得分", Stage-2 patches lock scores cleanly with 0 issues
  const round2 = reconcileLocalMarks(historyFacts, [
    { id: '1', score: 2, markMeaning: '题号左侧蓝笔得分 2', source: '教师补充说明', note: '按教师说明，数字为得分' },
    { id: '2', score: 0, markMeaning: '题号左侧蓝笔得分 0', source: '教师补充说明', note: '按教师说明，数字为得分' },
    { id: '18', score: 14, markMeaning: '各小问左侧蓝笔得分 5+3+6=14', source: '教师补充说明', note: '按教师说明，数字为得分' },
  ]);
  expect(round2.resolutions.get('1')).toMatchObject({ answer: 'B', max: 2, score: 2, locked: true, source: '教师补充说明', issue: '' });
  expect(round2.resolutions.get('2')).toMatchObject({ answer: 'A', max: 2, score: 0, locked: true, source: '教师补充说明', issue: '' });
  expect(round2.resolutions.get('18')).toMatchObject({ max: 18, score: 14, locked: true, source: '教师补充说明', issue: '' });
});

it('merges cross-column continuation sub-questions (6)-(8) into Q14 without overwriting Q6-Q8', () => {
  const physicsFacts: PageFacts[] = [
    {
      page: 1,
      hash: 'p1',
      roleDetected: '答题卡',
      studentHint: '学生1',
      reportedTotal: 45,
      zones: [],
      items: [
        { id: '6', cardId: '6', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'A', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'question' }], keyText: '', keyPage: null },
        { id: '7', cardId: '7', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'D', answerState: '已作答', marks: [{ raw: '红涂A', color: '红', kind: 'cross', value: null, scope: 'question' }], keyText: '', keyPage: null },
        { id: '8', cardId: '8', type: '填空题', max: 2, stemSummary: '', studentAnswer: '扩散；引力', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', subLabel: '第1空' }], keyText: '', keyPage: null },
      ],
      notes: '',
    },
    {
      page: 2,
      hash: 'p2',
      roleDetected: '答题卡',
      studentHint: '',
      reportedTotal: null,
      zones: [
        { name: '缺主项延续小问(6)-(8)', ids: ['6', '7', '8'], gradingStyle: 'mixed', wrongIds: [], groupDeduction: null, groupScore: null, page: 2, clear: false, evidence: '' },
      ],
      items: [
        { id: '14', cardId: '14', type: '实验题', max: 9, stemSummary: '', studentAnswer: '(1)调零；(5)B', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', subLabel: '(1)' }], keyText: '', keyPage: null },
        { id: '6', cardId: '', type: '实验题', max: null, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'question', subLabel: '(6)' }], keyText: '', keyPage: null },
        { id: '7', cardId: '', type: '实验题', max: null, stemSummary: '', studentAnswer: '①Z；②反比', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'question', subLabel: '(7)' }], keyText: '', keyPage: null },
        { id: '8', cardId: '', type: '实验题', max: null, stemSummary: '', studentAnswer: '20Ω 2A；40Ω 1A', answerState: '已作答', marks: [{ raw: '-1', color: '红', kind: 'deduction', value: 1, scope: 'question', subLabel: '(8)' }], keyText: '', keyPage: null },
      ],
      notes: '',
    },
  ];
  const res = reconcileLocalMarks(physicsFacts);
  // Q8 from page 1 MUST remain "扩散；引力" (full 2/2) and NOT be overwritten by 14(8)'s "-1"!
  expect(res.resolutions.get('8')).toMatchObject({ answer: '扩散；引力', score: 2, max: 2, locked: true });
  // Q14 MUST absorb (6)(7)(8) and deduct 1 => 8/9!
  expect(res.resolutions.get('14')).toMatchObject({ score: 8, max: 9, locked: true });
  expect(res.resolutions.get('14')?.answer).toContain('(6)B');
  expect(res.resolutions.get('14')?.answer).toContain('(8)20Ω 2A；40Ω 1A');
});

it('preserves prior revised answers on partial V3 inlineEdits, guards non-100 full score, and supports targeted visual reextractPages', async () => {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const teacher: AuthPrincipal = {
    userId: 't-phys',
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'tphys',
    displayName: '物理老师',
    externalSub: null,
    status: 'active',
    mustChangePassword: false,
    roles: [{ id: 'rp1', roleId: 'role_teacher', code: 'teacher', name: '教师', scopeType: 'school', scopeId: DEFAULT_SCHOOL_ID }],
    scopes: ['qbank:item:manage:own'],
  };

  try {
    const fakeImg = 'data:image/jpeg;base64,' + Buffer.from('img').toString('base64');
    const created = diagnosisRequest(teachingStore, teacher, 'POST', new URL('http://local/api/teaching/diagnoses'), {
      title: '学生1 · 初三物理 ｜ 期中考试',
      subjectId: 'physics',
      subject: '物理',
      student: '学生1',
      grade: '初三',
      exam: '期中考试',
      target: '',
      template: '失分分析与提分方案',
      png: true,
      html: true,
      pages: [
        { hash: 'a1', name: '物理试卷及答题卡.pdf · 第 1 页', role: '答题卡', rotation: 0 },
        { hash: 'a2', name: '物理试卷及答题卡.pdf · 第 2 页', role: '答题卡', rotation: 0 },
      ],
      history: [],
    }) as { id: string };
    diagnosisUploadPages(teachingStore, teacher, created.id, [
      { hash: 'a1', image: fakeImg },
      { hash: 'a2', image: fakeImg },
    ]);

    const extractCalls: Array<{ pages: number[]; hint?: string }> = [];
    let gradeCall = 0;
    const manager = new DiagnosisTaskManager(teachingStore, async (_cmd, args) => {
      const parsed = JSON.parse((args as { content: string }).content) as {
        action: string;
        teacherVisualHint?: string;
        pages?: Array<{ page: number; role: string }>;
        payload?: Record<string, unknown>;
      };
      if (parsed.action === 'extract_facts') {
        extractCalls.push({
          pages: (parsed.pages ?? []).map((p) => p.page),
          hint: parsed.teacherVisualHint,
        });
        return JSON.stringify({
          requestId: 'vis-' + extractCalls.length,
          model: 'mock-vlm',
          durationMs: 5,
          imageCount: parsed.pages?.length ?? 0,
          facts: {
            pages: (parsed.pages ?? []).map((pg) =>
              pg.page === 1
                ? {
                    page: 1,
                    roleDetected: '试卷',
                    studentHint: '',
                    reportedTotal: null,
                    zones: [],
                    items: [{ id: '6', cardId: '', type: '选择题', max: 20, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [], keyText: '', keyPage: null }],
                    notes: '试卷页',
                  }
                : {
                    page: 2,
                    roleDetected: '答题卡',
                    studentHint: '学生1',
                    reportedTotal: 45,
                    zones: [],
                    items: [
                      {
                        id: '6',
                        cardId: '6',
                        type: '选择题',
                        max: 20,
                        stemSummary: '',
                        studentAnswer: parsed.teacherVisualHint ? 'A' : 'C',
                        answerState: '已作答',
                        marks: parsed.teacherVisualHint
                          ? [{ raw: '20', color: '蓝', kind: 'score', value: 20, scope: 'question' }]
                          : [],
                        keyText: '',
                        keyPage: null,
                      },
                      {
                        id: '14',
                        cardId: '14',
                        type: '实验题',
                        max: 50,
                        stemSummary: '',
                        studentAnswer: '解答',
                        answerState: '已作答',
                        marks: [{ raw: '25', color: '蓝', kind: 'score', value: 25, scope: 'question' }],
                        keyText: '',
                        keyPage: null,
                      },
                    ],
                    notes: '答题卡页',
                  },
            ),
          },
        });
      }
      if (parsed.action === 'parse_revisions') {
        return JSON.stringify({
          requestId: 'parse-1',
          model: 'mock-text',
          durationMs: 5,
          imageCount: 0,
          result: {
            confirmTotal: null,
            patches: [],
            alignments: [],
            reextractPages: [2],
            reextractReason: '答题卡第2页未提取到题号旁蓝色得分',
            issues: [],
          },
        });
      }
      gradeCall += 1;
      return JSON.stringify({
        requestId: 'grade-' + gradeCall,
        model: 'mock-text',
        durationMs: 5,
        imageCount: 0,
        analysis: {
          full: gradeCall === 3 ? 100 : 70, // Simulate V3 LLM mistakenly returning default 100 on a 70-point exam
          reported: 45,
          confirmed: null,
          issues: [],
          headline: '稳住基础',
          summary: '总体稳定',
          rows: [
            { id: '6', card: '6', pages: [1, 2], type: '选择题', answer: 'C', key: 'A', mark: '', source: 'AI自动判卷', max: 20, score: 0, topic: '电学', ability: '理解', cause: '', why: '', issue: '', method: '' },
            { id: '14', card: '14', pages: [1, 2], type: '实验题', answer: '解答', key: '', mark: '25', source: '教师原判', max: 50, score: 25, topic: '实验', ability: '探究', cause: '', why: '', issue: '', method: '' },
          ],
          plans: [],
        },
      });
    });

    const waitDone = async () => {
      for (let i = 0; i < 60 && manager.getJob(created.id)?.running; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(manager.getJob(created.id)?.stage).toBe('done');
    };

    // V1: mixed PDF filename must NOT override VLM's roleDetected='试卷' on page 1
    manager.start(created.id, teacher, { action: 'diagnose' });
    await waitDone();
    expect(extractCalls.length).toBe(2);

    // V2: teacher gives visual grading convention -> targeted reextract of ONLY page 2 with teacherVisualHint!
    manager.start(created.id, teacher, {
      action: 'reanalyze',
      teacherPrompt: '答题卡序号附近数字为得分',
      inlineEdits: [{ id: '6', answer: 'A', score: 20, confirmOk: true }],
    });
    await waitDone();
    expect(extractCalls).toHaveLength(3);
    expect(extractCalls[2]).toEqual({ pages: [2], hint: '答题卡序号附近数字为得分' });

    // V3: teacher sends partial inlineEdit (confirmOk only, NO answer field) and LLM hallucinates full=100
    manager.start(created.id, teacher, {
      action: 'reanalyze',
      inlineEdits: [{ id: '6', score: 20, confirmOk: true }],
    });
    await waitDone();
    // No extra image sent on V3!
    expect(extractCalls).toHaveLength(3);

    const finalRec = diagnosisRequest(teachingStore, teacher, 'GET', new URL(`http://local/api/teaching/diagnoses?id=${created.id}`), {}) as {
      body: Draft;
    };
    const v3 = finalRec.body.history.at(-1)!;
    // Q6 MUST retain V2's revised answer 'A' instead of reverting!
    expect(v3.a.rows.find((r) => r.id === '6')?.answer).toBe('A');
    expect(v3.a.rows.find((r) => r.id === '6')?.score).toBe(20);
    // full MUST be guarded at 70 instead of hallucinated 100!
    expect(v3.a.full).toBe(70);
  } finally {
    teachingStore.close();
    authStore.close();
  }
});

it('locks multi-blank fill-in zones (groupDeduction=1), Q16 checkmarks with digits in note, prevents Q14 max=12 inflation, and marks clean versions 已完成', () => {
  // 1. Physics: Q8/Q9/Q10 mixed fill-in zone with groupDeduction=1 + Q16 checkmark note containing "2.8 V"
  const physFacts: PageFacts[] = [
    {
      page: 1,
      hash: 'p1',
      roleDetected: '答题卡',
      studentHint: '学生2',
      reportedTotal: 45,
      zones: [
        { name: '填空题', ids: ['8', '9', '10'], gradingStyle: 'mixed', wrongIds: ['9'], groupDeduction: 1, groupScore: null, perItemMax: 1, zoneTotalMax: 7, page: 1, clear: true, evidence: '第9题扣1分' },
      ],
      items: [
        { id: '8', cardId: '8', type: '填空题', max: 2, stemSummary: '', studentAnswer: '扩散；引力', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }, { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }], keyText: '', keyPage: null },
        { id: '9', cardId: '9', type: '填空题', max: 3, stemSummary: '', studentAnswer: '内；压缩；15', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }, { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }, { raw: '-1', color: '红', kind: 'deduction', value: 1, scope: 'subquestion' }], keyText: '', keyPage: null },
        { id: '10', cardId: '10', type: '填空题', max: 2, stemSummary: '', studentAnswer: 'L2到L1；等于', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }, { raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion' }], keyText: '', keyPage: null },
        { id: '16', cardId: '16', type: '解答题', max: 4, stemSummary: '', studentAnswer: '2.8 V；寻找普遍规律；接反；不变', answerState: '已作答', marks: [{ raw: '✓', color: '红', kind: 'check', value: null, scope: 'subquestion', note: '答案“2.8 V”处有红色勾' }], keyText: '', keyPage: null },
      ],
      notes: '',
    },
  ];
  const physRes = reconcileLocalMarks(physFacts);
  expect(physRes.warnings).toEqual([]);
  expect(physRes.resolutions.get('8')).toMatchObject({ score: 2, max: 2, locked: true, issue: '' });
  expect(physRes.resolutions.get('9')).toMatchObject({ score: 2, max: 3, locked: true, issue: '' });
  expect(physRes.resolutions.get('10')).toMatchObject({ score: 2, max: 2, locked: true, issue: '' });
  expect(physRes.resolutions.get('16')).toMatchObject({ score: 4, max: 4, locked: true, issue: '' });

  // 2. History: exam page 4 mislabels Q18(2)(3) as Q14 (解答题 max=12), while page 5 answer card has Q14 (选择题 max=2)
  const histFacts: PageFacts[] = [
    {
      page: 3,
      hash: 'e3',
      roleDetected: '试卷',
      studentHint: '',
      reportedTotal: null,
      zones: [],
      items: [{ id: '14', cardId: '', type: '选择题', max: null, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [], keyText: '', keyPage: null }],
      notes: '历史问卷第3页',
    },
    {
      page: 4,
      hash: 'e4',
      roleDetected: '试卷',
      studentHint: '',
      reportedTotal: null,
      zones: [{ name: '第14题延续小问(2)(3)', ids: ['14'], gradingStyle: 'unmarked', wrongIds: [], groupDeduction: null, groupScore: null, perItemMax: 6, zoneTotalMax: 12, page: 4, clear: false, evidence: '' }],
      items: [{ id: '14', cardId: '', type: '解答题', max: 12, stemSummary: '', studentAnswer: '', answerState: '已作答', marks: [], keyText: '', keyPage: null }],
      notes: '历史问卷第4页',
    },
    {
      page: 5,
      hash: 'c5',
      roleDetected: '答题卡',
      studentHint: '学生2',
      reportedTotal: null,
      zones: [{ name: '选择题', ids: ['14'], gradingStyle: 'mixed', wrongIds: [], groupDeduction: null, groupScore: null, perItemMax: 2, zoneTotalMax: 2, page: 5, clear: false, evidence: '' }],
      items: [{ id: '14', cardId: '14', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [{ raw: '0', color: '蓝', kind: 'other', value: 0, scope: 'question' }], keyText: '', keyPage: null }],
      notes: '答题卡第5页',
    },
  ];
  const histRes = reconcileLocalMarks(histFacts, [{ id: '14', score: 0, confirmOk: true, source: '教师就地修订' }]);
  expect(histRes.resolutions.get('14')).toMatchObject({ max: 2, score: 0, answer: 'B', locked: true });

  // 3. needsTeacherReview returns false when all questions cleanly scored & full coverage (even with informational note in a.issues)
  const cleanA = validate(
    {
      full: 70,
      reported: null,
      confirmed: null,
      issues: ['全卷未印总分，reported 为空'],
      rows: [
        { id: '1', max: 34, score: 20, pages: [1, 5], source: '教师就地修订', issue: '' },
        { id: '18', max: 18, score: 14, pages: [3, 5], source: '教师就地修订', issue: '' },
        { id: '19', max: 18, score: 10, pages: [4, 6], source: '教师就地修订', issue: '' },
      ],
    },
    6,
  );
  // Ignore synthetic uncovered pages 2 for this unit check by adding page 2 to row 1
  cleanA.rows[0]!.pages.push(2);
  cleanA.issues = ['全卷未印总分，reported 为空'];
  expect(totals(cleanA)).toMatchObject({ base: 70, full: 70, coverage: '100.0%', complete: true });
  expect(needsTeacherReview(cleanA)).toBe(false);

  // When a row has an issue or null score, needsTeacherReview MUST return true
  const dirtyA = { ...cleanA, rows: [{ ...cleanA.rows[0]!, issue: '需核对' }, ...cleanA.rows.slice(1)] };
  expect(needsTeacherReview(dirtyA)).toBe(true);
});

it('never breaks already-clean V1 rows when V2 reanalyzes with inlineEdits only (History V1->V2 monotonicity)', async () => {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const teacher: AuthPrincipal = {
    userId: 't-hist',
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'thist',
    displayName: '历史老师',
    externalSub: null,
    status: 'active',
    mustChangePassword: false,
    roles: [{ id: 'rh1', roleId: 'role_teacher', code: 'teacher', name: '教师', scopeType: 'school', scopeId: DEFAULT_SCHOOL_ID }],
    scopes: ['qbank:item:manage:own'],
  };

  try {
    const fakeImg = 'data:image/jpeg;base64,' + Buffer.from('img').toString('base64');
    const created = diagnosisRequest(teachingStore, teacher, 'POST', new URL('http://local/api/teaching/diagnoses'), {
      title: '学生3 · 历史 ｜ 历史期中',
      subjectId: 'history',
      subject: '历史',
      student: '学生3',
      grade: '初三',
      exam: '历史期中',
      target: '',
      template: '失分分析与提分方案',
      png: true,
      html: true,
      pages: [{ hash: 'h5', name: '历史答题卡.pdf · 第 1 页', role: '答题卡', rotation: 0 }],
      history: [],
    }) as { id: string };
    diagnosisUploadPages(teachingStore, teacher, created.id, [{ hash: 'h5', image: fakeImg }]);

    let gradeCall = 0;
    const manager = new DiagnosisTaskManager(teachingStore, async (_cmd, args) => {
      const parsed = JSON.parse((args as { content: string }).content) as { action: string };
      if (parsed.action === 'extract_facts') {
        return JSON.stringify({
          requestId: 'vis-h1',
          model: 'mock-vlm',
          durationMs: 5,
          imageCount: 1,
          facts: {
            pages: [
              {
                page: 1,
                roleDetected: '答题卡',
                studentHint: '学生3',
                reportedTotal: null,
                zones: [],
                items: [
                  { id: '2', cardId: '2', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'A', answerState: '已作答', marks: [{ raw: '2', color: '蓝', kind: 'other', value: 2, scope: 'question' }], keyText: '', keyPage: null },
                  { id: '11', cardId: '11', type: '选择题', max: 2, stemSummary: '', studentAnswer: 'B', answerState: '已作答', marks: [{ raw: '2', color: '蓝', kind: 'other', value: 2, scope: 'question' }], keyText: '', keyPage: null },
                  { id: '18', cardId: '18', type: '解答题', max: 18, stemSummary: '', studentAnswer: '(1)...', answerState: '已作答', marks: [{ raw: '5', color: '蓝', kind: 'other', value: 5, scope: 'subquestion', subLabel: '(1)' }, { raw: '3', color: '蓝', kind: 'other', value: 3, scope: 'subquestion', subLabel: '(2)' }, { raw: '6', color: '蓝', kind: 'other', value: 6, scope: 'subquestion', subLabel: '(3)' }], keyText: '', keyPage: null },
                  { id: '19', cardId: '19', type: '解答题', max: 18, stemSummary: '', studentAnswer: '(1)...', answerState: '已作答', marks: [{ raw: '2', color: '蓝', kind: 'other', value: 2, scope: 'subquestion', subLabel: '(1)' }, { raw: '2', color: '蓝', kind: 'other', value: 2, scope: 'subquestion', subLabel: '(2)' }, { raw: '6', color: '蓝', kind: 'other', value: 6, scope: 'subquestion', subLabel: '(3)' }], keyText: '', keyPage: null },
                ],
                notes: '',
              },
            ],
          },
        });
      }
      gradeCall += 1;
      if (gradeCall === 1) {
        // V1: Q11, Q18, Q19 are completely clean; ONLY Q2 has an issue
        return JSON.stringify({
          requestId: 'g1',
          model: 'mock-text',
          durationMs: 5,
          imageCount: 0,
          analysis: {
            full: 40,
            reported: null,
            confirmed: null,
            issues: [],
            headline: '稳住选择',
            summary: '总体良好',
            rows: [
              { id: '2', card: '2', pages: [1], type: '选择题', answer: 'A', key: 'A', mark: '蓝2', source: 'AI自动判卷', max: 2, score: null, topic: '希腊', ability: '理解', cause: '', why: '', issue: '需教师确认最终得分', method: '' },
              { id: '11', card: '11', pages: [1], type: '选择题', answer: 'B', key: 'C', mark: '蓝2', source: '教师原判', max: 2, score: 2, topic: '新航路', ability: '理解', cause: '', why: '', issue: '', method: '' },
              { id: '18', card: '18', pages: [1], type: '解答题', answer: '(1)...', key: '', mark: '蓝笔5/3/6', source: '教师原判', max: 18, score: 14, topic: '转型', ability: '论证', cause: '', why: '', issue: '', method: '' },
              { id: '19', card: '19', pages: [1], type: '解答题', answer: '(1)...', key: '', mark: '蓝笔2/2/6', source: '教师原判', max: 18, score: 10, topic: '玻璃', ability: '论证', cause: '', why: '', issue: '', method: '' },
            ],
            plans: [],
          },
        });
      }
      // V2: simulate LLM randomly trying to break Q18 & Q19 back to AI自动判卷 + issue!
      return JSON.stringify({
        requestId: 'g2',
        model: 'mock-text',
        durationMs: 5,
        imageCount: 0,
        analysis: {
          full: 40,
          reported: null,
          confirmed: null,
          issues: [],
          aiSubjectiveIds: ['18', '19'],
          headline: '稳住选择',
          summary: '总体良好',
          rows: [
            { id: '2', card: '2', pages: [1], type: '选择题', answer: 'A', key: 'A', mark: '蓝2', source: '教师就地修订', max: 2, score: 2, topic: '希腊', ability: '理解', cause: '', why: '', issue: '', method: '' },
            { id: '11', card: '11', pages: [1], type: '选择题', answer: 'C', key: 'C', mark: '蓝2', source: '教师就地修订', max: 2, score: 2, topic: '新航路', ability: '理解', cause: '', why: '', issue: '', method: '' },
            { id: '18', card: '18', pages: [1], type: '解答题', answer: '(1)...', key: '', mark: '蓝笔5/3/6', source: 'AI自动判卷', max: 18, score: null, topic: '转型', ability: '论证', cause: '', why: '', issue: '蓝笔裸数字未注明口径', method: '' },
            { id: '19', card: '19', pages: [1], type: '解答题', answer: '(1)...', key: '', mark: '蓝笔2/2/6', source: 'AI自动判卷', max: 18, score: null, topic: '玻璃', ability: '论证', cause: '', why: '', issue: '蓝笔裸数字未注明口径', method: '' },
          ],
          plans: [],
        },
      });
    });

    const waitDone = async () => {
      for (let i = 0; i < 60 && manager.getJob(created.id)?.running; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(manager.getJob(created.id)?.stage).toBe('done');
    };

    manager.start(created.id, teacher, { action: 'diagnose' });
    await waitDone();

    // Teacher fixes ONLY Q2 & Q11 via inlineEdits (no teacherPrompt)
    manager.start(created.id, teacher, {
      action: 'reanalyze',
      inlineEdits: [
        { id: '2', score: 2, confirmOk: true },
        { id: '11', answer: 'C', score: 2, confirmOk: true },
      ],
    });
    await waitDone();

    const rec = diagnosisRequest(teachingStore, teacher, 'GET', new URL(`http://local/api/teaching/diagnoses?id=${created.id}`), {}) as {
      body: Draft;
    };
    const v2 = rec.body.history.at(-1)!;
    // Q18 and Q19 MUST stay locked at V1's clean 14/18 and 10/18 with ZERO issues!
    expect(v2.a.rows.find((r) => r.id === '18')).toMatchObject({ score: 14, max: 18, source: '教师原判', issue: '' });
    expect(v2.a.rows.find((r) => r.id === '19')).toMatchObject({ score: 10, max: 18, source: '教师原判', issue: '' });
    expect(v2.a.rows.find((r) => r.id === '11')).toMatchObject({ answer: 'C', score: 2, source: '教师就地修订', issue: '' });
    expect(v2.a.aiSubjectiveIds).toEqual([]);
    expect(rec.body.status).toBe('已完成');
  } finally {
    teachingStore.close();
    authStore.close();
  }
});

it('supports full diagnosis folder lifecycle, public directories, dynamic folder sharing inheritance, and PATCH rename', async () => {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const provider = new LocalIdentityProvider(authStore);
  const userA = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'tfa',
    displayName: '张老师',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const userB = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'tfb',
    displayName: '李老师',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const teacherA = authStore.resolvePrincipal(userA.id)!;
  const teacherB = authStore.resolvePrincipal(userB.id)!;
  const admin: AuthPrincipal = {
    ...teacherA,
    userId: 't-admin',
    username: 'tadmin',
    displayName: '管理员',
    scopes: ['admin:org:manage', 'resource:share:manage:all', 'qbank:item:manage:own'],
  };

  try {
    // 1. Personal multi-level folder CRUD
    const rootFolder = createDiagnosisFolder(teachingStore, teacherA, { scope: 'personal', name: '九年级期中' });
    const childFolder = createDiagnosisFolder(teachingStore, teacherA, {
      scope: 'personal',
      name: '物理诊断',
      parentId: rootFolder.id,
    });
    expect(childFolder.parentId).toBe(rootFolder.id);

    // Cycle prevention: cannot move root under its own child
    expect(() => updateDiagnosisFolder(teachingStore, teacherA, rootFolder.id, { parentId: childFolder.id })).toThrow();

    // Non-admin cannot create public school/subject directory; admin can
    expect(() => createDiagnosisFolder(teachingStore, teacherA, { scope: 'school', name: '全校优秀案例' })).toThrow();
    const pubSchool = createDiagnosisFolder(teachingStore, admin, { scope: 'school', name: '全校优秀案例' });
    expect(pubSchool.scope).toBe('school');

    // 2. Teacher A shares rootFolder to Teacher B BEFORE moving diagnosis inside childFolder (dynamic inheritance!)
    teachingStore.createResourceShare(teacherA, {
      resourceType: 'diagnosis_folder',
      resourceId: rootFolder.id,
      resourceTitle: rootFolder.name,
      shareLevel: 'user',
      targetUserId: teacherB.userId,
      permission: 'view',
    });

    // Create diagnosis & upload 1 page, then move into childFolder
    const fakeImg = 'data:image/jpeg;base64,' + Buffer.from('jpeg-page').toString('base64');
    const created = diagnosisRequest(teachingStore, teacherA, 'POST', new URL('http://local/api/teaching/diagnoses'), {
      title: '学生1 · 初三物理 ｜ 期中考试',
      subjectId: 'physics',
      subject: '物理',
      student: '学生1',
      grade: '初三',
      exam: '期中考试',
      target: '',
      template: '失分分析与提分方案',
      png: true,
      html: true,
      pages: [{ hash: 'img1', name: 'p1.jpg', role: '答题卡', rotation: 0 }],
      history: [],
    }) as { id: string; revision: number };
    diagnosisUploadPages(teachingStore, teacherA, created.id, [{ hash: 'img1', image: fakeImg }]);

    const moveRes = moveDiagnosisToFolder(teachingStore, teacherA, {
      diagnosisId: created.id,
      folderId: childFolder.id,
    });
    expect(moveRes.folderId).toBe(childFolder.id);
    expect(moveRes.inheritedShares).toHaveLength(1);

    // Rename diagnosis via PATCH
    const renamed = diagnosisRequest(
      teachingStore,
      teacherA,
      'PATCH',
      new URL(`http://local/api/teaching/diagnoses?id=${created.id}`),
      { title: '学生1 · 初三物理 ｜ 期中复盘' },
    ) as { title: string };
    expect(renamed.title).toBe('学生1 · 初三物理 ｜ 期中复盘');

    // 3. Teacher B can see shared rootFolder, drill into childFolder, open diagnosis & read page image (read-only!)
    const dirB = listDiagnosisWorkspace(teachingStore, teacherB);
    expect(dirB.receivedFolderShares.some((s) => s.resourceId === rootFolder.id)).toBe(true);
    expect(dirB.publicSchoolFolders.some((f) => f.id === pubSchool.id)).toBe(true);

    const rootContents = listSharedDiagnosisFolderContents(teachingStore, teacherB, rootFolder.id);
    expect(rootContents.subfolders.map((f) => f.id)).toContain(childFolder.id);

    const childContents = listSharedDiagnosisFolderContents(teachingStore, teacherB, childFolder.id);
    expect(childContents.diagnoses).toHaveLength(1);
    expect(childContents.diagnoses[0]!.title).toBe('学生1 · 初三物理 ｜ 期中复盘');

    const readByB = diagnosisRequest(
      teachingStore,
      teacherB,
      'GET',
      new URL(`http://local/api/teaching/diagnoses?id=${created.id}`),
      {},
    ) as { mine: boolean; body: Draft };
    expect(readByB.mine).toBe(false);
    expect(readByB.body.title).toBe('学生1 · 初三物理 ｜ 期中复盘');

    const imgByB = diagnosisReadPageImage(teachingStore, teacherB, created.id, 'img1');
    expect(imgByB.buffer.toString()).toBe('jpeg-page');

    // Teacher B CANNOT delete Teacher A's shared diagnosis
    expect(() =>
      diagnosisRequest(
        teachingStore,
        teacherB,
        'DELETE',
        new URL(`http://local/api/teaching/diagnoses?id=${created.id}`),
        {},
      ),
    ).toThrow();

    // 4. Safe non-destructive folder delete: deleting childFolder moves diagnosis up to rootFolder (never deletes diagnosis!)
    deleteDiagnosisFolder(teachingStore, teacherA, childFolder.id);
    const dirA = listDiagnosisWorkspace(teachingStore, teacherA);
    expect(dirA.itemFolderMap[created.id]).toBe(rootFolder.id);
    expect(dirA.personalFolders.map((f) => f.id)).toEqual([rootFolder.id]);
  } finally {
    teachingStore.close();
    authStore.close();
  }
});
