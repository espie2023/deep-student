export type PageRef = {
  hash: string;
  name: string;
  role: string;
  rotation?: number;
  width?: number;
  height?: number;
  hasFacts?: boolean;
  factModel?: string;
  /** Runtime URL served by backend (`/api/teaching/diagnoses/page?...`) or local object/data URL for unsaved draft. */
  imageUrl?: string;
  /** Legacy inline base64 data URL (kept optional for backward compatibility with pre-V0.7 drafts). */
  image?: string;
  /** Legacy OCR field kept optional so older records remain readable without crashing. */
  ocr?: { text: string; engine: string; figures?: unknown[] };
};

export type Page = PageRef;

export type MarkKind =
  | 'deduction'
  | 'score'
  | 'check'
  | 'cross'
  | 'slash'
  | 'total'
  | 'comment'
  | 'other';

export type MarkScope = 'exam' | 'group' | 'question' | 'subquestion';

export type MarkToken = {
  raw: string;
  color?: string;
  kind: MarkKind;
  value: number | null;
  scope: MarkScope;
  subLabel?: string;
  note?: string;
};

export type ExtractedZone = {
  name: string;
  ids: string[];
  gradingStyle: 'only_wrong' | 'deduction' | 'score' | 'mixed' | 'unmarked';
  wrongIds: string[];
  groupDeduction: number | null;
  groupScore: number | null;
  perItemMax?: number | null;
  zoneTotalMax?: number | null;
  page: number;
  clear: boolean;
  evidence: string;
};

export type ExtractedItem = {
  id: string;
  cardId: string;
  type: string;
  max: number | null;
  stemSummary: string;
  studentAnswer: string;
  answerState: '已作答' | '空白' | '不清' | '缺失';
  marks: MarkToken[];
  keyText: string;
  keyPage: number | null;
  hasDrawing?: boolean;
  drawingNote?: string;
  ambiguity?: string;
};

export type PageFacts = {
  page: number;
  hash: string;
  roleDetected: string;
  studentHint: string;
  reportedTotal: number | null;
  zones: ExtractedZone[];
  items: ExtractedItem[];
  notes: string;
};

export type InlineEdit = {
  id: string;
  answer?: string;
  score?: number | null;
  max?: number | null;
  topic?: string;
  markMeaning?: string;
  confirmOk?: boolean;
  note?: string;
};

export type RevisionPatch = {
  id: string;
  answer?: string;
  score?: number | null;
  max?: number | null;
  topic?: string;
  markMeaning?: string;
  confirmOk?: boolean;
  source: string;
  note?: string;
  ambiguous?: string;
};

export type RequestAuditEntry = {
  requestId: string;
  stage: 'extract_facts' | 'parse_revisions' | 'grade_and_diagnose';
  model: string;
  batchIndex?: number;
  pages?: number[];
  imageCount: number;
  cacheHits?: number;
  retries: number;
  durationMs: number;
  usage: {
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
  } | null;
  status: 'ok' | 'error' | 'cancelled';
  error?: string;
};

export type LocalMarkResolution = {
  id: string;
  max: number | null;
  score: number | null;
  locked: boolean;
  source: string;
  mark: string;
  why: string;
  issue: string;
  answer?: string;
  answerState?: string;
};

export type Row = {
  id: string;
  card: string;
  pages: number[];
  examPages?: number[];
  cardPages?: number[];
  keyPages?: number[];
  type: string;
  answer: string;
  key: string;
  mark: string;
  source: string;
  max: number | null;
  score: number | null;
  topic: string;
  ability: string;
  cause: string;
  why: string;
  issue: string;
  method: string;
  knowledgeNote?: string;
  aiGraded?: boolean;
  originalAnswer?: string;
  originalScore?: number | null;
  revised?: boolean;
};

export type Plan = { task: string; tag?: string; problem: string; method?: string; goal: string; gain: string };

export type Analysis = {
  reported: number | null;
  confirmed: number | null;
  full: number | null;
  issues: string[];
  zoneSummaries?: string[];
  aiSubjectiveIds?: string[];
  headline: string;
  summary: string;
  rows: Row[];
  plans: Plan[];
  audit?: RequestAuditEntry[];
  pageSummaries?: Array<{ page: number; name: string; role: string; summary: string }>;
};

export type Version = {
  a: Analysis;
  model: string;
  textModel?: string;
  visual: boolean;
  template: string;
  target: string;
  teacher: string;
  inlineEdits?: InlineEdit[];
  png: boolean;
  html: boolean;
  date: string;
  log: string;
  failed?: string[];
  title: string;
};

export type BackgroundJobState = {
  jobId: string;
  running: boolean;
  stage: 'queued' | 'extract_facts' | 'parse_revisions' | 'reconcile_local' | 'grade_and_diagnose' | 'finalize' | 'done' | 'error' | 'cancelled';
  stageLabel: string;
  processedPages: number;
  totalPages: number;
  cacheHits: number;
  sentImages: number;
  error?: string;
  updatedAt: string;
  revision?: number;
};

export type Draft = {
  title: string;
  subjectId: string;
  subject: string;
  student: string;
  exam: string;
  grade: string;
  region?: string;
  examDate?: string;
  target: string;
  template: string;
  pages: PageRef[];
  history: Version[];
  status?: string;
  png: boolean;
  html: boolean;
  activeJob?: BackgroundJobState | null;
};

export const guides: Record<string, string> = {
  语文: '积累运用、古诗文、现代文、综合表达、作文。默写区分识别疑点，阅读按要点接受等价表达。作文按立意、选材、结构、语言及书写评析，只有总分时不虚构分项分。',
  数学: '代数、几何、函数、统计概率。核查等价解、定义域、步骤、证明和作图痕迹。',
  英语: '听力、词汇、语法、阅读、写作。按上下文接受合理表达，缺听力材料时不得猜测。',
  物理: '概念、实验、受力分析、建模与单位换算。核对电路图、读数和有效数字。',
  化学: '实验探究、反应原理、方程配平和计算，检查条件与物质状态。',
  历史: '时序、史实辨析、材料提取、史论结合与论证。',
  地理: '区域定位、图表判读、空间关系和综合解释。',
  自定义: '按本卷实际考查内容归类。',
};

const str = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);

export const round = (v: number) => Math.round(v * 10000) / 10000;

export function pct(a: number, b: number) {
  return b > 0 ? ((a * 100) / b).toFixed(1) + '%' : '暂无依据';
}

export function cardNumber(value: string) {
  return /^\d{6,}$/.test(value.trim()) ? '' : value;
}

export function visibleMark(value: string) {
  return /^(对|错|正确|错误)$/.test(value.trim()) ? '未提供具体卷面标记' : value;
}

/** Infer initial page role from filename; combined files (e.g. "试卷及答题卡.pdf") defer to per-page VLM detection. */
export function guessRoleFromFileName(fileName: string): string {
  const hasCard = /答题卡|卡/.test(fileName);
  const hasExam = /试卷|问卷|试题|卷/.test(fileName);
  const hasKey = /答案|解析|评分/.test(fileName);
  const matchCount = Number(hasCard) + Number(hasExam) + Number(hasKey);
  if (matchCount !== 1) return '自动识别';
  if (hasCard) return '答题卡';
  if (hasKey) return '答案与批改';
  return '试卷';
}

/** Normalize question IDs across exam sheets and answer cards (e.g. "第 7 题" / "7." / "７、" -> "7"). */
export function normalizeQuestionId(raw: unknown): string {
  const s = str(raw)
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
  if (!s) return '';
  const stripped = s
    .replace(/^第\s*/u, '')
    .replace(/\s*题$/u, '')
    .replace(/[.、．:：]+$/u, '')
    .trim();
  return stripped || s;
}

/**
 * Deterministic single-item mark interpreter.
 * Distinguishes deduction marks (`-4` on max `8` => `4`, `-3` on max `8` => `5`)
 * from positive score marks (`+4` / `4分`), and restores check-only marks on deduction-style exams.
 */
export function restoreItemScoreFromMarks(
  max: number | null,
  marks: readonly MarkToken[],
  opts?: { examUsesDeduction?: boolean; answerComplete?: boolean },
): { score: number | null; source: string; why: string; issue: string; markText: string } {
  const usable = marks.filter((m) => m.scope === 'question' || m.scope === 'subquestion');
  const markText = usable.map((m) => [m.color, m.raw].filter(Boolean).join('')).join('、');
  if (!usable.length) {
    return { score: null, source: '', why: '', issue: '', markText: '' };
  }
  const deductions = usable.filter((m) => m.kind === 'deduction' && typeof m.value === 'number' && m.value >= 0);
  const positives = usable.filter((m) => m.kind === 'score' && typeof m.value === 'number' && m.value >= 0);
  const checks = usable.filter((m) => m.kind === 'check');
  const crosses = usable.filter((m) => m.kind === 'cross' || m.kind === 'slash');

  if (deductions.length && positives.length) {
    return {
      score: null,
      source: '原判待核对',
      why: `同题同时出现扣分与得分标记（${markText}）`,
      issue: '同题扣分与得分标记并存，请核对原判含义',
      markText,
    };
  }

  if (deductions.length) {
    if (max === null || max <= 0) {
      return {
        score: null,
        source: '原判待核对',
        why: `识别到扣分标记 ${markText}，但缺少该题满分`,
        issue: '缺少题目满分，无法按扣分换算得分',
        markText,
      };
    }
    const isSub = (m: MarkToken) => m.scope === 'subquestion' || Boolean(m.subLabel?.trim());
    const questionLevel = deductions.filter((m) => !isSub(m));
    const subLevel = deductions.filter((m) => isSub(m));
    if (questionLevel.length > 1) {
      return {
        score: null,
        source: '原判待核对',
        why: `整题层级出现多处扣分标记（${markText}），需确认是否归属不同小问`,
        issue: '多处扣分归属层级待核对',
        markText,
      };
    }
    if (questionLevel.length === 1 && subLevel.length > 0) {
      const qVal = Math.abs(questionLevel[0]!.value!);
      const subSum = round(subLevel.reduce((s, m) => s + Math.abs(m.value!), 0));
      if (qVal !== subSum) {
        return {
          score: null,
          source: '原判待核对',
          why: `整题扣分 −${qVal} 与小问扣分合计 −${subSum} 不一致`,
          issue: '整题扣分与小问扣分不一致，请核对',
          markText,
        };
      }
      const score = round(max - qVal);
      if (score < 0 || score > max) {
        return {
          score: null,
          source: '原判待核对',
          why: `扣分 ${qVal} 超出满分 ${max}`,
          issue: '扣分超出满分范围',
          markText,
        };
      }
      return {
        score,
        source: '教师原判',
        why: `满分 ${max}，原卷扣 ${qVal} 分（与小问扣分一致），计 ${score} 分`,
        issue: '',
        markText,
      };
    }
    const totalDed = round(deductions.reduce((s, m) => s + Math.abs(m.value!), 0));
    const score = round(max - totalDed);
    if (score < 0 || score > max) {
      return {
        score: null,
        source: '原判待核对',
        why: `扣分合计 ${totalDed} 超出满分 ${max}`,
        issue: '扣分超出满分范围',
        markText,
      };
    }
    return {
      score,
      source: '教师原判',
      why:
        subLevel.length > 1
          ? `满分 ${max}，各小问分别扣 ${subLevel.map((m) => Math.abs(m.value!)).join('、')}，合计扣 ${totalDed} 分，计 ${score} 分`
          : `满分 ${max}，原卷标记扣 ${totalDed} 分，计 ${score} 分`,
      issue: '',
      markText,
    };
  }

  if (positives.length) {
    if (positives.length > 1 && positives.every((m) => m.scope === 'question' && !m.subLabel?.trim())) {
      return {
        score: null,
        source: '原判待核对',
        why: `同题出现多处得分数字（${markText}）`,
        issue: '多处得分标记需确认层级',
        markText,
      };
    }
    const totalScore = round(positives.reduce((s, m) => s + Math.abs(m.value!), 0));
    if (max !== null && totalScore > max) {
      return {
        score: null,
        source: '原判待核对',
        why: `得分合计 ${totalScore} 超过满分 ${max}`,
        issue: '原判得分超出满分',
        markText,
      };
    }
    return {
      score: totalScore,
      source: '教师原判',
      why: `按原卷批分 ${markText} 计 ${totalScore} 分`,
      issue: '',
      markText,
    };
  }

  // Only check / cross without explicit numeric value
  if (checks.length && crosses.length) {
    return {
      score: null,
      source: '原判待核对',
      why: `仅见局部勾叉（${markText}），无明确分值`,
      issue: '局部勾叉无明确分值，需核对或按要点补评',
      markText,
    };
  }
  // Deduction-style exam: checkmarks only, zero crosses/slashes/deductions => full score by teacher's original mark
  // Safeguard: NEVER auto-grant full score if any check mark looks ambiguous/digit-like (e.g. "形似8"/"疑为")
  // or if the student answer itself indicates blank/missing sub-questions!
  // Avoid matching bare digits inside quoted student answers (e.g. "2.8 V") or "无扣分".
  const hasAmbiguousMark = checks.some((m) =>
    /形似|疑为|疑似|不确定|或为数字|像[489]|连笔[-−]?[489]|疑是扣/.test(`${m.raw} ${m.note ?? ''}`),
  );
  if (
    checks.length > 0 &&
    crosses.length === 0 &&
    !hasAmbiguousMark &&
    opts?.examUsesDeduction &&
    opts?.answerComplete !== false &&
    max !== null &&
    max > 0
  ) {
    return {
      score: max,
      source: '教师原判',
      why: `本卷采用扣分制，该题见教师批勾（${markText}）且无扣分或划错标记，按满分 ${max} 分计`,
      issue: '',
      markText,
    };
  }
  return {
    score: null,
    source: '',
    why: markText ? `原卷可见标记：${markText}` : '',
    issue: '',
    markText,
  };
}

/**
 * Deterministic local original-mark restorer & reconciler (Stage 3).
 * - Never treats an unmarked zone (no item marks and no group deduction/score) as all-correct.
 * - Verifies choice/fill group deductions strictly against marked wrong item sums.
 * - Never auto-balances reported total discrepancies.
 */
export function reconcileLocalMarks(
  pageFacts: readonly PageFacts[],
  revisions: readonly RevisionPatch[] = [],
): {
  resolutions: Map<string, LocalMarkResolution>;
  reportedTotal: number | null;
  zoneSummaries: string[];
  warnings: string[];
} {
  const resolutions = new Map<string, LocalMarkResolution>();
  const zoneSummaries: string[] = [];
  const warnings: string[] = [];
  let reportedTotal: number | null = null;

  const itemById = new Map<string, ExtractedItem & { pages: number[]; fromCard?: boolean }>();
  const zones: ExtractedZone[] = [];

  // Detect whether this diagnosis has formal Answer Card pages (`答题卡`).
  // When a formal Answer Card exists, Exam Sheet (`试卷`/`问卷`) pages supply stems/max/reportedTotal/keys,
  // while Answer Card pages are strictly authoritative for student answers, blank states, marks, and zones
  // (preventing post-exam red-pen corrections on the exam sheet from contaminating answer-card grading!).
  // Guard against combined PDFs (e.g. "试卷及答题卡.pdf") where older cached pages had roleDetected="答题卡"
  // despite page notes clearly identifying the page as a printed question sheet ("学科问卷第X页").
  const looksLikeQuestionPaperOnly = (pf: PageFacts) => {
    if (pf.roleDetected === '试卷' || (/试卷|问卷/.test(pf.roleDetected) && !/答题卡/.test(pf.roleDetected))) {
      return true;
    }
    const cleanedNotes = (pf.notes ?? '').replace(/问卷答题卡/g, '答题卡');
    return (
      /(?:学科)?(?:问卷|试卷)\s*第?\s*\d+\s*页|本页为[^。；\n]*(?:问卷|试卷)/.test(cleanedNotes) &&
      !/答题卡/.test(cleanedNotes)
    );
  };
  const isFormalCardPage = (pf: PageFacts) =>
    !looksLikeQuestionPaperOnly(pf) && (pf.roleDetected === '答题卡' || /答题卡/.test(pf.roleDetected));
  const isExamSheetPage = (pf: PageFacts) => looksLikeQuestionPaperOnly(pf);
  const hasFormalAnswerCard = pageFacts.some(isFormalCardPage);

  // Extract max-score metadata zones from exam sheets separately so they propagate `max` without injecting exam-sheet grading noise
  const maxOnlyZones: ExtractedZone[] = [];
  let lastMajorNumericId: number | null = null;
  const isOrphanContinuationZone = (name: string) => /延续|缺主项|续接|无主/.test(name || '');

  for (const pf of pageFacts) {
    if (reportedTotal === null && pf.reportedTotal !== null && Number.isFinite(pf.reportedTotal)) {
      reportedTotal = pf.reportedTotal;
    }
    const pageIsCard = isFormalCardPage(pf) || (!hasFormalAnswerCard && /作答/.test(pf.roleDetected));
    const pageIsExamOnly = hasFormalAnswerCard && isExamSheetPage(pf);
    const orphanZoneIds = new Set<string>();

    for (const z of pf.zones ?? []) {
      if (isOrphanContinuationZone(z.name)) {
        for (const zid of z.ids ?? []) orphanZoneIds.add(normalizeQuestionId(zid));
        continue;
      }
      if (pageIsExamOnly) maxOnlyZones.push(z);
      else zones.push(z);
    }

    for (const item of pf.items ?? []) {
      const id = normalizeQuestionId(item.id);
      if (!id) continue;
      const numericId = /^\d+$/.test(id) ? Number(id) : null;
      const existing = itemById.get(id);

      // Guard against cross-column / cross-page sub-question continuations (e.g. Q14's (6)(7)(8)
      // extracted as bare ids "6","7","8" colliding with MC/fill Q6, Q7, Q8 from page 1!).
      const hasMatchingSubLabel = (item.marks ?? []).some(
        (m) => (m.subLabel ?? '').replace(/[()（）\s]/g, '') === id,
      );
      const isOrphanSubContinuation =
        !pageIsExamOnly &&
        numericId !== null &&
        lastMajorNumericId !== null &&
        numericId < lastMajorNumericId &&
        Boolean(existing?.fromCard) &&
        (orphanZoneIds.has(id) ||
          hasMatchingSubLabel ||
          ((item.max === null || item.max <= 0) && Boolean(existing?.max && existing.max > 0)));

      if (isOrphanSubContinuation) {
        const parent = itemById.get(String(lastMajorNumericId));
        if (parent) {
          if (!parent.pages.includes(pf.page)) parent.pages.push(pf.page);
          const subPrefix = `(${id})`;
          const subAns = str(item.studentAnswer).trim();
          if (subAns && !parent.studentAnswer.includes(subPrefix)) {
            parent.studentAnswer = parent.studentAnswer
              ? `${parent.studentAnswer}；${subPrefix}${subAns}`
              : `${subPrefix}${subAns}`;
            if (parent.answerState === '缺失' || parent.answerState === '空白') {
              parent.answerState = item.answerState;
            }
          }
          for (const mk of item.marks ?? []) {
            parent.marks.push({
              ...mk,
              scope: 'subquestion',
              subLabel: mk.subLabel?.trim() || subPrefix,
            });
          }
        }
        continue;
      }

      if (!pageIsExamOnly && numericId !== null && !orphanZoneIds.has(id)) {
        if (lastMajorNumericId === null || numericId > lastMajorNumericId) {
          lastMajorNumericId = numericId;
        }
      }

      if (!existing) {
        itemById.set(id, {
          ...item,
          id,
          pages: [pf.page],
          fromCard: pageIsCard,
          // When formal answer card exists, do not treat exam-sheet scratch marks as official teacher grading marks
          marks: pageIsExamOnly ? [] : [...(item.marks ?? [])],
          studentAnswer: pageIsExamOnly ? '' : item.studentAnswer,
          answerState: pageIsExamOnly ? '缺失' : item.answerState,
        });
      } else {
        if (!existing.pages.includes(pf.page)) existing.pages.push(pf.page);
        const existingIsChoice = /选择|单选|多选/.test(existing.type || '');
        const incomingIsChoice = /选择|单选|多选/.test(item.type || '');
        const incomingIsSubjective = /解答|材料|综合|计算|作文/.test(item.type || '');
        if (pageIsCard && !existing.fromCard) {
          // Authoritative answer-card item overrides mismatched exam-sheet max/type (e.g. exam page 4 mislabeling Q18(2)(3) as Q14 max=12!)
          if (item.max !== null && item.max > 0) existing.max = item.max;
          if (item.type) existing.type = item.type;
        } else if (
          (existing.max === null || existing.max <= 0) &&
          item.max !== null &&
          item.max > 0 &&
          !(pageIsExamOnly && existingIsChoice && incomingIsSubjective)
        ) {
          existing.max = item.max;
        }
        if (!existing.cardId && item.cardId) existing.cardId = item.cardId;
        if (!existing.stemSummary && item.stemSummary && !(pageIsExamOnly && existingIsChoice && incomingIsSubjective)) {
          existing.stemSummary = item.stemSummary;
        }
        if (!existing.keyText && item.keyText) {
          existing.keyText = item.keyText;
          existing.keyPage = item.keyPage ?? pf.page;
        }
        // Only authoritative answer pages (or any page when no formal answer card exists) update answers & official marks
        if (!pageIsExamOnly) {
          if (pageIsCard || !existing.fromCard) {
            if (item.answerState !== '缺失') {
              existing.studentAnswer = item.studentAnswer;
              existing.answerState = item.answerState;
            }
            existing.fromCard = existing.fromCard || pageIsCard;
          }
          existing.marks = [...existing.marks, ...(item.marks ?? [])];
        }
        if (incomingIsChoice && !existingIsChoice && pageIsCard) {
          existing.type = item.type;
        }
      }
    }
  }

  // Propagate per-item max from section headers (both exam-sheet max zones and card zones) to member items missing max
  for (const z of [...maxOnlyZones, ...zones]) {
    const ids = (z.ids ?? []).map(normalizeQuestionId).filter(Boolean);
    if (!ids.length) continue;
    const inferredPerItem =
      typeof z.perItemMax === 'number' && z.perItemMax > 0
        ? z.perItemMax
        : typeof z.zoneTotalMax === 'number' && z.zoneTotalMax > 0 && Number.isInteger(z.zoneTotalMax / ids.length)
          ? z.zoneTotalMax / ids.length
          : null;
    const siblingMaxes = [
      ...new Set(
        ids
          .map((id) => itemById.get(id)?.max)
          .filter((m): m is number => typeof m === 'number' && m > 0),
      ),
    ];
    const fallbackMax = inferredPerItem ?? (siblingMaxes.length === 1 ? siblingMaxes[0]! : null);
    if (fallbackMax !== null) {
      for (const id of ids) {
        const m = itemById.get(id);
        if (m && (m.max === null || m.max <= 0)) m.max = fallbackMax;
      }
    }
  }

  // Detect whether the exam uses deduction-style grading (e.g. -6, -9, -4, -1)
  const examUsesDeduction =
    zones.some((z) => z.groupDeduction !== null && Math.abs(z.groupDeduction) > 0) ||
    [...itemById.values()].some((it) =>
      (it.marks ?? []).some((m) => m.kind === 'deduction' && typeof m.value === 'number' && m.value > 0),
    );

  // 1. Zone-level rules (choice / fill-in group deduction verification + unmarked zone safeguard)
  const zoneLockedIds = new Set<string>();
  // Prefer answer-card zones (zones that have groupDeduction / wrongIds) when same ids appear on both exam & card
  const sortedZones = [...zones].sort((a, b) => {
    const scoreOf = (z: ExtractedZone) =>
      (z.groupDeduction !== null ? 4 : 0) + ((z.wrongIds?.length ?? 0) > 0 ? 2 : 0) + (z.clear ? 1 : 0);
    return scoreOf(b) - scoreOf(a);
  });

  for (const z of sortedZones) {
    const ids = [...new Set((z.ids ?? []).map(normalizeQuestionId).filter(Boolean))];
    if (!ids.length) continue;
    // Multi-item group deduction logic only applies to multi-question zones (e.g. choice/fill groups);
    // single-question subjective zones (`ids.length === 1`) are handled accurately by per-item mark restoration below.
    if (ids.length < 2) {
      if (z.evidence) zoneSummaries.push(`${z.name || '单题'}（第 ${z.page} 页）：${z.evidence}`);
      continue;
    }
    if (ids.every((id) => zoneLockedIds.has(id))) continue;

    // Combine zone.wrongIds with any member item that visibly carries a cross/slash mark
    const itemMarkedWrong = ids.filter((id) =>
      (itemById.get(id)?.marks ?? []).some((m) => m.kind === 'cross' || m.kind === 'slash'),
    );
    const wrongIds = [...new Set([...(z.wrongIds ?? []).map(normalizeQuestionId).filter(Boolean), ...itemMarkedWrong])];
    const hasAnyEvidence =
      wrongIds.length > 0 ||
      z.groupDeduction !== null ||
      z.groupScore !== null ||
      ids.some((id) => (itemById.get(id)?.marks?.length ?? 0) > 0);

    // Unmarked zone safeguard: never assume all-correct when there is zero grading evidence.
    if (z.gradingStyle === 'unmarked' || !hasAnyEvidence) {
      zoneSummaries.push(`${z.name || '题组'}（第 ${ids.join('、')} 题）：未见批改标记，按未批改区处理`);
      continue;
    }

    const absGroupDed = z.groupDeduction !== null ? Math.abs(z.groupDeduction) : null;
    if (absGroupDed !== null && (z.gradingStyle === 'only_wrong' || z.gradingStyle === 'deduction' || z.gradingStyle === 'mixed' || wrongIds.length > 0)) {
      const members = ids.map((id) => itemById.get(id)).filter((x): x is ExtractedItem & { pages: number[] } => !!x);
      const allHaveMax = members.length === ids.length && members.every((m) => m.max !== null && m.max > 0);
      const wrongInside = wrongIds.every((id) => ids.includes(id));

      // First: check if member items carry explicit per-item marks (e.g. multi-blank fill-in-the-blank: Q8 ✓✓, Q9 ✓✓ -1, Q10 ✓✓ with groupDeduction=1)
      if (allHaveMax && members.some((m) => (m.marks ?? []).some((mk) => mk.kind === 'deduction' || mk.kind === 'check' || mk.kind === 'score'))) {
        const perItemRestored = members.map((m) => {
          const ansText = str(m.studentAnswer);
          const hasBlankSub = m.answerState !== '已作答' || /未作答|未填写|没有写出|空白/.test(ansText);
          return {
            m,
            r: restoreItemScoreFromMarks(m.max, m.marks ?? [], {
              examUsesDeduction,
              answerComplete: !hasBlankSub,
            }),
          };
        });
        const allResolvedCleanly = perItemRestored.every(({ r }) => r.score !== null && !r.issue);
        const perItemDedSum = allResolvedCleanly
          ? round(perItemRestored.reduce((s, { m, r }) => s + (m.max! - r.score!), 0))
          : null;
        if (allResolvedCleanly && perItemDedSum === absGroupDed) {
          zoneSummaries.push(
            `${z.name || '题组'}（第 ${ids[0]}–${ids[ids.length - 1]} 题，第 ${z.page} 页）：逐题原判扣分合计 ${perItemDedSum} 分，与整组扣 ${absGroupDed} 分核验一致`,
          );
          for (const { m, r } of perItemRestored) {
            zoneLockedIds.add(m.id);
            resolutions.set(m.id, {
              id: m.id,
              max: m.max,
              score: r.score,
              locked: true,
              source: r.source || '教师原判',
              mark: r.markText,
              why: r.why,
              issue: '',
              answer: m.answerState === '空白' ? '未作答' : m.studentAnswer,
              answerState: m.answerState,
            });
          }
          continue;
        }
      }

      // Skip all-or-nothing only_wrong verification for mixed/multi-blank zones when groupDeduction is not a whole-item choice deduction
      if (z.gradingStyle === 'mixed' && !members.every((m) => /选择|单选|多选|判断/.test(m.type || ''))) {
        if (z.evidence) zoneSummaries.push(`${z.name || '题组'}（第 ${z.page} 页）：${z.evidence}`);
        continue;
      }

      const dedSum = allHaveMax
        ? round(members.reduce((s, m) => s + (wrongIds.includes(m.id) ? m.max! : 0), 0))
        : null;
      const noBlankMarkedRight = members.every((m) => m.answerState !== '空白' || wrongIds.includes(m.id));
      const noUnmarkedHasDeduction = members.every(
        (m) =>
          wrongIds.includes(m.id) ||
          !(m.marks ?? []).some((mk) => mk.kind === 'deduction' || mk.kind === 'cross' || mk.kind === 'slash'),
      );
      // Mathematically verified only_wrong: marked wrong items' max sum === group deduction!
      const verified =
        allHaveMax &&
        wrongInside &&
        dedSum === absGroupDed &&
        noBlankMarkedRight &&
        noUnmarkedHasDeduction &&
        (z.clear || (wrongIds.length > 0 && absGroupDed > 0));

      if (verified) {
        zoneSummaries.push(
          `${z.name || '题组'}（第 ${ids[0]}–${ids[ids.length - 1]} 题，第 ${z.page} 页）：只标错题（未标即对），划错 ${wrongIds.join('、') || '无'}，整组扣 ${absGroupDed} 分核验一致`,
        );
        for (const m of members) {
          const isWrong = wrongIds.includes(m.id);
          zoneLockedIds.add(m.id);
          resolutions.set(m.id, {
            id: m.id,
            max: m.max,
            score: isWrong ? 0 : m.max,
            locked: true,
            source: '原判（分组核对）',
            mark: isWrong ? '原卷划错标记' : '只标错区未标错（默认正确）',
            why: `第 ${z.page} 页${z.name || '题组'}整组扣 ${absGroupDed} 分，划错题号 ${wrongIds.join('、') || '无'}，未标错有效作答按正确计`,
            issue: '',
            answer: m.answerState === '空白' ? '未作答' : m.studentAnswer,
            answerState: m.answerState,
          });
        }
      } else {
        const msg = `${z.name || '题组'}（第 ${ids.join('、')} 题，第 ${z.page} 页）整组扣 ${absGroupDed} 分与单题标记（${wrongIds.join('、') || '未定位'}）未能完全校验一致，已列入待核对`;
        zoneSummaries.push(msg);
        warnings.push(msg);
        for (const id of ids) {
          const m = itemById.get(id);
          zoneLockedIds.add(id);
          resolutions.set(id, {
            id,
            max: m?.max ?? null,
            score: null,
            locked: false,
            source: '原判待核对',
            mark: m?.marks?.map((mk) => mk.raw).join('、') || '',
            why: msg,
            issue: '分组原判与单题标记未完全吻合，待核对',
            answer: m?.answerState === '空白' ? '未作答' : m?.studentAnswer,
            answerState: m?.answerState,
          });
        }
      }
    } else if (z.evidence) {
      zoneSummaries.push(`${z.name || '题组'}（第 ${z.page} 页）：${z.evidence}`);
    }
  }

  // 2. Per-item deterministic mark restoration (subjective & single-item objective)
  for (const [id, item] of itemById.entries()) {
    if (zoneLockedIds.has(id)) continue;
    const ansText = str(item.studentAnswer);
    const hasBlankSubpart =
      item.answerState !== '已作答' ||
      /未作答|未填写|没有写出|只有印刷图|空白/.test(ansText);
    const restored = restoreItemScoreFromMarks(item.max, item.marks ?? [], {
      examUsesDeduction,
      answerComplete: !hasBlankSubpart,
    });
    if (restored.score !== null || restored.issue) {
      resolutions.set(id, {
        id,
        max: item.max,
        score: restored.score,
        locked: restored.score !== null && !restored.issue,
        source: restored.source,
        mark: restored.markText,
        why: restored.why,
        issue: restored.issue,
        answer: item.answerState === '空白' ? '未作答' : item.studentAnswer,
        answerState: item.answerState,
      });
    }
  }

  // 3. Apply teacher revisions (highest priority; hard bounds check)
  for (const rev of revisions) {
    const id = normalizeQuestionId(rev.id);
    if (!id) continue;
    const prev = resolutions.get(id);
    const item = itemById.get(id);
    const max = rev.max ?? prev?.max ?? item?.max ?? null;
    if (rev.ambiguous) {
      warnings.push(`第 ${id} 题修订存在歧义：${rev.ambiguous}`);
      resolutions.set(id, {
        id,
        max,
        score: prev?.score ?? null,
        locked: false,
        source: prev?.source || '原判待核对',
        mark: prev?.mark || '',
        why: prev?.why || '',
        issue: rev.ambiguous,
        answer: rev.answer ?? prev?.answer,
      });
      continue;
    }
    if (rev.score !== undefined && rev.score !== null && max !== null && (rev.score < 0 || rev.score > max)) {
      warnings.push(`第 ${id} 题修订得分 ${rev.score} 超出满分 ${max}，已保留待核对`);
      resolutions.set(id, {
        id,
        max,
        score: null,
        locked: false,
        source: '原判待核对',
        mark: prev?.mark || '',
        why: `修订分值 ${rev.score} 超出满分 ${max}`,
        issue: '修订得分超出满分范围',
        answer: rev.answer ?? prev?.answer,
      });
      continue;
    }
    const nextScore = rev.score !== undefined ? rev.score : prev?.score ?? null;
    const nextIssue = rev.confirmOk ? '' : nextScore !== null ? '' : prev?.issue || '';
    const fallbackAnswer =
      prev?.answer ??
      (item && item.answerState !== '缺失'
        ? item.answerState === '空白'
          ? '未作答'
          : item.studentAnswer
        : undefined);
    resolutions.set(id, {
      id,
      max,
      score: nextScore,
      locked: nextScore !== null || !!rev.confirmOk,
      source: rev.source,
      mark: rev.markMeaning || prev?.mark || '',
      why: rev.note || prev?.why || (rev.confirmOk ? '教师已核对确认' : '按教师修订采纳'),
      issue: nextIssue,
      answer: rev.answer !== undefined ? rev.answer : fallbackAnswer,
    });
  }

  return { resolutions, reportedTotal, zoneSummaries, warnings };
}

// Group deductions can establish individual marks only when the original
// wrong-item marks independently account for the entire deduction.
function applyGroupMarks(rows: Row[], groupsInput: unknown, visual: boolean) {
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const g of list(groupsInput)) {
    const ids = list(g?.ids).map(str);
    if (!ids.length) continue;
    const wrong = list(g.wrong).map(str);
    const members = rows.filter((r) => ids.includes(r.id));
    const hasGradingEvidence =
      wrong.length > 0 || num(g.deduction) !== null || g.clear === true;
    if (!hasGradingEvidence) continue;
    const valid =
      visual &&
      g.clear === true &&
      members.length === ids.length &&
      Array.isArray(g.wrong) &&
      new Set(wrong).size === wrong.length &&
      wrong.every((id) => ids.includes(id)) &&
      members.every(
        (r) =>
          !seen.has(r.id) &&
          r.max &&
          r.pages.includes(g.page) &&
          (!r.issue || r.issue === ' 分数缺失或超出范围') &&
          (r.answer !== '未作答' || wrong.includes(r.id)) &&
          (!r.source.includes('教师') || r.score === (wrong.includes(r.id) ? 0 : r.max)),
      ) &&
      round(members.reduce((s, r) => s + (wrong.includes(r.id) ? r.max! : 0), 0)) === num(g.deduction);
    if (!valid) warnings.push('请核对第 ' + ids.join('、') + ' 题的原卷标记与整组扣分');
    for (const r of members) {
      seen.add(r.id);
      if (r.source.includes('教师修订') || r.source.includes('教师就地修订') || r.source.includes('教师补充说明')) continue;
      if (!valid) {
        r.score = null;
        r.issue += ' 分组原判待核对';
        r.source = '原判待核对';
        continue;
      }
      const lost = wrong.includes(r.id);
      const score = lost ? 0 : r.max;
      if (score !== r.score) {
        r.cause = lost ? '待归类' : '';
        r.method = '';
        r.key = '';
        warnings.push('第 ' + r.id + ' 题已按分组原判更正，请复核诊断建议');
      }
      r.issue = '';
      r.score = score;
      r.source = '原判（分组核对）';
      r.mark = lost ? '识别到划错标记' : '未见单题划错标记';
      r.why = '第 ' + g.page + ' 页，整组扣 ' + g.deduction + ' 分，标错题号 ' + (wrong.join('、') || '无');
    }
  }
  return warnings;
}

export function validate(x: any, n: number, visual = true): Analysis {
  const mixedIssues =
    x?.mixed === true ? ['材料中疑似出现不同学生信息，请核对是否混入他人页面'] : [];
  if (!Array.isArray(x?.rows) || !x.rows.length)
    throw Error('未得到可核查的题目，请补充原卷、作答或重新分析');
  const ids = new Set<string>();
  const rows: Row[] = x.rows.map((r: any) => {
    const id = str(r.id).trim();
    if (!id || ids.has(id)) throw Error('题号缺失或重复，请补充说明各题归属后重试：' + id);
    ids.add(id);
    const max = num(r.max),
      pages = list(r.pages).filter((i) => Number.isInteger(i) && i > 0 && i <= n);
    const examPages = list(r.examPages).filter((i) => Number.isInteger(i) && i > 0 && i <= n);
    const cardPages = list(r.cardPages).filter((i) => Number.isInteger(i) && i > 0 && i <= n);
    const keyPages = list(r.keyPages).filter((i) => Number.isInteger(i) && i > 0 && i <= n);
    let score = num(r.score),
      issue = str(r.issue);
    let source = str(r.source).trim();
    const blank = r.answerState === '空白';
    const isTeacherRevised =
      source.includes('教师修订') || source.includes('教师就地修订') || source.includes('教师补充说明');
    if (!isTeacherRevised) {
      if (r.answerState === '不清') issue += ' 作答无法辨认';
      if (
        blank &&
        (score || !visual || (str(r.answer).trim() && !/^(未作答|空白|未答)$/.test(str(r.answer).trim())))
      )
        issue += ' 请核对空白作答及原判';
      if (source.includes('标准答案')) {
        const kp = r.keyPage ?? keyPages[0];
        if (!pages.includes(kp) || !str(r.key).trim()) {
          source = '判分依据待核对';
          issue += ' 未定位到材料中的标准答案';
        } else source = '标准答案（第 ' + kp + ' 页）';
      }
      if (issue.trim()) score = null;
    }
    if (!max || score === null || score > max) {
      score = null;
      issue += ' 分数缺失或超出范围';
    }
    if (!pages.length) issue += ' 缺少页码';
    const aiGraded = Boolean(r.aiGraded) || source.includes('AI');
    return {
      id,
      card: cardNumber(str(r.card)),
      type: str(r.type),
      pages,
      ...(examPages.length ? { examPages } : {}),
      ...(cardPages.length ? { cardPages } : {}),
      ...(keyPages.length ? { keyPages } : {}),
      score,
      max,
      issue: issue.trim(),
      answer: blank ? '未作答' : r.answerState === '不清' ? '无法辨认' : str(r.answer),
      key: str(r.key),
      mark: visibleMark(str(r.mark)),
      source,
      topic: str(r.topic),
      ability: str(r.ability),
      cause: str(r.cause),
      why: str(r.why),
      method: str(r.method),
      ...(str(r.knowledgeNote) ? { knowledgeNote: str(r.knowledgeNote) } : {}),
      aiGraded,
      ...(r.originalAnswer !== undefined ? { originalAnswer: str(r.originalAnswer) } : {}),
      ...(r.originalScore !== undefined ? { originalScore: num(r.originalScore) } : {}),
      ...(r.revised ? { revised: true } : {}),
    };
  });
  const groupWarnings = applyGroupMarks(rows, x.markGroups, visual);
  const uncovered = Array.from({ length: n }, (_, i) => i + 1).filter(
    (i) => !rows.some((r) => r.pages.includes(i)),
  );
  const aiSubjectiveIds = list(x.aiSubjectiveIds).map(str).filter(Boolean);
  if (!aiSubjectiveIds.length) {
    for (const r of rows) {
      if (
        r.source.includes('AI') &&
        !/选择|判断|单选|多选/.test(r.type) &&
        (!r.type || /解答|主观|阅读|作文|简答|计算|证明|实验|材料|综合/.test(r.type))
      ) {
        aiSubjectiveIds.push(r.id);
      }
    }
  }
  return {
    full: num(x.full),
    reported: num(x.reported),
    confirmed: num(x.confirmed),
    issues: [
      ...mixedIssues,
      ...groupWarnings,
      ...list(x.issues).map(str).filter(Boolean),
      ...(uncovered.length ? ['未关联到题目的页面：' + uncovered.join('、') + '，请核对是否漏题'] : []),
    ],
    zoneSummaries: list(x.zoneSummaries).map(str).filter(Boolean),
    aiSubjectiveIds: [...new Set(aiSubjectiveIds)],
    rows,
    summary: str(x.summary),
    headline: str(x.headline),
    plans: list(x.plans)
      .slice(0, 4)
      .map((p) => ({
        task: str(p.task),
        ...(str(p.tag) ? { tag: str(p.tag) } : {}),
        problem: str(p.problem),
        ...(str(p.method) ? { method: str(p.method) } : {}),
        goal: str(p.goal),
        gain: str(p.gain),
      })),
    ...(Array.isArray(x.audit) ? { audit: x.audit } : {}),
    ...(Array.isArray(x.pageSummaries) ? { pageSummaries: x.pageSummaries } : {}),
  };
}

export function totals(a: Analysis) {
  const isRevised = (s: string) =>
    s.includes('教师修订') || s.includes('教师就地修订') || s.includes('教师补充说明');
  const marked = a.rows.filter((r) => r.score !== null && r.max && (!r.issue?.trim() || isRevised(r.source)));
  const sum = round(marked.reduce((s, r) => s + r.score!, 0)),
    base = round(marked.reduce((s, r) => s + r.max!, 0));
  const expected = round(a.rows.reduce((s, r) => s + (r.max ?? 0), 0));
  const full = a.full ?? (a.rows.every((r) => r.max) ? expected : null);
  const official = a.confirmed ?? a.reported;
  const complete = !!full && base === full && marked.length === a.rows.length;
  const diff = complete && official !== null ? round(official - sum) : null;
  const rowWarnings = a.rows.filter((r) => r.issue?.trim()).map((r) => r.id + ' · ' + r.issue);
  const warnings = [...a.issues, ...rowWarnings];
  if (!complete)
    warnings.push('部分判卷，已判 ' + base + ' / ' + (full ?? '未知') + ' 分，请核对缺题或未判题');
  if (diff)
    warnings.push(
      '总分 ' + official + ' 与逐题合计 ' + sum + ' 相差 ' + Math.abs(diff) + ' 分，待定位。未自动调平。',
    );
  if (official !== null && full && official > full) warnings.push('卷面成绩超过满分');

  const hasReconciliationConflict = Boolean(diff) || Boolean(official !== null && full && official > full);
  const hasScoringConflict = a.issues.some((w) => /分组原判|不一致|冲突|歧义|超出满分/.test(w)) || rowWarnings.length > 0;
  // V0.7 Section 3.3A & 5.4: withhold share & gain when total reconciliation diff or scoring conflict exists;
  // allow clean partial grading (no diff/conflict) to display share based on graded total loss with explicit coverage.
  const canShowShare = round(base - sum) > 0 && !hasReconciliationConflict && !hasScoringConflict;

  const score =
    !base && official !== null && full
      ? '卷面 ' + official + ' / ' + full
      : !base
        ? '暂无判分'
        : a.confirmed !== null && full && a.confirmed <= full
          ? a.confirmed + ' / ' + full
          : (diff ? '待核对 · ' : '') + (!complete ? '已判 ' : '') + sum + ' / ' + base;
  return {
    sum,
    base,
    full,
    diff,
    complete,
    hasReconciliationConflict,
    canShowShare,
    unresolved: warnings.length > 0,
    score,
    warnings,
    loss: round(base - sum),
    rate: pct(sum, base),
    coverage: pct(base, full ?? 0),
  };
}

/**
 * Determines whether a diagnosis version genuinely requires teacher review (`待核对`)
 * versus being ready to view/export directly (`已完成`).
 * Informational notes in `a.issues` do NOT block completion once all questions are cleanly scored & verified.
 */
export function needsTeacherReview(a: Analysis): boolean {
  if (!a.rows.length) return true;
  if (a.rows.some((r) => Boolean(r.issue?.trim()) || r.score === null || !r.max)) return true;
  if ((a.aiSubjectiveIds?.length ?? 0) > 0) return true;
  const t = totals(a);
  if (t.hasReconciliationConflict) return true;
  if (!t.complete) return true;
  if (a.issues.some((w) => /不同学生|分组原判.*待核对|超出满分|歧义/.test(w))) return true;
  return false;
}

export function groups(a: Analysis, k: 'topic' | 'ability' | 'cause' | 'type') {
  const isRevised = (s: string) =>
    s.includes('教师修订') || s.includes('教师就地修订') || s.includes('教师补充说明');
  const map = new Map<string, { name: string; lost: number; max: number; got: number; ids: string[] }>();
  for (const r of a.rows) {
    if (r.score === null || !r.max || (r.issue?.trim() && !isRevised(r.source))) continue;
    const name = r[k] || '待归类',
      g = map.get(name) ?? { name, lost: 0, max: 0, got: 0, ids: [] as string[] };
    g.max = round(g.max + r.max);
    g.got = round(g.got + r.score);
    g.lost = round(g.max - g.got);
    g.ids.push(r.id);
    map.set(name, g);
  }
  return [...map.values()].sort((x, y) => y.lost - x.lost);
}

export const esc = (v: unknown) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export function markdown(d: Draft, v: Version) {
  const { a } = v,
    t = totals(a),
    prev = d.history.at(-1)?.a;
  const clean = (x: unknown) =>
    esc(x ?? '—')
      .replaceAll('|', '&#124;')
      .replaceAll('\n', ' ')
      .replace(/([!\[\]_*])/g, '\\$1');
  const line = (fields: unknown[]) => '| ' + fields.map(clean).join(' | ') + ' |';

  const auditRows = (a.audit ?? []).map((entry) =>
    line([
      entry.stage,
      entry.model,
      entry.batchIndex ?? '—',
      entry.pages?.join('、') || '—',
      entry.imageCount,
      entry.cacheHits ?? 0,
      entry.retries,
      entry.durationMs + ' ms',
      entry.usage?.totalTokens ?? '未知',
      entry.status,
    ]),
  );

  const pageLines = (a.pageSummaries?.length
    ? a.pageSummaries.map((p) => `${p.page}. ${clean(p.name)}（${clean(p.role)}）：${clean(p.summary)}`)
    : d.pages.map(
        (p, i) =>
          `${i + 1}. ${clean([p.name, p.role, p.factModel ? '视觉事实缓存：' + p.factModel : p.ocr?.engine || '未识别'].join(' · '))}` +
          (p.ocr?.text ? '\n\n' + clean(p.ocr.text) : ''),
      ));

  const revisionLines: string[] = [];
  if (v.inlineEdits?.length) {
    revisionLines.push(
      '就地结构化修订：' +
        v.inlineEdits
          .map((e) =>
            [
              `第 ${e.id} 题`,
              e.answer !== undefined ? `作答=${e.answer}` : '',
              e.score !== undefined ? `实得=${e.score}` : '',
              e.confirmOk ? '已确认无误' : '',
              e.note || '',
            ]
              .filter(Boolean)
              .join(' '),
          )
          .join('；'),
    );
  }
  revisionLines.push(clean(v.teacher || (v.inlineEdits?.length ? '无额外自由说明' : '首次生成 / 未补充说明')));
  for (const r of a.rows) {
    const old = prev?.rows.find((o) => o.id === r.id);
    if (old && (old.score !== r.score || old.answer !== r.answer || old.source !== r.source)) {
      revisionLines.push(
        clean(`${r.id}：${old.answer} / ${old.score ?? '待核对'} → ${r.answer} / ${r.score ?? '待核对'}`),
      );
    }
  }

  return [
    '# ' + clean(v.title),
    '版本 ' +
      (d.history.length + 1) +
      ' · ' +
      v.date +
      ' · ' +
      clean(v.template) +
      ' · 视觉模型 ' +
      clean(v.model) +
      (v.textModel && v.textModel !== v.model ? ' · 文本模型 ' + clean(v.textModel) : '') +
      (v.visual ? '（多模态视觉事实缓存）' : '（纯文本）'),
    '## 1. 摘要与请求审计',
    '材料页数 ' +
      d.pages.length +
      ' · 覆盖率 ' +
      t.coverage +
      ' · 已判 ' +
      t.sum +
      '/' +
      t.base +
      ' · 满分 ' +
      (t.full ?? '未知') +
      (a.aiSubjectiveIds?.length ? ' · AI 判卷主观题：' + clean(a.aiSubjectiveIds.join('、')) : ''),
    ...(auditRows.length
      ? [
          [
            '|阶段|模型|批次|页码|图片数|缓存命中|重试|耗时|Token用量|状态|',
            '|' + '---|'.repeat(10),
            ...auditRows,
          ].join('\n'),
        ]
      : []),
    '## 2. 材料与逐页事实',
    ...(pageLines.length ? pageLines : ['暂无页面明细']),
    '## 3. 分数核对与分区规则',
    '原卷读数 ' +
      (a.reported ?? '—') +
      ' · 教师确认 ' +
      (a.confirmed ?? '—') +
      ' · 已判 ' +
      t.sum +
      '/' +
      t.base +
      ' · 已判得分率 ' +
      t.rate +
      ' · 覆盖率 ' +
      t.coverage +
      ' · 满分 ' +
      (t.full ?? '未知'),
    ...(a.zoneSummaries?.map((z) => '- 分区：' + clean(z)) ?? []),
    ...t.warnings.map((x) => '- 待核对：' + clean(x)),
    '## 4. 逐题依据',
    [
      '|题号|卡号|来源页|题型|作答|答案或要点|卷面标记（识别）|判卷方式|实得|满分|考点|能力|错因|依据|疑点|建议|',
      '|' + '---|'.repeat(16),
      ...a.rows.map((r) =>
        line([
          r.id,
          r.card,
          r.pages.join(','),
          r.type,
          r.answer,
          r.key,
          r.mark,
          r.source,
          r.score ?? '待核对',
          r.max ?? '—',
          r.topic,
          r.ability,
          r.cause,
          r.why,
          r.issue,
          r.method,
        ]),
      ),
    ].join('\n'),
    '## 5. 失分归属',
    !t.canShowShare
      ? '存在待核对分差或判分冲突，暂不计算失分占比与可提分估算。'
      : '分母为已判题总失分 ' + t.loss + ' 分（覆盖率 ' + t.coverage + '），各维度独立统计。',
    ...(['topic', 'ability', 'cause'] as const).map(
      (k, i) =>
        ['考点', '能力', '错因'][i] +
        '\n\n' +
        groups(a, k)
          .map(
            (g) =>
              clean(g.name) +
              '（' +
              clean(g.ids.join('、')) +
              '）得 ' +
              g.got +
              '/' +
              g.max +
              '，失 ' +
              g.lost +
              ' 分 ' +
              (t.canShowShare && t.loss ? pct(g.lost, t.loss) : ''),
          )
          .join('；'),
    ),
    '## 6. 诊断与教学建议',
    clean(a.headline),
    clean(a.summary),
    ...a.plans.map((p) =>
      clean([p.task, p.problem, p.goal, !t.canShowShare ? '待评估' : p.gain || '待评估'].join(' · ')),
    ),
    '## 7. 修订记录',
    ...revisionLines,
  ].join('\n\n');
}
