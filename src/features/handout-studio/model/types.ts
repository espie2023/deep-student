import type {
  Difficulty,
  QuestionImage,
  QuestionMaterial,
  QuestionOption,
  QuestionStructuredData,
  QuestionType,
} from '@/api/questionBankApi';

export type HandoutTemplateId =
  | 'exam_standard'
  | 'exam_double_column'
  | 'handout_lecture'
  | 'teacher_annotated'
  | 'mistake_workbook';

export type PaperSizeId = 'A4' | 'A3' | 'B5' | '16K';
export type PageOrientation = 'portrait' | 'landscape';
export type PageMarginPreset = 'standard' | 'moderate' | 'narrow';
export type FontSizePreset = 'compact' | 'standard' | 'large';
export type SpacingPreset = 'compact' | 'standard' | 'relaxed';

export type GroupByMode = 'question_type' | 'knowledge_point' | 'source' | 'none';
export type NumberingMode = 'continuous' | 'per_section';
export type OptionLayoutMode = 'auto' | '4col' | '2col' | '1col';

/**
 * 答案 4 档输出模式：
 * - none: 不输出（空白括号/空白横线/空白答题框）
 * - inline_in_blank: 输出到题目填空中（选择题填入括号 esChoiBox、填空题填入下划线 esBlankBox、解答题填入答题框）
 * - after_each_question: 跟随讲解输出到每个题目后面
 * - last_page: 答案单独集中输出到最后一页（含选择题速查表）
 */
export type AnswerOutputMode =
  | 'none'
  | 'inline_in_blank'
  | 'after_each_question'
  | 'last_page';

export type ExplanationOutputMode =
  | 'none'
  | 'after_each_question'
  | 'last_page';

export type AnswerSpaceMode = 'none' | 'lines' | 'box';

export type PageNumberFormat = 'zh_total' | 'slash' | 'dash';
export type PageNumberPosition = 'bottom_center' | 'bottom_right' | 'top_right';

export type GraphicKind =
  | 'svg'
  | 'mermaid'
  | 'smiles'
  | 'dot'
  | 'vega-lite'
  | 'wavedrom'
  | 'abc'
  | 'molecule-2d'
  | 'molecule-3d'
  | 'geojson';

export interface HandoutQuestionItem {
  id: string;
  examId: string;
  examName: string;
  paperId?: string | null;
  paperTitle?: string | null;
  questionLabel?: string | null;
  questionType: QuestionType;
  content: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  structuredData?: QuestionStructuredData | null;
  difficulty?: Difficulty | null;
  tags: string[];
  knowledgePoints?: string[];
  images: QuestionImage[];
  materials: QuestionMaterial[];
  userNote?: string | null;
  score?: number | null;
}

export interface HandoutFormatOptions {
  // 基础元信息
  title: string;
  subtitle: string;
  subjectLabel: string;
  headerText: string;
  footerText: string;
  showStudentInfoBar: boolean;
  showExamNotice: boolean;
  examNoticeText: string;

  // 页面与排版
  paperSize: PaperSizeId;
  orientation: PageOrientation;
  columns: 1 | 2;
  marginPreset: PageMarginPreset;
  fontSizePreset: FontSizePreset;
  spacingPreset: SpacingPreset;

  // 目录与页码
  showToc: boolean;
  tocTitle: string;
  showPageNumbers: boolean;
  pageNumberFormat: PageNumberFormat;
  pageNumberPosition: PageNumberPosition;
  showPageNumberOnFirstPage: boolean;
  showHeaderFooterDivider: boolean;

  // 题目组织
  groupBy: GroupByMode;
  numberingMode: NumberingMode;
  optionLayout: OptionLayoutMode;
  showQuestionTypeBadge: boolean;
  showDifficultyBadge: boolean;
  showTagBadges: boolean;
  showOriginalLabel: boolean;
  showScorePlaceholder: boolean;
  showUserNote: boolean;
  showReviewCheckboxes: boolean;

  // 答案与讲解排列
  answerOutputMode: AnswerOutputMode;
  explanationOutputMode: ExplanationOutputMode;
  answerSpaceMode: AnswerSpaceMode;
  answerBlankLines: number;

  // LaTeX 打包选项
  latexBundleZipWithImages: boolean;
}

export interface HandoutTemplateDefinition {
  id: HandoutTemplateId;
  name: string;
  shortDesc: string;
  badge: string;
  accentColor: string;
  answerColor: string;
  explanationColor: string;
  defaults: Partial<HandoutFormatOptions>;
}

export interface PageSetupMetrics {
  paperSize: PaperSizeId;
  orientation: PageOrientation;
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  columns: 1 | 2;
  bodyFontPt: number;
  questionGapPt: number;
}

export interface HandoutTocEntry {
  id: string;
  title: string;
  level: 1 | 2 | 3;
  questionCount?: number;
}

export interface ResolvedImageAsset {
  key: string;
  dataUrl: string;
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  widthPx: number;
  heightPx: number;
  alt?: string;
}

export interface VectorPrimitive {
  kind: 'line' | 'polyline' | 'rect' | 'circle' | 'polygon' | 'arrow';
  colorArgb: number;
  width: number;
  dash: 0 | 1 | 2;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  points?: Array<[number, number]>;
  cx?: number;
  cy?: number;
  r?: number;
  sides?: number;
  angle?: number;
  startCap?: boolean;
  endCap?: boolean;
}

export interface ResolvedGraphicAsset {
  key: string;
  kind: GraphicKind;
  source: string;
  svgMarkup?: string;
  pngAsset?: ResolvedImageAsset;
  vectorPrimitives?: {
    width: number;
    height: number;
    primitives: VectorPrimitive[];
  };
}

export interface ResolvedAssetBundle {
  images: Map<string, ResolvedImageAsset>;
  graphics: Map<string, ResolvedGraphicAsset>;
  formulaImages: Map<string, ResolvedImageAsset>;
}

export type HandoutInlineNode =
  | {
      kind: 'text';
      text: string;
      bold?: boolean;
      italic?: boolean;
      underline?: boolean;
      code?: boolean;
      color?: string;
    }
  | {
      kind: 'line_break';
    }
  | {
      kind: 'math';
      latex: string;
      display: boolean;
    }
  | {
      kind: 'image';
      assetKey: string;
      src: string;
      alt: string;
      maxWidthMm?: number;
    }
  | {
      kind: 'graphic_inline';
      assetKey: string;
      graphicKind: 'smiles';
      source: string;
    }
  | {
      kind: 'choice_box';
      choiceKind: 'single' | 'multi' | 'judge';
      options: string;
      answer: string;
      showAnswer: boolean;
      score: number;
    }
  | {
      kind: 'blank_box';
      blankIndex: number;
      answer: string;
      showAnswer: boolean;
      minWidth: number;
      score: number;
    };

export type HandoutBlockIR =
  | {
      kind: 'heading';
      id: string;
      level: 1 | 2 | 3 | 4;
      text: string;
      subtitle?: string;
      pageBreakBefore?: boolean;
      includeInToc?: boolean;
      align?: 'left' | 'center' | 'right';
    }
  | {
      kind: 'paragraph';
      runs: HandoutInlineNode[];
      align?: 'left' | 'center' | 'right';
      indent?: boolean;
      color?: string;
      role?: 'body' | 'meta' | 'notice' | 'answer' | 'explanation' | 'note' | 'review_check';
    }
  | {
      kind: 'math_block';
      latex: string;
    }
  | {
      kind: 'image_block';
      assetKey: string;
      src: string;
      alt: string;
      caption?: string;
      maxWidthMm?: number;
    }
  | {
      kind: 'graphic_block';
      assetKey: string;
      graphicKind: GraphicKind;
      source: string;
      caption?: string;
    }
  | {
      kind: 'table';
      headers: HandoutInlineNode[][];
      rows: HandoutInlineNode[][][];
      colWidthRatios?: number[];
      compact?: boolean;
      borderless?: boolean;
    }
  | {
      kind: 'option_grid';
      columns: 1 | 2 | 4;
      options: Array<{
        key: string;
        runs: HandoutInlineNode[];
      }>;
    }
  | {
      kind: 'answer_box';
      prompt: string;
      blankLines: number;
      bordered: boolean;
      answerBlocks?: HandoutBlockIR[];
    }
  | {
      kind: 'callout';
      variant: 'material' | 'answer' | 'explanation' | 'note';
      label: string;
      color?: string;
      blocks: HandoutBlockIR[];
    }
  | {
      kind: 'spacer';
      lines: number;
    }
  | {
      kind: 'page_break';
    };

export interface HandoutQuestionIR {
  questionId: string;
  displayNumber: number;
  question: HandoutQuestionItem;
  normalizedAnswer: string;
  blankAnswers: string[];
  choiceKind?: 'single' | 'multi' | 'judge';
  choiceOptionsCode?: string;
  blocks: HandoutBlockIR[];
  inlineAnswerBlocks: HandoutBlockIR[];
  inlineExplanationBlocks: HandoutBlockIR[];
  appendixAnswerBlocks: HandoutBlockIR[];
  appendixExplanationBlocks: HandoutBlockIR[];
}

export interface HandoutSectionIR {
  id: string;
  title: string;
  subtitle?: string;
  level: 1 | 2;
  questions: HandoutQuestionIR[];
  materials: Array<{
    id: string;
    questionNumbers: number[];
    blocks: HandoutBlockIR[];
  }>;
}

export interface HandoutDocumentIR {
  templateId: HandoutTemplateId;
  template: HandoutTemplateDefinition;
  options: HandoutFormatOptions;
  pageSetup: PageSetupMetrics;
  tocEntries: HandoutTocEntry[];
  sections: HandoutSectionIR[];
  /** 所有扁平化后的渲染块（供 Word / LaTeX / PDF / WSD 导出器直接顺序遍历） */
  blocks: HandoutBlockIR[];
  /** 文末最后一页答案/解析区（供预览组件清晰分页显示） */
  appendixBlocks: HandoutBlockIR[];
  totalQuestions: number;
}

export interface HandoutSavedProject {
  id: string;
  title: string;
  templateId: HandoutTemplateId;
  options: HandoutFormatOptions;
  items: Array<{
    questionId: string;
    examId: string;
    examName: string;
    paperId?: string | null;
    paperTitle?: string | null;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface HandoutLaunchPayload {
  examId?: string;
  examName?: string;
  paperId?: string;
  paperTitle?: string;
  questionIds?: string[];
}
