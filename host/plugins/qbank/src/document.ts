import { AppError, CommandError } from '../../../platform/errors/api.ts';
import type { JsonValue } from '../../../platform/errors/api.ts';
import type { DraftQuestion, QuestionDocument, SourceRef } from '../api.ts';
import { validateSmiles } from './generation-validation.ts';
import { jsonValueAsF64 } from './raw-json-number.ts';

const CHOICE_TYPES = new Set(['single_choice', 'multiple_choice', 'indefinite_choice']);

/**
 * 将模型偶发输出的数组/布尔型 `answer` 归一化为契约要求的 `string | null`，
 * 避免强类型解码因多选/多问数组整份拒收。
 */
export function normalizeQuestionAnswers(raw: JsonValue): void {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
  const questions = raw.questions;
  if (!Array.isArray(questions)) return;
  for (const item of questions) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const question = item as { [key: string]: JsonValue };
    const answer = question.answer;
    if (typeof answer === 'boolean') {
      question.answer = answer ? 'true' : 'false';
      continue;
    }
    if (!Array.isArray(answer) || !answer.every(entry => typeof entry === 'string')) continue;
    const parts = answer.map(entry => entry.trim()).filter(Boolean);
    if (parts.length === 0) {
      question.answer = null;
      continue;
    }
    const qType = typeof question.question_type === 'string' ? question.question_type : '';
    if (CHOICE_TYPES.has(qType)) {
      question.answer = parts.every(part => part.length === 1) ? parts.join('') : parts.join(',');
    } else if (qType === 'fill_blank') {
      question.answer = parts.join('||');
    } else {
      question.answer = parts.join('\n');
    }
  }
}

/**
 * 抽取容错归一化：当模型把跨页截断题或图片选项题标为选择题但未提供至少两个有效选项时，
 * 不因单题格式瑕疵整批拒收，改为降级为 `other` 题型并写入 `issues` 提示人工复核。
 */
export function normalizeIncompleteChoiceQuestions(raw: JsonValue): void {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
  const root = raw as { [key: string]: JsonValue };
  const questions = root.questions;
  if (!Array.isArray(questions)) return;
  const issues: JsonValue[] = Array.isArray(root.issues) ? [...root.issues] : [];
  let changed = false;

  for (const item of questions) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const question = item as { [key: string]: JsonValue };
    const qType = typeof question.question_type === 'string' ? question.question_type : '';
    if (!CHOICE_TYPES.has(qType)) continue;

    const rawOptions = Array.isArray(question.options) ? question.options : [];
    const seenKeys = new Set<string>();
    const validOptions: Array<{ key: string; content: string }> = [];
    for (const opt of rawOptions) {
      if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const key = typeof opt.key === 'string' ? opt.key.trim() : '';
      const content = typeof opt.content === 'string' ? opt.content.trim() : '';
      if (!key || !content || seenKeys.has(key)) continue;
      seenKeys.add(key);
      validOptions.push({ key, content });
    }

    if (validOptions.length >= 2) {
      if (validOptions.length !== rawOptions.length) {
        question.options = validOptions as unknown as JsonValue;
      }
      continue;
    }

    // 保留仅有的残缺选项正文，避免信息丢失。
    if (validOptions.length === 1 && typeof question.content === 'string') {
      const only = validOptions[0]!;
      const line = `${only.key}. ${only.content}`;
      if (!question.content.includes(only.content)) {
        question.content = `${question.content.trimEnd()}\n${line}`;
      }
    }
    question.question_type = 'other';
    question.options = null;
    const localId = typeof question.local_id === 'string' ? question.local_id : '';
    issues.push({
      type: 'choice_options_incomplete',
      local_id: localId,
      message: `题目 ${localId || '(未命名)'} 原标记为 ${qType} 但有效选项不足 2 个（可能跨页切分或选项为纯图），已降级为其他题型供复核`,
    });
    changed = true;
  }

  if (changed) {
    root.issues = issues;
  }
}

const QUESTION_TYPES = ['single_choice', 'multiple_choice', 'indefinite_choice', 'fill_blank', 'short_answer',
  'essay', 'calculation', 'proof', 'true_false', 'matching', 'ordering', 'numeric', 'other'];

function invalid(message: string): CommandError {
  return new CommandError(AppError.validation(`题目文档校验失败: ${message}`));
}

function validateRefs(refs: SourceRef[]): void {
  for (const ref of refs) {
    const bbox = ref.bbox;
    if (ref.source_id === '' || ref.page === 0 || (bbox !== null && (bbox.some(n => !Number.isFinite(n) || !(n >= 0 && n <= 1))
      || bbox[0]! >= bbox[2]! || bbox[1]! >= bbox[3]!))) {
      throw new CommandError(AppError.validation('来源定位或bbox无效'));
    }
  }
}

function validateStructured(question: DraftQuestion): void {
  const data = (question.structured_data ?? null) as Record<string, unknown> | null;
  const get = (key: string) => data?.[key];
  const failed = () => invalid(`${question.local_id} 的 structured_data 不完整或无效`);
  switch (question.question_type) {
    case 'numeric': {
      const answerValue = jsonValueAsF64(get('answer_value'));
      const tolerance = jsonValueAsF64(get('tolerance'));
      if (answerValue === null || !Number.isFinite(answerValue)
        || (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0))) throw failed();
      return;
    }
    case 'ordering': {
      const items = get('items');
      const order = get('correct_order');
      if (!Array.isArray(items) || !Array.isArray(order)) throw failed();
      const keys = new Set(items.map(item => (item as Record<string, unknown> | null)?.key).filter((key): key is string => typeof key === 'string'));
      const chosen = new Set(order.filter((key): key is string => typeof key === 'string'));
      if (keys.size !== items.length || chosen.size !== order.length || keys.size !== chosen.size
        || [...keys].some(key => !chosen.has(key)) || keys.size < 2) throw failed();
      return;
    }
    case 'matching': {
      const left = get('left');
      const right = get('right');
      const pairs = get('pairs');
      if (!Array.isArray(left) || !Array.isArray(right) || !Array.isArray(pairs)) throw failed();
      const l = new Set(left.map(item => (item as Record<string, unknown> | null)?.key).filter((key): key is string => typeof key === 'string'));
      const r = new Set(right.map(item => (item as Record<string, unknown> | null)?.key).filter((key): key is string => typeof key === 'string'));
      if (l.size !== left.length || r.size !== right.length || pairs.length !== left.length
        || pairs.some(pair => {
          const value = (pair ?? {}) as Record<string, unknown>;
          return typeof value.left !== 'string' || !l.has(value.left)
            || typeof value.right !== 'string' || !r.has(value.right);
        })) throw failed();
      return;
    }
    default: return;
  }
}

export interface ValidateDocumentOptions {
  /** 多批分片抽取时的单批校验可允许该批无题目（例如纯封面/目录/纯知识讲解/纯参考答案页），合并后再强制非空。 */
  allowEmptyQuestions?: boolean;
  /** 裁剪配图前的预校验：允许纯图共享材料在 `images` 尚未生成前以 `figures` 非空通过。 */
  allowPendingMaterialFigures?: boolean;
}

// qbank_document.rs:117-298
export function validateDocument(doc: QuestionDocument, options: ValidateDocumentOptions = {}): void {
  if (doc.schema_version !== 2 || (doc.mode !== 'extract' && doc.mode !== 'generate')) {
    throw invalid('版本或任务模式不支持');
  }
  if (!options.allowEmptyQuestions && !doc.questions.length) throw invalid('没有可作答题目');

  const all = new Set<string>();
  for (const id of [...doc.materials.map(m => m.local_id), ...doc.groups.map(g => g.local_id), ...doc.questions.map(q => q.local_id)]) {
    if (!id.trim() || all.has(id)) throw invalid('local_id 为空或重复');
    all.add(id);
  }
  const materials = new Set(doc.materials.map(m => m.local_id));
  const groups = new Map(doc.groups.map(group => [group.local_id, group]));
  const questions = new Map(doc.questions.map(question => [question.local_id, question]));

  for (const group of doc.groups) {
    const members = new Set<string>();
    const refs = new Set<string>();
    if (!group.question_ids.length) throw invalid(`groups[${group.local_id}] 没有子题（question_ids 为空）`);
    for (const id of group.material_ids) {
      if (!materials.has(id)) {
        throw invalid(`groups[${group.local_id}].material_ids 引用了不存在的材料 ${id}；请在 materials 中提供该 local_id 的完整正文，不要删除材料引用或只重发子题`);
      }
      if (refs.has(id)) throw invalid(`groups[${group.local_id}].material_ids 重复引用材料 ${id}`);
      refs.add(id);
    }
    for (const id of group.question_ids) {
      if (members.has(id)) {
        throw invalid(`groups[${group.local_id}].question_ids 重复包含成员 ${id}`);
      }
      const member = questions.get(id);
      if (!member) {
        throw invalid(`groups[${group.local_id}].question_ids 引用了不存在的题目 ${id}`);
      }
      if (member.group_id !== group.local_id) {
        throw invalid(`groups[${group.local_id}].question_ids 的成员 ${id} 的 group_id 不一致（实际为 ${member.group_id ?? 'null'}）`);
      }
      members.add(id);
    }
  }

  for (const material of doc.materials) {
    const hasVisual = material.images.length > 0
      || (options.allowPendingMaterialFigures === true && material.figures.length > 0);
    if (!material.content.trim() && !hasVisual) throw invalid('共享材料为空');
    validateRefs(material.source_refs);
  }

  for (const question of doc.questions) {
    if (question.parent_local_id != null
      && (question.parent_local_id === question.local_id || !questions.has(question.parent_local_id))) {
      throw invalid('变式父题临时身份不存在或自引用');
    }
    if (!question.content.trim() || !QUESTION_TYPES.includes(question.question_type)) {
      throw invalid('题干为空或题型无效');
    }
    if (question.group_id != null) {
      const group = groups.get(question.group_id);
      if (!group || !group.question_ids.includes(question.local_id)) {
        throw invalid(`questions[${question.local_id}].group_id=${question.group_id} 没有对应的题组成员身份`);
      }
    }
    validateRefs(question.source_refs);
    validateRefs(question.answer_source_refs);
    if (question.difficulty != null && !['easy', 'medium', 'hard', 'very_hard'].includes(question.difficulty)) {
      throw invalid('难度无效');
    }
    if (['single_choice', 'multiple_choice', 'indefinite_choice'].includes(question.question_type)) {
      const options = question.options ?? [];
      const keys = new Set<string>();
      if (options.length < 2) throw invalid('选择题至少需要两个选项');
      for (const option of options) {
        if (!option.key.trim() || !option.content.trim() || keys.has(option.key)) {
          throw invalid('选项键/内容为空或重复');
        }
        keys.add(option.key);
      }
      const answer = question.answer?.trim() ? question.answer : null;
      if (answer !== null) {
        const answers = answer.split(/[,\s|、]/u).filter(Boolean);
        let count: number;
        if (keys.has(answer)) {
          count = 1;
        } else if (answers.length > 1) {
          if (answers.some(item => !keys.has(item))) throw invalid('答案引用不存在的选项');
          count = answers.length;
        } else {
          if ([...answer].some(char => !keys.has(char))) throw invalid('答案引用不存在的选项');
          count = [...answer].length;
        }
        if (question.question_type === 'single_choice' && count !== 1) throw invalid('单选题答案必须唯一');
      }
    }
    if (question.question_type === 'true_false' && question.answer != null
      && question.answer !== 'true' && question.answer !== 'false') {
      throw invalid('判断题答案必须为true/false');
    }
    if (doc.mode === 'generate' && (!question.answer || !question.answer.trim())
      && !['matching', 'ordering', 'numeric'].includes(question.question_type)) {
      throw invalid('新命题缺少答案');
    }
    if (question.smiles != null) {
      try {
        validateSmiles(question.smiles);
      } catch (error) {
        throw invalid(error instanceof Error ? error.message : String(error));
      }
    }
    validateStructured(question);
  }
}

// qbank_document.rs:299-303
export function documentNeedsReview(doc: QuestionDocument): boolean {
  return doc.issues.length > 0 || doc.unmatched_answers.length > 0
    || doc.coverage.some(entry => (entry as Record<string, unknown> | null)?.status !== 'processed');
}
