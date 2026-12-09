import type {
  FontSizePreset,
  HandoutFormatOptions,
  HandoutTemplateDefinition,
  HandoutTemplateId,
  PageMarginPreset,
  PageOrientation,
  PageSetupMetrics,
  PaperSizeId,
  SpacingPreset,
} from './types';

export const DEFAULT_HANDOUT_OPTIONS: HandoutFormatOptions = {
  title: '数理化专题练习与讲义',
  subtitle: '满分 100 分 · 建议用时 90 分钟',
  subjectLabel: '',
  headerText: 'DeepStudent 教学讲义',
  footerText: '',
  showStudentInfoBar: true,
  showExamNotice: false,
  examNoticeText: '注意事项：1. 答题前请填写姓名、班级、学号；2. 请在规定区域内作答，保持卷面整洁。',

  paperSize: 'A4',
  orientation: 'portrait',
  columns: 1,
  marginPreset: 'standard',
  fontSizePreset: 'standard',
  spacingPreset: 'standard',

  showToc: false,
  tocTitle: '目 录',
  showPageNumbers: true,
  pageNumberFormat: 'zh_total',
  pageNumberPosition: 'bottom_center',
  showPageNumberOnFirstPage: true,
  showHeaderFooterDivider: true,

  groupBy: 'question_type',
  numberingMode: 'continuous',
  optionLayout: 'auto',
  showQuestionTypeBadge: false,
  showDifficultyBadge: false,
  showTagBadges: false,
  showOriginalLabel: false,
  showScorePlaceholder: false,
  showUserNote: false,
  showReviewCheckboxes: false,

  answerOutputMode: 'none',
  explanationOutputMode: 'none',
  answerSpaceMode: 'lines',
  answerBlankLines: 4,

  latexBundleZipWithImages: true,
};

export const HANDOUT_TEMPLATES: readonly HandoutTemplateDefinition[] = [
  {
    id: 'exam_standard',
    name: '标准考试卷',
    shortDesc: '单栏正式试卷，含考生信息栏、按题型分大题与作答留白',
    badge: '考试',
    accentColor: '#1f2937',
    answerColor: '#C00000',
    explanationColor: '#0070C0',
    defaults: {
      subtitle: '考试时间：90 分钟 · 满分：100 分',
      showStudentInfoBar: true,
      showExamNotice: true,
      paperSize: 'A4',
      orientation: 'portrait',
      columns: 1,
      marginPreset: 'standard',
      fontSizePreset: 'standard',
      spacingPreset: 'standard',
      showToc: false,
      showPageNumbers: true,
      pageNumberFormat: 'zh_total',
      groupBy: 'question_type',
      numberingMode: 'continuous',
      optionLayout: 'auto',
      showQuestionTypeBadge: false,
      showDifficultyBadge: false,
      showTagBadges: false,
      showScorePlaceholder: true,
      showReviewCheckboxes: false,
      answerOutputMode: 'none',
      explanationOutputMode: 'none',
      answerSpaceMode: 'lines',
      answerBlankLines: 5,
    },
  },
  {
    id: 'exam_double_column',
    name: '双栏模考卷',
    shortDesc: 'A3 横向双栏高密度省纸印刷风格，答案默认集中到最后一页',
    badge: '双栏',
    accentColor: '#111827',
    answerColor: '#C00000',
    explanationColor: '#0070C0',
    defaults: {
      subtitle: '模拟测试 · 建议用时 120 分钟',
      showStudentInfoBar: true,
      showExamNotice: true,
      paperSize: 'A3',
      orientation: 'landscape',
      columns: 2,
      marginPreset: 'narrow',
      fontSizePreset: 'compact',
      spacingPreset: 'compact',
      showToc: false,
      showPageNumbers: true,
      pageNumberFormat: 'zh_total',
      groupBy: 'question_type',
      numberingMode: 'continuous',
      optionLayout: 'auto',
      showQuestionTypeBadge: false,
      showDifficultyBadge: false,
      showTagBadges: false,
      showScorePlaceholder: true,
      showReviewCheckboxes: false,
      answerOutputMode: 'last_page',
      explanationOutputMode: 'none',
      answerSpaceMode: 'lines',
      answerBlankLines: 4,
    },
  },
  {
    id: 'handout_lecture',
    name: '专题教学讲义',
    shortDesc: '同步与专题授课讲义，默认生成目录，答案与讲解紧跟每题',
    badge: '讲义',
    accentColor: '#1d4ed8',
    answerColor: '#C00000',
    explanationColor: '#0070C0',
    defaults: {
      subtitle: '专题精讲与巩固训练',
      showStudentInfoBar: false,
      showExamNotice: false,
      paperSize: 'A4',
      orientation: 'portrait',
      columns: 1,
      marginPreset: 'moderate',
      fontSizePreset: 'standard',
      spacingPreset: 'standard',
      showToc: true,
      tocTitle: '讲义目录',
      showPageNumbers: true,
      pageNumberFormat: 'zh_total',
      groupBy: 'question_type',
      numberingMode: 'continuous',
      optionLayout: 'auto',
      showQuestionTypeBadge: true,
      showDifficultyBadge: true,
      showTagBadges: true,
      showScorePlaceholder: false,
      showReviewCheckboxes: false,
      answerOutputMode: 'after_each_question',
      explanationOutputMode: 'after_each_question',
      answerSpaceMode: 'none',
      answerBlankLines: 3,
    },
  },
  {
    id: 'teacher_annotated',
    name: '教师备课解析版',
    shortDesc: '答案直填题干括号/填空对象，红蓝标注答案解析与考点标签',
    badge: '教师',
    accentColor: '#991b1b',
    answerColor: '#C00000',
    explanationColor: '#0070C0',
    defaults: {
      subtitle: '教师用书 · 含答案与详细解析',
      showStudentInfoBar: false,
      showExamNotice: false,
      paperSize: 'A4',
      orientation: 'portrait',
      columns: 1,
      marginPreset: 'moderate',
      fontSizePreset: 'standard',
      spacingPreset: 'standard',
      showToc: true,
      tocTitle: '目录大纲',
      showPageNumbers: true,
      pageNumberFormat: 'zh_total',
      groupBy: 'question_type',
      numberingMode: 'continuous',
      optionLayout: 'auto',
      showQuestionTypeBadge: true,
      showDifficultyBadge: true,
      showTagBadges: true,
      showScorePlaceholder: true,
      showUserNote: true,
      showReviewCheckboxes: false,
      answerOutputMode: 'inline_in_blank',
      explanationOutputMode: 'after_each_question',
      answerSpaceMode: 'box',
      answerBlankLines: 3,
    },
  },
  {
    id: 'mistake_workbook',
    name: '错题巩固刷题本',
    shortDesc: '紧凑题卡附复盘勾选框与答题框，答案解析集中到最后一页',
    badge: '刷题',
    accentColor: '#0f766e',
    answerColor: '#C00000',
    explanationColor: '#0070C0',
    defaults: {
      subtitle: '错题重做与薄弱点巩固',
      showStudentInfoBar: false,
      showExamNotice: false,
      paperSize: 'A4',
      orientation: 'portrait',
      columns: 1,
      marginPreset: 'moderate',
      fontSizePreset: 'standard',
      spacingPreset: 'relaxed',
      showToc: false,
      showPageNumbers: true,
      pageNumberFormat: 'slash',
      groupBy: 'none',
      numberingMode: 'continuous',
      optionLayout: 'auto',
      showQuestionTypeBadge: true,
      showDifficultyBadge: true,
      showTagBadges: true,
      showScorePlaceholder: false,
      showUserNote: false,
      showReviewCheckboxes: true,
      answerOutputMode: 'last_page',
      explanationOutputMode: 'last_page',
      answerSpaceMode: 'box',
      answerBlankLines: 4,
    },
  },
];

export function getHandoutTemplate(id: HandoutTemplateId): HandoutTemplateDefinition {
  return HANDOUT_TEMPLATES.find((t) => t.id === id) ?? HANDOUT_TEMPLATES[0];
}

export function createOptionsForTemplate(
  templateId: HandoutTemplateId,
  preserveMeta?: Partial<Pick<HandoutFormatOptions, 'title' | 'headerText' | 'footerText' | 'subjectLabel'>>,
): HandoutFormatOptions {
  const tpl = getHandoutTemplate(templateId);
  return {
    ...DEFAULT_HANDOUT_OPTIONS,
    ...tpl.defaults,
    ...(preserveMeta?.title ? { title: preserveMeta.title } : {}),
    ...(preserveMeta?.headerText !== undefined ? { headerText: preserveMeta.headerText } : {}),
    ...(preserveMeta?.footerText !== undefined ? { footerText: preserveMeta.footerText } : {}),
    ...(preserveMeta?.subjectLabel !== undefined ? { subjectLabel: preserveMeta.subjectLabel } : {}),
  };
}

const PAPER_DIMENSIONS_MM: Record<PaperSizeId, [number, number]> = {
  A4: [210, 297],
  A3: [297, 420],
  B5: [176, 250],
  '16K': [184, 260],
};

const MARGIN_PRESETS_MM: Record<PageMarginPreset, { top: number; bottom: number; left: number; right: number }> = {
  standard: { top: 25, bottom: 25, left: 22, right: 22 },
  moderate: { top: 18, bottom: 18, left: 18, right: 18 },
  narrow: { top: 14, bottom: 14, left: 14, right: 14 },
};

const FONT_SIZE_PT: Record<FontSizePreset, number> = {
  compact: 9.5,
  standard: 10.5,
  large: 12,
};

const QUESTION_GAP_PT: Record<SpacingPreset, number> = {
  compact: 8,
  standard: 13,
  relaxed: 20,
};

export function computePageSetup(options: HandoutFormatOptions): PageSetupMetrics {
  const [rawW, rawH] = PAPER_DIMENSIONS_MM[options.paperSize] ?? PAPER_DIMENSIONS_MM.A4;
  const orientation: PageOrientation = options.orientation;
  const widthMm = orientation === 'landscape' ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
  const heightMm = orientation === 'landscape' ? Math.min(rawW, rawH) : Math.max(rawW, rawH);
  const margins = MARGIN_PRESETS_MM[options.marginPreset] ?? MARGIN_PRESETS_MM.standard;
  return {
    paperSize: options.paperSize,
    orientation,
    widthMm,
    heightMm,
    marginTopMm: margins.top,
    marginBottomMm: margins.bottom,
    marginLeftMm: margins.left,
    marginRightMm: margins.right,
    columns: options.columns,
    bodyFontPt: FONT_SIZE_PT[options.fontSizePreset] ?? 10.5,
    questionGapPt: QUESTION_GAP_PT[options.spacingPreset] ?? 13,
  };
}

export function formatPageNumberTemplate(format: HandoutFormatOptions['pageNumberFormat']): string {
  switch (format) {
    case 'slash':
      return '#n / #c';
    case 'dash':
      return '- #n -';
    case 'zh_total':
    default:
      return '第 #n 页 / 共 #c 页';
  }
}

export function renderPageNumberText(
  format: HandoutFormatOptions['pageNumberFormat'],
  page: number,
  total: number,
): string {
  return formatPageNumberTemplate(format)
    .replace(/#n/g, String(page))
    .replace(/#c/g, String(total));
}
