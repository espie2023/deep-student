import {
  formatNumericAnswer,
  parseFillBlankData,
  parseMatchingData,
  parseNumericData,
  parseOrderingData,
} from '@/components/question-types/structured';
import { isSourceQuestionImage, type QuestionOption, type QuestionType } from '@/api/questionBankApi';
import { QUESTION_TYPE_ORDER } from '@/components/questionTypeMeta';
import { PRESET_REVIEW_TAGS } from '@/constants/questionReviewTags';
import { parseMarkdownToBlocks, parseMarkdownInline } from '../parser/markdownToIr';
import { computePageSetup, getHandoutTemplate } from './templates';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutFormatOptions,
  HandoutInlineNode,
  HandoutQuestionIR,
  HandoutQuestionItem,
  HandoutSectionIR,
  HandoutTocEntry,
} from './types';

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function toChineseSectionNumber(indexZeroBased: number): string {
  const n = indexZeroBased + 1;
  if (n <= 0 || n >= 100) return String(n);
  if (n < 10) return CN_DIGITS[n];
  if (n < 20) return n === 10 ? '十' : `十${CN_DIGITS[n - 10]}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return ones === 0 ? `${CN_DIGITS[tens]}十` : `${CN_DIGITS[tens]}十${CN_DIGITS[ones]}`;
}

const REVIEW_TAG_SET = new Set<string>(PRESET_REVIEW_TAGS);

function resolvePrimaryKnowledgePoint(q: HandoutQuestionItem): string | null {
  const candidates: string[] = [];
  if (Array.isArray(q.knowledgePoints)) {
    for (const kp of q.knowledgePoints) {
      const trimmed = kp.trim();
      if (trimmed) candidates.push(trimmed);
    }
  }
  if (Array.isArray(q.tags)) {
    for (const tag of q.tags) {
      const trimmed = tag.trim();
      if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
    }
  }
  const nonReview = candidates.find((item) => !REVIEW_TAG_SET.has(item));
  return nonReview ?? null;
}

export const QUESTION_TYPE_ZH_LABELS: Record<QuestionType, string> = {
  single_choice: '单项选择题',
  multiple_choice: '多项选择题',
  indefinite_choice: '不定项选择题',
  true_false: '判断题',
  fill_blank: '填空题',
  short_answer: '简答题',
  essay: '论述题',
  calculation: '计算题',
  numeric: '数值题',
  proof: '证明题',
  matching: '配对题',
  ordering: '排序题',
  other: '综合题',
};

const DIFFICULTY_ZH_LABELS: Record<string, string> = {
  easy: '基础',
  medium: '中等',
  hard: '较难',
  very_hard: '拔高',
};

export function isChoiceQuestionType(type: QuestionType): boolean {
  return (
    type === 'single_choice'
    || type === 'multiple_choice'
    || type === 'indefinite_choice'
    || type === 'true_false'
  );
}

export function isSubjectiveQuestionType(type: QuestionType): boolean {
  return (
    type === 'short_answer'
    || type === 'essay'
    || type === 'calculation'
    || type === 'proof'
    || type === 'other'
  );
}

export function getChoiceKind(type: QuestionType): 'single' | 'multi' | 'judge' | undefined {
  if (type === 'single_choice') return 'single';
  if (type === 'multiple_choice' || type === 'indefinite_choice') return 'multi';
  if (type === 'true_false') return 'judge';
  return undefined;
}

const BARE_LATEX_CMD_RE =
  /\\(?:frac|dfrac|tfrac|sqrt|overrightarrow|vec|overline|underline|ce|pi|alpha|beta|gamma|delta|theta|lambda|mu|omega|Delta|Sigma|pm|times|div|cdot|le|leq|ge|geq|ne|neq|approx|infty|angle|perp|parallel|triangle|sin|cos|tan|log|ln|lim|sum|int|left|right|begin)\b/;

/** 将答案中遗漏 `$` 定界符的裸 LaTeX 片段（如 `\frac{2}{5}（或0.4）`）自动补全 `$...$` */
export function ensureLatexMathDelimiters(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('$') || trimmed.includes('\\(') || trimmed.includes('\\[')) {
    return text;
  }
  if (!BARE_LATEX_CMD_RE.test(trimmed)) return text;
  return text
    .split(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)/)
    .map((seg) => {
      if (!BARE_LATEX_CMD_RE.test(seg)) return seg;
      const m = seg.match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (!m || !m[2]) return seg;
      return `${m[1]}$${m[2]}$${m[3]}`;
    })
    .join('');
}

export function normalizeQuestionAnswer(question: HandoutQuestionItem): {
  displayAnswer: string;
  blankAnswers: string[];
  choiceAnswerShort: string;
} {
  if (question.questionType === 'true_false') {
    const norm = (question.answer ?? '').trim().toLowerCase();
    if (['true', 't', '1', '对', '正确', '√', 'yes'].includes(norm)) {
      return { displayAnswer: '正确（√）', blankAnswers: ['√'], choiceAnswerShort: '√' };
    }
    if (['false', 'f', '0', '错', '错误', '×', 'no'].includes(norm)) {
      return { displayAnswer: '错误（×）', blankAnswers: ['×'], choiceAnswerShort: '×' };
    }
    const raw = (question.answer ?? '').trim();
    return { displayAnswer: raw, blankAnswers: raw ? [raw] : [], choiceAnswerShort: raw };
  }

  const blanks = parseFillBlankData(question.structuredData ?? null);
  if (question.questionType === 'fill_blank') {
    if (blanks && blanks.blanks.length > 0) {
      const list = blanks.blanks.map((b) => b.answers[0] ?? '').filter((s) => s !== undefined);
      const display = blanks.blanks
        .map((b, idx) => (blanks.blanks.length > 1 ? `(${idx + 1}) ${b.answers.join(' / ')}` : b.answers.join(' / ')))
        .join('；');
      return { displayAnswer: display, blankAnswers: list, choiceAnswerShort: '' };
    }
    const raw = (question.answer ?? '').trim();
    // 支持分号、换行或 JSON 数组表示多空答案
    let parsedList: string[] = [];
    if (raw.startsWith('[') && raw.endsWith(']')) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) parsedList = arr.map((item) => String(item ?? '').trim());
      } catch {
        parsedList = [];
      }
    }
    if (parsedList.length === 0 && raw) {
      parsedList = raw.split(/\s*[;；\n]\s*/).map((s) => s.trim()).filter(Boolean);
    }
    return {
      displayAnswer: raw,
      blankAnswers: parsedList.length > 0 ? parsedList : (raw ? [raw] : []),
      choiceAnswerShort: '',
    };
  }

  const matching = parseMatchingData(question.structuredData ?? null);
  if (question.questionType === 'matching' && matching) {
    const text = matching.pairs.map((p) => `${p.left} → ${p.right}`).join('；');
    return { displayAnswer: text, blankAnswers: [text], choiceAnswerShort: '' };
  }

  const ordering = parseOrderingData(question.structuredData ?? null);
  if (question.questionType === 'ordering' && ordering) {
    const text = ordering.correct_order.join(' → ');
    return { displayAnswer: text, blankAnswers: [text], choiceAnswerShort: '' };
  }

  const numeric = parseNumericData(question.structuredData ?? null);
  if (question.questionType === 'numeric' && numeric) {
    const text = formatNumericAnswer(numeric);
    return { displayAnswer: text, blankAnswers: [text], choiceAnswerShort: '' };
  }

  const raw = (question.answer ?? '').trim();
  if (isChoiceQuestionType(question.questionType)) {
    const compact = raw.replace(/[^A-Za-z√×对错]/g, '').toUpperCase();
    return { displayAnswer: raw, blankAnswers: raw ? [raw] : [], choiceAnswerShort: compact || raw };
  }

  return { displayAnswer: raw, blankAnswers: raw ? [raw] : [], choiceAnswerShort: '' };
}

/** 识别题干文本中的填空占位符，并替换为结构化 blank_box 节点 */
const BLANK_PLACEHOLDER_RE = /_{3,}|＿{3,}|\[_{2,}\]|【\s*】|\(\s*_{2,}\s*\)|（\s*_{2,}\s*）/g;

/** 识别题干文本中的选择题/判断题作答括号占位符，并替换为结构化 choice_box 节点 */
const CHOICE_BRACKET_RE = /\(\s{1,}\)|（\s{1,}）|\(\s*\)|（\s*）/g;

function injectBlankBoxesIntoRuns(
  runs: HandoutInlineNode[],
  blankAnswers: string[],
  showAnswer: boolean,
  score: number,
  counter: { index: number },
): HandoutInlineNode[] {
  const out: HandoutInlineNode[] = [];
  for (const run of runs) {
    if (run.kind !== 'text') {
      if (run.kind === 'math' && /^\\underline\{[\s\\quad\\,;~]*\}$/.test(run.latex.trim())) {
        const idx = counter.index++;
        out.push({
          kind: 'blank_box',
          blankIndex: idx,
          answer: blankAnswers[idx] ?? '',
          showAnswer,
          minWidth: 24,
          score,
        });
      } else {
        out.push(run);
      }
      continue;
    }
    BLANK_PLACEHOLDER_RE.lastIndex = 0;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = BLANK_PLACEHOLDER_RE.exec(run.text)) !== null) {
      if (match.index > last) {
        out.push({ ...run, text: run.text.slice(last, match.index) });
      }
      const idx = counter.index++;
      out.push({
        kind: 'blank_box',
        blankIndex: idx,
        answer: blankAnswers[idx] ?? '',
        showAnswer,
        minWidth: Math.max(20, Math.min(48, match[0].length * 4)),
        score,
      });
      last = match.index + match[0].length;
    }
    if (last < run.text.length) {
      out.push({ ...run, text: run.text.slice(last) });
    }
  }
  return out;
}

function injectChoiceBoxIntoBlocks(
  blocks: HandoutBlockIR[],
  choiceKind: 'single' | 'multi' | 'judge',
  optionsCode: string,
  answer: string,
  showAnswer: boolean,
  score: number,
): void {
  // 从最后一个正文段落的最后一个匹配括号开始替换，避免误伤题干中普通函数括号 f(x)
  for (let bi = blocks.length - 1; bi >= 0; bi--) {
    const block = blocks[bi];
    if (block.kind !== 'paragraph') continue;
    for (let ri = block.runs.length - 1; ri >= 0; ri--) {
      const run = block.runs[ri];
      if (run.kind !== 'text') continue;
      CHOICE_BRACKET_RE.lastIndex = 0;
      let lastMatch: RegExpExecArray | null = null;
      let m: RegExpExecArray | null;
      while ((m = CHOICE_BRACKET_RE.exec(run.text)) !== null) {
        lastMatch = m;
      }
      if (lastMatch) {
        const before = run.text.slice(0, lastMatch.index);
        const after = run.text.slice(lastMatch.index + lastMatch[0].length);
        const replacement: HandoutInlineNode[] = [];
        if (before) replacement.push({ ...run, text: before });
        replacement.push({
          kind: 'choice_box',
          choiceKind,
          options: optionsCode,
          answer,
          showAnswer,
          score,
        });
        if (after) replacement.push({ ...run, text: after });
        block.runs.splice(ri, 1, ...replacement);
        return;
      }
    }
  }

  // 若题干末尾没有空白括号，则追加到首个段落末尾（或新建段落）
  const targetPara = blocks.find((b) => b.kind === 'paragraph');
  const boxNode: HandoutInlineNode = {
    kind: 'choice_box',
    choiceKind,
    options: optionsCode,
    answer,
    showAnswer,
    score,
  };
  if (targetPara && targetPara.kind === 'paragraph') {
    targetPara.runs.push({ kind: 'text', text: ' ' }, boxNode);
  } else {
    blocks.push({ kind: 'paragraph', runs: [boxNode] });
  }
}

function injectBlankBoxesIntoBlocks(
  blocks: HandoutBlockIR[],
  blankAnswers: string[],
  showAnswer: boolean,
  score: number,
): void {
  const counter = { index: 0 };
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      block.runs = injectBlankBoxesIntoRuns(block.runs, blankAnswers, showAnswer, score, counter);
    }
  }
  const expectedCount = Math.max(1, blankAnswers.length);
  if (counter.index === 0) {
    const targetPara = [...blocks].reverse().find((b) => b.kind === 'paragraph');
    const extras: HandoutInlineNode[] = [];
    for (let i = 0; i < expectedCount; i++) {
      if (i > 0) extras.push({ kind: 'text', text: '，' });
      else extras.push({ kind: 'text', text: ' ' });
      extras.push({
        kind: 'blank_box',
        blankIndex: i,
        answer: blankAnswers[i] ?? '',
        showAnswer,
        minWidth: 24,
        score,
      });
    }
    if (targetPara && targetPara.kind === 'paragraph') {
      targetPara.runs.push(...extras);
    } else {
      blocks.push({ kind: 'paragraph', runs: extras });
    }
  }
}

function resolveOptionColumns(
  options: QuestionOption[],
  mode: HandoutFormatOptions['optionLayout'],
  pageColumns: 1 | 2,
): 1 | 2 | 4 {
  if (mode === '1col') return 1;
  if (mode === '2col') return 2;
  if (mode === '4col') return 4;
  if (options.length === 0) return 1;

  const hasBlockContent = options.some(
    (o) =>
      o.content.includes('\n')
      || o.content.includes('![')
      || o.content.includes('```')
      || o.content.includes('$$'),
  );
  if (hasBlockContent) return 1;

  const maxLen = Math.max(
    ...options.map((o) =>
      o.content
        .replace(/\\(?:frac|sqrt|overrightarrow|vec|left|right|text|mathrm|ce)\b/g, 'xx')
        .replace(/[{}$\\]/g, '')
        .trim().length,
    ),
  );
  if (pageColumns === 2) {
    if (maxLen <= 8 && options.length === 4) return 4;
    if (maxLen <= 18) return 2;
    return 1;
  }
  if (maxLen <= 14 && options.length === 4) return 4;
  if (maxLen <= 30) return 2;
  return 1;
}

function buildQuestionMetaRuns(q: HandoutQuestionItem, options: HandoutFormatOptions): HandoutInlineNode[] {
  const badges: string[] = [];
  if (options.showQuestionTypeBadge) {
    badges.push(`[${QUESTION_TYPE_ZH_LABELS[q.questionType] ?? '题目'}]`);
  }
  if (options.showDifficultyBadge && q.difficulty) {
    badges.push(`[难度:${DIFFICULTY_ZH_LABELS[q.difficulty] ?? q.difficulty}]`);
  }
  if (options.showOriginalLabel && q.questionLabel) {
    badges.push(`[原题号:${q.questionLabel}]`);
  }
  if (options.showScorePlaceholder) {
    const scoreText = q.score ? `(${q.score}分)` : '(　分)';
    badges.push(scoreText);
  }
  if (options.showTagBadges && q.tags.length > 0) {
    badges.push(`#${q.tags.slice(0, 4).join(' #')}`);
  }
  if (badges.length === 0) return [];
  return [{ kind: 'text', text: badges.join('  '), color: '#6b7280' }];
}

function buildQuestionImagesBlocks(
  images: HandoutQuestionItem['images'],
  targetRole: 'question' | 'explanation',
): HandoutBlockIR[] {
  const filtered = images.filter((img) => {
    if (isSourceQuestionImage(img)) return false;
    if (targetRole === 'explanation') return img.role === 'explanation';
    return img.role !== 'explanation' && img.role !== 'material';
  });
  return filtered.map((img) => ({
    kind: 'image_block' as const,
    assetKey: `attachment://${img.id}`,
    src: `attachment://${img.id}`,
    alt: img.name || '插图',
    maxWidthMm: 95,
  }));
}

interface SectionGroupBucket {
  key: string;
  title: string;
  questions: HandoutQuestionItem[];
}

function groupQuestions(
  questions: HandoutQuestionItem[],
  groupBy: HandoutFormatOptions['groupBy'],
): SectionGroupBucket[] {
  if (groupBy === 'none') {
    return [{ key: 'all', title: '', questions }];
  }

  if (groupBy === 'knowledge_point') {
    const map = new Map<string, SectionGroupBucket>();
    const uncategorized: HandoutQuestionItem[] = [];
    for (const q of questions) {
      const kp = resolvePrimaryKnowledgePoint(q);
      if (!kp) {
        uncategorized.push(q);
        continue;
      }
      const key = `kp:${kp}`;
      const bucket = map.get(key);
      if (bucket) bucket.questions.push(q);
      else map.set(key, { key, title: kp, questions: [q] });
    }
    const buckets = [...map.values()];
    if (uncategorized.length > 0) {
      buckets.push({
        key: 'kp:__uncategorized__',
        title: '未分类知识点',
        questions: uncategorized,
      });
    }
    return buckets;
  }

  if (groupBy === 'source') {
    const map = new Map<string, SectionGroupBucket>();
    for (const q of questions) {
      const key = q.paperId ? `paper:${q.paperId}` : `exam:${q.examId}`;
      const title = q.paperTitle ? `${q.examName} · ${q.paperTitle}` : q.examName;
      const bucket = map.get(key);
      if (bucket) bucket.questions.push(q);
      else map.set(key, { key, title, questions: [q] });
    }
    return [...map.values()];
  }

  // groupBy === 'question_type'
  const byType = new Map<QuestionType, HandoutQuestionItem[]>();
  for (const q of questions) {
    const arr = byType.get(q.questionType) ?? [];
    arr.push(q);
    byType.set(q.questionType, arr);
  }
  const buckets: SectionGroupBucket[] = [];
  for (const qt of QUESTION_TYPE_ORDER) {
    const list = byType.get(qt as QuestionType);
    if (!list || list.length === 0) continue;
    buckets.push({
      key: `type:${qt}`,
      title: QUESTION_TYPE_ZH_LABELS[qt as QuestionType] ?? '其他题型',
      questions: list,
    });
  }
  return buckets;
}

export function assembleHandoutIR(
  questions: HandoutQuestionItem[],
  options: HandoutFormatOptions,
  templateId: HandoutDocumentIR['templateId'],
): HandoutDocumentIR {
  const template = getHandoutTemplate(templateId);
  const pageSetup = computePageSetup(options);
  const buckets = groupQuestions(questions, options.groupBy);

  const tocEntries: HandoutTocEntry[] = [];
  const sections: HandoutSectionIR[] = [];
  const mainBlocks: HandoutBlockIR[] = [];
  const appendixBlocks: HandoutBlockIR[] = [];

  // 1. 封面/卷首大标题区
  mainBlocks.push({
    kind: 'heading',
    id: 'doc-title',
    level: 1,
    text: options.title.trim() || '未命名讲义',
    subtitle: [options.subjectLabel.trim(), options.subtitle.trim()].filter(Boolean).join(' · ') || undefined,
    align: 'center',
    includeInToc: false,
  });

  if (options.showStudentInfoBar) {
    mainBlocks.push({
      kind: 'paragraph',
      align: 'center',
      role: 'meta',
      runs: [
        { kind: 'text', text: '学校：____________　班级：__________　姓名：__________　学号：__________　得分：______' },
      ],
    });
  }

  if (options.showExamNotice && options.examNoticeText.trim()) {
    mainBlocks.push({
      kind: 'paragraph',
      role: 'notice',
      runs: [{ kind: 'text', text: options.examNoticeText.trim(), color: '#4b5563' }],
    });
  }

  // 2. 逐节组装题目
  let globalIndex = 0;
  const allAssembledQuestions: HandoutQuestionIR[] = [];
  const showAnswerInline = options.answerOutputMode === 'inline_in_blank';
  const showAnswerAfter = options.answerOutputMode === 'after_each_question';
  const showAnswerLastPage = options.answerOutputMode === 'last_page';
  const showExplanationAfter = options.explanationOutputMode === 'after_each_question';
  const showExplanationLastPage = options.explanationOutputMode === 'last_page';

  buckets.forEach((bucket, sectionIdx) => {
    const sectionId = `sec-${sectionIdx + 1}`;
    const cnNum = toChineseSectionNumber(sectionIdx);
    const sectionTitle = bucket.title
      ? `${cnNum}、${bucket.title}（共 ${bucket.questions.length} 题）`
      : '';

    if (sectionTitle) {
      tocEntries.push({
        id: sectionId,
        title: sectionTitle,
        level: 1,
        questionCount: bucket.questions.length,
      });
      mainBlocks.push({
        kind: 'heading',
        id: sectionId,
        level: 2,
        text: sectionTitle,
        includeInToc: true,
        align: 'left',
      });
    }

    // 统计本节内共享材料引用
    const materialUses = new Map<string, number[]>();
    const localNumbers = new Map<string, number>();
    bucket.questions.forEach((q, localIdx) => {
      const displayNo = options.numberingMode === 'per_section' ? localIdx + 1 : globalIndex + localIdx + 1;
      localNumbers.set(q.id, displayNo);
      q.materials?.forEach((m) => {
        const list = materialUses.get(m.id) ?? [];
        list.push(displayNo);
        materialUses.set(m.id, list);
      });
    });

    const emittedMaterials = new Set<string>();
    const sectionMaterials: HandoutSectionIR['materials'] = [];
    const sectionQuestions: HandoutQuestionIR[] = [];

    bucket.questions.forEach((q, localIdx) => {
      globalIndex += 1;
      const displayNumber = options.numberingMode === 'per_section' ? localIdx + 1 : globalIndex;

      // 2.1 共享材料去重插入
      q.materials?.forEach((mat) => {
        if (emittedMaterials.has(mat.id)) return;
        emittedMaterials.add(mat.id);
        const refs = materialUses.get(mat.id) ?? [displayNumber];
        const matLabel = refs.length > 1
          ? `阅读材料（适用于第 ${refs[0]}–${refs[refs.length - 1]} 题）`
          : `阅读材料（适用于第 ${refs[0]} 题）`;
        const matBlocks: HandoutBlockIR[] = [
          ...parseMarkdownToBlocks(mat.content || ''),
          ...(mat.images ?? []).map((img) => ({
            kind: 'image_block' as const,
            assetKey: `attachment://${img.id}`,
            src: `attachment://${img.id}`,
            alt: img.name || '材料配图',
            maxWidthMm: 110,
          })),
        ];
        sectionMaterials.push({ id: mat.id, questionNumbers: refs, blocks: matBlocks });
        mainBlocks.push({
          kind: 'callout',
          variant: 'material',
          label: matLabel,
          blocks: matBlocks,
        });
      });

      // 2.2 解析题干与结构化答案
      const { displayAnswer, blankAnswers, choiceAnswerShort } = normalizeQuestionAnswer(q);
      const qBlocks = parseMarkdownToBlocks(q.content || '');
      if (qBlocks.length === 0) {
        qBlocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: '' }] });
      }

      // 将题号与元信息前缀合入第一段（保持考试卷自然紧凑排版）
      const metaRuns = buildQuestionMetaRuns(q, options);
      const prefixRuns: HandoutInlineNode[] = [
        { kind: 'text', text: `${displayNumber}. `, bold: true },
        ...(metaRuns.length > 0 ? [...metaRuns, { kind: 'text' as const, text: ' ' }] : []),
      ];
      if (qBlocks[0].kind === 'paragraph') {
        qBlocks[0].runs = [...prefixRuns, ...qBlocks[0].runs];
      } else {
        qBlocks.unshift({ kind: 'paragraph', runs: prefixRuns });
      }

      // 2.3 注入原生选择题括号对象（esChoiBox）或原生填空对象（esBlankBox）
      const choiceKind = getChoiceKind(q.questionType);
      const choiceOptionsCode = choiceKind === 'judge'
        ? '√×'
        : (q.options.map((o) => o.key.trim()).join('') || 'ABCD');

      if (choiceKind) {
        injectChoiceBoxIntoBlocks(
          qBlocks,
          choiceKind,
          choiceOptionsCode,
          choiceAnswerShort,
          showAnswerInline,
          q.score ?? 0,
        );
      } else if (q.questionType === 'fill_blank' || q.questionType === 'numeric') {
        injectBlankBoxesIntoBlocks(qBlocks, blankAnswers, showAnswerInline, q.score ?? 0);
      }

      // 2.4 题目图片
      qBlocks.push(...buildQuestionImagesBlocks(q.images, 'question'));

      // 2.5 选择题选项网格
      if (q.options && q.options.length > 0 && q.questionType !== 'true_false') {
        const optCols = resolveOptionColumns(q.options, options.optionLayout, pageSetup.columns);
        qBlocks.push({
          kind: 'option_grid',
          columns: optCols,
          options: q.options.map((opt) => ({
            key: opt.key,
            runs: parseMarkdownInline(opt.content || ''),
          })),
        });
      }

      // 2.6 配对题 / 排序题结构化展示
      const matching = parseMatchingData(q.structuredData ?? null);
      if (q.questionType === 'matching' && matching) {
        const rowCount = Math.max(matching.left.length, matching.right.length);
        const rows: HandoutInlineNode[][][] = [];
        for (let r = 0; r < rowCount; r++) {
          const left = matching.left[r];
          const right = matching.right[r];
          rows.push([
            left ? parseMarkdownInline(`${left.key}. ${left.content}`) : [{ kind: 'text', text: '' }],
            right ? parseMarkdownInline(`${right.key}. ${right.content}`) : [{ kind: 'text', text: '' }],
          ]);
        }
        qBlocks.push({
          kind: 'table',
          headers: [[{ kind: 'text', text: '左栏', bold: true }], [{ kind: 'text', text: '右栏', bold: true }]],
          rows,
          compact: true,
        });
      }

      const ordering = parseOrderingData(q.structuredData ?? null);
      if (q.questionType === 'ordering' && ordering) {
        qBlocks.push({
          kind: 'option_grid',
          columns: 1,
          options: ordering.items.map((item) => ({
            key: item.key,
            runs: parseMarkdownInline(item.content || ''),
          })),
        });
      }

      // 2.7 复盘勾选框（错题刷题本）
      if (options.showReviewCheckboxes) {
        qBlocks.push({
          kind: 'paragraph',
          role: 'review_check',
          runs: [
            { kind: 'text', text: '复盘状态：□ 已掌握　□ 需二刷　□ 易错点：________________________', color: '#4b5563' },
          ],
        });
      }

      // 2.8 解答题 / 主观题作答区（含 inline_in_blank 填入答案模式）
      const safeDisplayAnswer = displayAnswer ? ensureLatexMathDelimiters(displayAnswer) : '';
      const parsedAnswerBlocks: HandoutBlockIR[] = safeDisplayAnswer
        ? parseMarkdownToBlocks(safeDisplayAnswer)
        : [];
      const parsedExplanationBlocks: HandoutBlockIR[] = [
        ...(q.explanation ? parseMarkdownToBlocks(q.explanation) : []),
        ...buildQuestionImagesBlocks(q.images, 'explanation'),
      ];

      if (isSubjectiveQuestionType(q.questionType)) {
        if (showAnswerInline && parsedAnswerBlocks.length > 0) {
          qBlocks.push({
            kind: 'answer_box',
            prompt: '参考解答：',
            blankLines: Math.max(2, options.answerBlankLines),
            bordered: options.answerSpaceMode === 'box',
            answerBlocks: parsedAnswerBlocks,
          });
        } else if (options.answerSpaceMode === 'box') {
          qBlocks.push({
            kind: 'answer_box',
            prompt: '解：',
            blankLines: Math.max(2, options.answerBlankLines),
            bordered: true,
          });
        } else if (options.answerSpaceMode === 'lines') {
          qBlocks.push({
            kind: 'spacer',
            lines: Math.max(2, options.answerBlankLines),
          });
        }
      }

      // 2.9 紧跟每题后面的答案 / 解析 / 个人笔记
      const inlineAnswerBlocks: HandoutBlockIR[] = [];
      const inlineExplanationBlocks: HandoutBlockIR[] = [];

      if (showAnswerAfter && displayAnswer) {
        inlineAnswerBlocks.push({
          kind: 'callout',
          variant: 'answer',
          label: '【答案】',
          color: template.answerColor,
          blocks: parsedAnswerBlocks,
        });
      }
      if (showExplanationAfter && parsedExplanationBlocks.length > 0) {
        inlineExplanationBlocks.push({
          kind: 'callout',
          variant: 'explanation',
          label: '【解析】',
          color: template.explanationColor,
          blocks: parsedExplanationBlocks,
        });
      }
      if (options.showUserNote && q.userNote?.trim()) {
        inlineExplanationBlocks.push({
          kind: 'callout',
          variant: 'note',
          label: '【笔记】',
          color: '#4b5563',
          blocks: parseMarkdownToBlocks(q.userNote.trim()),
        });
      }

      // 2.10 文末最后一页答案/解析块
      const appendixAnswerBlocks: HandoutBlockIR[] = [];
      const appendixExplanationBlocks: HandoutBlockIR[] = [];
      if (showAnswerLastPage && displayAnswer) {
        appendixAnswerBlocks.push(...parsedAnswerBlocks);
      }
      if (showExplanationLastPage && parsedExplanationBlocks.length > 0) {
        appendixExplanationBlocks.push(...parsedExplanationBlocks);
      }

      mainBlocks.push(...qBlocks, ...inlineAnswerBlocks, ...inlineExplanationBlocks);

      const qIr: HandoutQuestionIR = {
        questionId: q.id,
        displayNumber,
        question: q,
        normalizedAnswer: displayAnswer,
        blankAnswers,
        choiceKind,
        choiceOptionsCode,
        blocks: qBlocks,
        inlineAnswerBlocks,
        inlineExplanationBlocks,
        appendixAnswerBlocks,
        appendixExplanationBlocks,
      };
      sectionQuestions.push(qIr);
      allAssembledQuestions.push(qIr);
    });

    sections.push({
      id: sectionId,
      title: sectionTitle,
      level: 1,
      questions: sectionQuestions,
      materials: sectionMaterials,
    });
  });

  // 3. 构建最后一页：参考答案与解析（当任一选择 last_page 时）
  const hasAppendixAnswers = showAnswerLastPage && allAssembledQuestions.some((q) => q.normalizedAnswer);
  const hasAppendixExplanations = showExplanationLastPage && allAssembledQuestions.some((q) => q.appendixExplanationBlocks.length > 0);

  if (hasAppendixAnswers || hasAppendixExplanations) {
    const appendixTitle = hasAppendixAnswers && hasAppendixExplanations
      ? '参考答案与详细解析'
      : hasAppendixAnswers
        ? '参考答案'
        : '试题详细解析';

    tocEntries.push({
      id: 'sec-appendix',
      title: appendixTitle,
      level: 1,
    });

    appendixBlocks.push({
      kind: 'heading',
      id: 'sec-appendix',
      level: 2,
      text: appendixTitle,
      pageBreakBefore: true,
      includeInToc: true,
      align: 'center',
    });

    // 若存在多道选择题，在最后一页顶部生成紧凑选择题速查表
    const choiceItems = hasAppendixAnswers
      ? allAssembledQuestions.filter((q) => q.choiceKind && q.normalizedAnswer)
      : [];
    if (choiceItems.length >= 2) {
      const perRow = Math.min(10, Math.max(5, choiceItems.length));
      for (let start = 0; start < choiceItems.length; start += perRow) {
        const slice = choiceItems.slice(start, start + perRow);
        appendixBlocks.push({
          kind: 'table',
          headers: [
            [{ kind: 'text', text: '题号', bold: true }],
            ...slice.map((q) => [{ kind: 'text' as const, text: String(q.displayNumber), bold: true }]),
          ],
          rows: [
            [
              [{ kind: 'text', text: '答案', bold: true, color: template.answerColor }],
              ...slice.map((q) => [
                {
                  kind: 'text' as const,
                  text: q.question.questionType === 'true_false'
                    ? (q.blankAnswers[0] || q.normalizedAnswer)
                    : (q.normalizedAnswer.replace(/[^A-Za-z√×]/g, '') || q.normalizedAnswer),
                  bold: true,
                  color: template.answerColor,
                },
              ]),
            ],
          ],
          compact: true,
        });
      }
    }

    // 逐题列出详细答案与解析（选择题如果仅有答案且已进速查表且无解析，则避免重复啰嗦）
    const choiceIdsInTable = new Set(choiceItems.length >= 2 ? choiceItems.map((c) => c.questionId) : []);
    for (const qIr of allAssembledQuestions) {
      const needAns = hasAppendixAnswers && qIr.normalizedAnswer && (!choiceIdsInTable.has(qIr.questionId) || hasAppendixExplanations);
      const needExp = hasAppendixExplanations && qIr.appendixExplanationBlocks.length > 0;
      if (!needAns && !needExp) continue;

      if (needAns) {
        const firstBlock = qIr.appendixAnswerBlocks[0];
        if (firstBlock && firstBlock.kind === 'paragraph') {
          appendixBlocks.push({
            kind: 'paragraph',
            role: 'answer',
            runs: [
              { kind: 'text', text: `${qIr.displayNumber}. `, bold: true },
              { kind: 'text', text: '【答案】', bold: true, color: template.answerColor },
              ...firstBlock.runs,
            ],
          });
          appendixBlocks.push(...qIr.appendixAnswerBlocks.slice(1));
        } else {
          appendixBlocks.push({
            kind: 'paragraph',
            role: 'answer',
            runs: [
              { kind: 'text', text: `${qIr.displayNumber}. `, bold: true },
              { kind: 'text', text: '【答案】', bold: true, color: template.answerColor },
            ],
          });
          appendixBlocks.push(...qIr.appendixAnswerBlocks);
        }
      }

      if (needExp) {
        const firstExp = qIr.appendixExplanationBlocks[0];
        if (firstExp && firstExp.kind === 'paragraph') {
          appendixBlocks.push({
            kind: 'paragraph',
            role: 'explanation',
            runs: [
              ...(!needAns ? [{ kind: 'text' as const, text: `${qIr.displayNumber}. `, bold: true }] : []),
              { kind: 'text', text: '【解析】', bold: true, color: template.explanationColor },
              ...firstExp.runs,
            ],
          });
          appendixBlocks.push(...qIr.appendixExplanationBlocks.slice(1));
        } else {
          appendixBlocks.push({
            kind: 'paragraph',
            role: 'explanation',
            runs: [
              ...(!needAns ? [{ kind: 'text' as const, text: `${qIr.displayNumber}. `, bold: true }] : []),
              { kind: 'text', text: '【解析】', bold: true, color: template.explanationColor },
            ],
          });
          appendixBlocks.push(...qIr.appendixExplanationBlocks);
        }
      }
    }
  }

  return {
    templateId,
    template,
    options,
    pageSetup,
    tocEntries,
    sections,
    blocks: [...mainBlocks, ...appendixBlocks],
    appendixBlocks,
    totalQuestions: questions.length,
  };
}
