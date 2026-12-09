import { invoke } from '@tauri-apps/api/core';
import { practiceApi } from '@/api/practiceApi';
import type { Question } from '@/api/questionBankApi';
import { teachingApi } from '@/features/workspace-teaching';
import type { GeneratedPaper, QuestionListResult } from '@/stores/questionBankStore';
import type {
  HandoutFormatOptions,
  HandoutQuestionItem,
  HandoutSavedProject,
  HandoutTemplateId,
} from '../model/types';

export interface HandoutExamSummary {
  id: string;
  title: string;
  sourceCategory: 'mine' | 'class' | 'school' | 'teacher';
  sharedBy?: string;
  updatedAt?: string;
}

const LOCAL_PROJECTS_KEY = 'deepstudent.handoutStudio.projects.v1';

function readLocalProjects(): HandoutSavedProject[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HandoutSavedProject[]) : [];
  } catch {
    return [];
  }
}

function writeLocalProjects(projects: HandoutSavedProject[]): void {
  try {
    window.localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // ignore quota error
  }
}

export function mapQuestionToHandoutItem(
  q: Question | Record<string, unknown>,
  meta: {
    examId: string;
    examName: string;
    paperId?: string | null;
    paperTitle?: string | null;
  },
): HandoutQuestionItem {
  const rec = q as Record<string, unknown>;
  const rawOptions = Array.isArray(rec.options) ? rec.options : [];
  const options = rawOptions.map((o, idx) => {
    if (typeof o === 'string') {
      const m = o.match(/^([A-Za-z])[.、．\s]+([\s\S]*)$/);
      return { key: m ? m[1].toUpperCase() : String.fromCharCode(65 + idx), content: m ? m[2] : o };
    }
    const obj = (o ?? {}) as Record<string, unknown>;
    return {
      key: String(obj.key ?? obj.label ?? String.fromCharCode(65 + idx)),
      content: String(obj.content ?? obj.text ?? ''),
    };
  });

  return {
    id: String(rec.id ?? ''),
    examId: meta.examId,
    examName: meta.examName,
    paperId: meta.paperId ?? null,
    paperTitle: meta.paperTitle ?? null,
    questionLabel: (rec.question_label ?? rec.questionLabel ?? null) as string | null,
    questionType: String(rec.question_type ?? rec.questionType ?? 'other') as HandoutQuestionItem['questionType'],
    content: String(rec.content ?? ''),
    options,
    answer: String(rec.answer ?? ''),
    explanation: String(rec.explanation ?? ''),
    structuredData: (rec.structured_data ?? rec.structuredData ?? null) as HandoutQuestionItem['structuredData'],
    difficulty: (rec.difficulty ?? null) as HandoutQuestionItem['difficulty'],
    tags: Array.isArray(rec.tags) ? rec.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    knowledgePoints: Array.isArray(rec.knowledge_points ?? rec.knowledgePoints)
      ? ((rec.knowledge_points ?? rec.knowledgePoints) as unknown[])
          .map((kp) => String(kp).trim())
          .filter(Boolean)
      : undefined,
    images: Array.isArray(rec.images) ? (rec.images as HandoutQuestionItem['images']) : [],
    materials: Array.isArray(rec.materials) ? (rec.materials as HandoutQuestionItem['materials']) : [],
    userNote: (rec.user_note ?? rec.userNote ?? null) as string | null,
    score: typeof rec.score === 'number' ? rec.score : null,
  };
}

export const handoutApi = {
  /** 获取全部可见题目集（本人 + 共享四段分类） */
  async listExamSets(): Promise<HandoutExamSummary[]> {
    const [mineRaw, sharedExamRes, sharedSheetRes] = await Promise.all([
      invoke<Array<{ id: string; exam_name?: string; examName?: string; updated_at?: string; updatedAt?: string }>>(
        'vfs_list_exam_sheets',
        {},
      ).catch(() => []),
      teachingApi.listReceivedResourceShares({ resourceType: 'exam' }).catch(() => ({ shares: [] })),
      teachingApi.listReceivedResourceShares({ resourceType: 'exam_sheet' }).catch(() => ({ shares: [] })),
    ]);

    const seen = new Set<string>();
    const list: HandoutExamSummary[] = [];

    for (const exam of mineRaw) {
      if (!exam?.id || seen.has(exam.id)) continue;
      seen.add(exam.id);
      list.push({
        id: exam.id,
        title: (exam.examName ?? exam.exam_name ?? '未命名题目集').trim() || '未命名题目集',
        sourceCategory: 'mine',
        updatedAt: exam.updatedAt ?? exam.updated_at,
      });
    }

    for (const share of [...sharedExamRes.shares, ...sharedSheetRes.shares]) {
      if (!share.resourceId || seen.has(share.resourceId)) continue;
      seen.add(share.resourceId);
      list.push({
        id: share.resourceId,
        title: share.resourceTitle || '共享题目集',
        sourceCategory: share.category,
        sharedBy: share.granterName,
        updatedAt: share.createdAt,
      });
    }

    return list;
  },

  /** 获取某个题目集下的试卷列表 */
  async listPapersForExam(examId: string): Promise<GeneratedPaper[]> {
    return practiceApi.papers(examId).catch(() => []);
  },

  /** 获取某份试卷的完整题目 */
  async loadPaperQuestions(examId: string, examName: string, paperId: string): Promise<{
    paper: GeneratedPaper;
    questions: HandoutQuestionItem[];
  } | null> {
    try {
      const paper = await practiceApi.paper(paperId);
      const questions = (paper.questions ?? []).map((q) =>
        mapQuestionToHandoutItem(q as unknown as Record<string, unknown>, {
          examId,
          examName,
          paperId: paper.id,
          paperTitle: paper.title,
        }),
      );
      return { paper, questions };
    } catch {
      return null;
    }
  },

  /** 获取某个题目集内的全部题目（自动分页拉全） */
  async listAllQuestionsForExam(examId: string, examName: string): Promise<HandoutQuestionItem[]> {
    const collected: HandoutQuestionItem[] = [];
    let page = 1;
    const pageSize = 100;
    while (page <= 20) {
      const res = await invoke<QuestionListResult>('qbank_list_questions', {
        request: {
          exam_id: examId,
          filters: {},
          page,
          page_size: pageSize,
        },
      }).catch(() => null);
      if (!res || !Array.isArray(res.questions) || res.questions.length === 0) break;
      for (const q of res.questions) {
        collected.push(mapQuestionToHandoutItem(q, { examId, examName }));
      }
      if (!res.has_more) break;
      page += 1;
    }
    return collected;
  },

  /** 讲义方案持久化：优先 Web 后端 `/api/teaching/handouts`，离线/无网关时自动降级 localStorage */
  async listSavedProjects(): Promise<HandoutSavedProject[]> {
    try {
      const res = await fetch('/api/teaching/handouts', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as { handouts?: HandoutSavedProject[] };
        if (Array.isArray(data.handouts)) return data.handouts;
      }
    } catch {
      // fallback below
    }
    return readLocalProjects();
  },

  async saveProject(input: {
    id?: string;
    title: string;
    templateId: HandoutTemplateId;
    options: HandoutFormatOptions;
    items: HandoutSavedProject['items'];
  }): Promise<HandoutSavedProject> {
    try {
      const url = input.id ? `/api/teaching/handouts/${encodeURIComponent(input.id)}` : '/api/teaching/handouts';
      const method = input.id ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (res.ok) {
        const data = (await res.json()) as { handout: HandoutSavedProject };
        if (data.handout) return data.handout;
      }
    } catch {
      // fallback below
    }

    const now = new Date().toISOString();
    const projects = readLocalProjects();
    const id = input.id || `handout_${crypto.randomUUID()}`;
    const existingIdx = projects.findIndex((p) => p.id === id);
    const saved: HandoutSavedProject = {
      id,
      title: input.title,
      templateId: input.templateId,
      options: input.options,
      items: input.items,
      createdAt: existingIdx >= 0 ? projects[existingIdx].createdAt : now,
      updatedAt: now,
    };
    if (existingIdx >= 0) projects[existingIdx] = saved;
    else projects.unshift(saved);
    writeLocalProjects(projects);
    return saved;
  },

  async deleteProject(id: string): Promise<void> {
    try {
      const res = await fetch(`/api/teaching/handouts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) return;
    } catch {
      // fallback below
    }
    const projects = readLocalProjects().filter((p) => p.id !== id);
    writeLocalProjects(projects);
  },
};
