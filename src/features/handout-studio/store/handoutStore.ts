import { create } from 'zustand';
import { createOptionsForTemplate } from '../model/templates';
import type {
  HandoutFormatOptions,
  HandoutQuestionItem,
  HandoutSavedProject,
  HandoutTemplateId,
} from '../model/types';

interface HandoutStudioState {
  templateId: HandoutTemplateId;
  options: HandoutFormatOptions;
  selectedQuestions: HandoutQuestionItem[];
  savedProjects: HandoutSavedProject[];
  activeProjectId: string | null;
  previewZoom: number;
  exportingFormat: string | null;
  exportStage: string | null;

  setTemplate: (templateId: HandoutTemplateId) => void;
  updateOptions: (patch: Partial<HandoutFormatOptions>) => void;
  addQuestions: (questions: HandoutQuestionItem[]) => void;
  replaceQuestions: (questions: HandoutQuestionItem[], suggestedTitle?: string) => void;
  removeQuestion: (questionId: string) => void;
  clearQuestions: () => void;
  moveQuestion: (fromIndex: number, toIndex: number) => void;
  setPreviewZoom: (zoom: number) => void;
  setExportStatus: (format: string | null, stage: string | null) => void;
  setSavedProjects: (projects: HandoutSavedProject[]) => void;
  setActiveProjectId: (id: string | null) => void;
}

export const useHandoutStudioStore = create<HandoutStudioState>((set) => ({
  templateId: 'handout_lecture',
  options: createOptionsForTemplate('handout_lecture'),
  selectedQuestions: [],
  savedProjects: [],
  activeProjectId: null,
  previewZoom: 100,
  exportingFormat: null,
  exportStage: null,

  setTemplate: (templateId) =>
    set((state) => ({
      templateId,
      options: createOptionsForTemplate(templateId, {
        title: state.options.title,
        headerText: state.options.headerText,
        footerText: state.options.footerText,
        subjectLabel: state.options.subjectLabel,
      }),
    })),

  updateOptions: (patch) =>
    set((state) => ({
      options: { ...state.options, ...patch },
    })),

  addQuestions: (questions) =>
    set((state) => {
      const existing = new Set(state.selectedQuestions.map((q) => q.id));
      const additions = questions.filter((q) => q.id && !existing.has(q.id));
      if (additions.length === 0) return state;
      return { selectedQuestions: [...state.selectedQuestions, ...additions] };
    }),

  replaceQuestions: (questions, suggestedTitle) =>
    set((state) => ({
      selectedQuestions: questions,
      options: suggestedTitle
        ? { ...state.options, title: suggestedTitle, headerText: suggestedTitle }
        : state.options,
    })),

  removeQuestion: (questionId) =>
    set((state) => ({
      selectedQuestions: state.selectedQuestions.filter((q) => q.id !== questionId),
    })),

  clearQuestions: () => set({ selectedQuestions: [], activeProjectId: null }),

  moveQuestion: (fromIndex, toIndex) =>
    set((state) => {
      if (
        fromIndex < 0
        || toIndex < 0
        || fromIndex >= state.selectedQuestions.length
        || toIndex >= state.selectedQuestions.length
        || fromIndex === toIndex
      ) {
        return state;
      }
      const next = [...state.selectedQuestions];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { selectedQuestions: next };
    }),

  setPreviewZoom: (zoom) => set({ previewZoom: Math.max(55, Math.min(150, zoom)) }),

  setExportStatus: (exportingFormat, exportStage) => set({ exportingFormat, exportStage }),

  setSavedProjects: (savedProjects) => set({ savedProjects }),

  setActiveProjectId: (activeProjectId) => set({ activeProjectId }),
}));
