export { HandoutStudio } from './HandoutStudio';
export { assembleHandoutIR } from './model/assembler';
export { HANDOUT_TEMPLATES, DEFAULT_HANDOUT_OPTIONS, createOptionsForTemplate, getHandoutTemplate } from './model/templates';
export { exportHandout, type HandoutExportFormat } from './exporters';
export type {
  HandoutDocumentIR,
  HandoutFormatOptions,
  HandoutLaunchPayload,
  HandoutQuestionItem,
  HandoutSavedProject,
  HandoutTemplateId,
  AnswerOutputMode,
  ExplanationOutputMode,
} from './model/types';
