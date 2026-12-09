import React, { useState } from 'react';
import { ArrowDown, ArrowUp, CaretDown, CaretUp, Trash, X } from '@phosphor-icons/react';
import { DsButton } from '@/components/ui/DsButton';
import { QUESTION_TYPE_ZH_LABELS } from '../model/assembler';
import { useHandoutStudioStore } from '../store/handoutStore';

export const SelectedQuestionsDrawer: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const selectedQuestions = useHandoutStudioStore((s) => s.selectedQuestions);
  const removeQuestion = useHandoutStudioStore((s) => s.removeQuestion);
  const clearQuestions = useHandoutStudioStore((s) => s.clearQuestions);
  const moveQuestion = useHandoutStudioStore((s) => s.moveQuestion);

  return (
    <div className="border-t border-border/35 bg-card/40">
      <div className="flex items-center justify-between px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium text-foreground"
        >
          <span>已选题目</span>
          <span className="rounded-md bg-primary/12 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-primary">
            {selectedQuestions.length}
          </span>
          {expanded ? <CaretDown size={13} className="text-muted-foreground" /> : <CaretUp size={13} className="text-muted-foreground" />}
        </button>
        {selectedQuestions.length > 0 && (
          <DsButton
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
            onClick={clearQuestions}
          >
            <Trash size={12} />
            清空
          </DsButton>
        )}
      </div>

      {expanded && selectedQuestions.length > 0 && (
        <div className="max-h-52 space-y-1 overflow-y-auto border-t border-border/30 px-2.5 py-2">
          {selectedQuestions.map((q, index) => (
            <div
              key={q.id}
              className="flex items-center gap-1.5 rounded-lg border border-border/35 bg-background/70 px-2 py-1 text-xs"
            >
              <span className="w-5 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {index + 1}.
              </span>
              <span className="shrink-0 rounded bg-foreground/[0.04] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {QUESTION_TYPE_ZH_LABELS[q.questionType]}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-foreground/85">
                {q.content.replace(/\s+/g, ' ').slice(0, 40)}
              </span>
              <button
                type="button"
                disabled={index === 0}
                onClick={() => moveQuestion(index, index - 1)}
                className="rounded p-0.5 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-30"
                title="上移"
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                disabled={index === selectedQuestions.length - 1}
                onClick={() => moveQuestion(index, index + 1)}
                className="rounded p-0.5 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-30"
                title="下移"
              >
                <ArrowDown size={12} />
              </button>
              <button
                type="button"
                onClick={() => removeQuestion(q.id)}
                className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                title="移除"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
