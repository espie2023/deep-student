import React, { useState } from 'react';
import { CaretDown, CaretRight } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { Checkbox } from '@/components/ui/shad/Checkbox';
import { Input } from '@/components/ui/shad/Input';
import { CustomScrollArea } from '@/components/custom-scroll-area';
import { HANDOUT_TEMPLATES } from '../model/templates';
import type {
  AnswerOutputMode,
  AnswerSpaceMode,
  ExplanationOutputMode,
  FontSizePreset,
  GroupByMode,
  NumberingMode,
  OptionLayoutMode,
  PageMarginPreset,
  PageNumberFormat,
  PageNumberPosition,
  PageOrientation,
  PaperSizeId,
  SpacingPreset,
} from '../model/types';
import { useHandoutStudioStore } from '../store/handoutStore';

interface SectionBoxProps {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

const OptionSection: React.FC<SectionBoxProps> = ({ title, defaultOpen = true, children }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-xl border border-border/40 bg-card/30">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-foreground"
      >
        <span>{title}</span>
        {open ? <CaretDown size={13} className="text-muted-foreground" /> : <CaretRight size={13} className="text-muted-foreground" />}
      </button>
      {open && <div className="space-y-2.5 border-t border-border/35 px-3 py-2.5">{children}</div>}
    </div>
  );
};

const ANSWER_MODES: Array<{ value: AnswerOutputMode; label: string; desc: string }> = [
  { value: 'none', label: '不输出', desc: '空白括号 / 空白下划线（纯学生做题版）' },
  { value: 'inline_in_blank', label: '输出到题目填空中', desc: '填入括号/填空对象与作答框（WSD原生对象填值）' },
  { value: 'after_each_question', label: '跟随讲解输出到每题后面', desc: '每题结束紧跟【答案】区块' },
  { value: 'last_page', label: '单独集中输出到最后一页', desc: '文末另起页集中附参考答案与速查表' },
];

const EXPLANATION_MODES: Array<{ value: ExplanationOutputMode; label: string }> = [
  { value: 'none', label: '不输出' },
  { value: 'after_each_question', label: '跟随每题后面' },
  { value: 'last_page', label: '集中到最后一页' },
];

export const TemplateOptionsPanel: React.FC = () => {
  const templateId = useHandoutStudioStore((s) => s.templateId);
  const options = useHandoutStudioStore((s) => s.options);
  const setTemplate = useHandoutStudioStore((s) => s.setTemplate);
  const updateOptions = useHandoutStudioStore((s) => s.updateOptions);

  return (
    <CustomScrollArea className="h-full bg-background" viewportClassName="space-y-3 p-3">
      {/* 1. 典型模板选择 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">典型排版模板</span>
          <span className="text-[11px] text-muted-foreground">一键切换</span>
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          {HANDOUT_TEMPLATES.map((tpl) => {
            const active = tpl.id === templateId;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setTemplate(tpl.id)}
                className={cn(
                  'rounded-xl border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-primary/60 bg-primary/[0.06]'
                    : 'border-border/40 bg-card/30 hover:border-border/70 hover:bg-foreground/[0.03]',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">{tpl.name}</span>
                  <span
                    className={cn(
                      'rounded-md px-1.5 py-0.5 text-[10px]',
                      active ? 'bg-primary/15 text-primary' : 'bg-foreground/[0.05] text-muted-foreground',
                    )}
                  >
                    {tpl.badge}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{tpl.shortDesc}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. 答案与讲解排列（核心选项，默认展开） */}
      <OptionSection title="答案与讲解排列" defaultOpen>
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">答案输出位置</div>
          <div className="space-y-1">
            {ANSWER_MODES.map((item) => {
              const active = options.answerOutputMode === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => updateOptions({ answerOutputMode: item.value })}
                  className={cn(
                    'flex w-full flex-col rounded-lg border px-2.5 py-1.5 text-left transition-colors',
                    active
                      ? 'border-primary/55 bg-primary/[0.06]'
                      : 'border-border/35 bg-background/60 hover:bg-foreground/[0.03]',
                  )}
                >
                  <span className={cn('text-xs', active ? 'font-medium text-primary' : 'text-foreground')}>
                    {item.label}
                  </span>
                  <span className="text-[10px] text-muted-foreground">{item.desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">讲解 / 解析位置</div>
          <div className="grid grid-cols-3 gap-1">
            {EXPLANATION_MODES.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => updateOptions({ explanationOutputMode: item.value })}
                className={cn(
                  'rounded-lg border px-1.5 py-1.5 text-[11px] transition-colors',
                  options.explanationOutputMode === item.value
                    ? 'border-primary/55 bg-primary/[0.08] font-medium text-primary'
                    : 'border-border/35 bg-background/60 text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>解答题作答区</span>
            {options.answerSpaceMode !== 'none' && (
              <span className="font-mono tabular-nums">{options.answerBlankLines} 行</span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ['none', '不留白'],
                ['lines', '空白留行'],
                ['box', '边框答题框'],
              ] as Array<[AnswerSpaceMode, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => updateOptions({ answerSpaceMode: val })}
                className={cn(
                  'rounded-lg border px-1.5 py-1 text-[11px] transition-colors',
                  options.answerSpaceMode === val
                    ? 'border-primary/55 bg-primary/[0.08] font-medium text-primary'
                    : 'border-border/35 bg-background/60 text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {options.answerSpaceMode !== 'none' && (
            <input
              type="range"
              min={2}
              max={10}
              value={options.answerBlankLines}
              onChange={(e) => updateOptions({ answerBlankLines: Number(e.target.value) })}
              className="w-full accent-primary"
            />
          )}
        </div>
      </OptionSection>

      {/* 3. 目录与页码 */}
      <OptionSection title="目录、页眉页脚与页码" defaultOpen>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={options.showToc}
            onCheckedChange={(v) => updateOptions({ showToc: Boolean(v) })}
          />
          <span>自动生成目录（TOC）</span>
        </label>
        {options.showToc && (
          <Input
            value={options.tocTitle}
            onChange={(e) => updateOptions({ tocTitle: e.target.value })}
            placeholder="目录标题"
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
        )}

        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={options.showPageNumbers}
            onCheckedChange={(v) => updateOptions({ showPageNumbers: Boolean(v) })}
          />
          <span>显示动态页码</span>
        </label>

        {options.showPageNumbers && (
          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={options.pageNumberFormat}
              onChange={(e) => updateOptions({ pageNumberFormat: e.target.value as PageNumberFormat })}
              className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
            >
              <option value="zh_total">第 1 页 / 共 N 页</option>
              <option value="slash">1 / N</option>
              <option value="dash">- 1 -</option>
            </select>
            <select
              value={options.pageNumberPosition}
              onChange={(e) => updateOptions({ pageNumberPosition: e.target.value as PageNumberPosition })}
              className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
            >
              <option value="bottom_center">底部居中</option>
              <option value="bottom_right">底部居右</option>
              <option value="top_right">顶部居右</option>
            </select>
          </div>
        )}

        <div className="space-y-1.5">
          <Input
            value={options.headerText}
            onChange={(e) => updateOptions({ headerText: e.target.value })}
            placeholder="页眉文字（留空不显示）"
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
          <Input
            value={options.footerText}
            onChange={(e) => updateOptions({ footerText: e.target.value })}
            placeholder="页脚文字（留空不显示）"
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
        </div>
      </OptionSection>

      {/* 4. 基础文档信息 */}
      <OptionSection title="卷头与基础信息" defaultOpen={false}>
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground">主标题</label>
          <Input
            value={options.title}
            onChange={(e) => updateOptions({ title: e.target.value })}
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground">副标题</label>
          <Input
            value={options.subtitle}
            onChange={(e) => updateOptions({ subtitle: e.target.value })}
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground">学科 / 讲次标签</label>
          <Input
            value={options.subjectLabel}
            onChange={(e) => updateOptions({ subjectLabel: e.target.value })}
            placeholder="如：高二数学 · 选修一"
            className="h-7 border-transparent bg-muted/30 text-xs focus:border-border focus-visible:ring-0"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={options.showStudentInfoBar}
            onCheckedChange={(v) => updateOptions({ showStudentInfoBar: Boolean(v) })}
          />
          <span>显示姓名/班级/学号/得分栏</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={options.showExamNotice}
            onCheckedChange={(v) => updateOptions({ showExamNotice: Boolean(v) })}
          />
          <span>显示答题注意事项</span>
        </label>
      </OptionSection>

      {/* 5. 页面与排版参数 */}
      <OptionSection title="页面、分栏与字号" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={options.paperSize}
            onChange={(e) => updateOptions({ paperSize: e.target.value as PaperSizeId })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="A4">A4 纸</option>
            <option value="A3">A3 纸</option>
            <option value="B5">B5 纸</option>
            <option value="16K">16K 纸</option>
          </select>
          <select
            value={options.orientation}
            onChange={(e) => updateOptions({ orientation: e.target.value as PageOrientation })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="portrait">纵向</option>
            <option value="landscape">横向</option>
          </select>
          <select
            value={String(options.columns)}
            onChange={(e) => updateOptions({ columns: e.target.value === '2' ? 2 : 1 })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="1">单栏排版</option>
            <option value="2">双栏排版</option>
          </select>
          <select
            value={options.marginPreset}
            onChange={(e) => updateOptions({ marginPreset: e.target.value as PageMarginPreset })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="standard">标准边距</option>
            <option value="moderate">适中边距</option>
            <option value="narrow">窄边距省纸</option>
          </select>
          <select
            value={options.fontSizePreset}
            onChange={(e) => updateOptions({ fontSizePreset: e.target.value as FontSizePreset })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="compact">紧凑 9.5pt</option>
            <option value="standard">标准 10.5pt</option>
            <option value="large">护眼 12pt</option>
          </select>
          <select
            value={options.spacingPreset}
            onChange={(e) => updateOptions({ spacingPreset: e.target.value as SpacingPreset })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="compact">紧凑题距</option>
            <option value="standard">标准题距</option>
            <option value="relaxed">宽松题距</option>
          </select>
        </div>
      </OptionSection>

      {/* 6. 题目组织与元信息 */}
      <OptionSection title="题目组织与标注" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={options.groupBy}
            onChange={(e) => updateOptions({ groupBy: e.target.value as GroupByMode })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="question_type">按题型分大题</option>
            <option value="knowledge_point">按知识点分节</option>
            <option value="source">按来源试卷分节</option>
            <option value="none">不分组连续</option>
          </select>
          <select
            value={options.numberingMode}
            onChange={(e) => updateOptions({ numberingMode: e.target.value as NumberingMode })}
            className="h-7 rounded-md border border-border/45 bg-background px-2 text-[11px]"
          >
            <option value="continuous">全卷连续编号</option>
            <option value="per_section">每节重新编号</option>
          </select>
        </div>
        <select
          value={options.optionLayout}
          onChange={(e) => updateOptions({ optionLayout: e.target.value as OptionLayoutMode })}
          className="h-7 w-full rounded-md border border-border/45 bg-background px-2 text-[11px]"
        >
          <option value="auto">选项排布：自动智能横排</option>
          <option value="4col">选项排布：一行四列</option>
          <option value="2col">选项排布：两行两列</option>
          <option value="1col">选项排布：竖排单列</option>
        </select>

        <div className="grid grid-cols-2 gap-1.5 pt-1">
          {(
            [
              ['showQuestionTypeBadge', '显示题型'],
              ['showDifficultyBadge', '显示难度'],
              ['showTagBadges', '显示考点标签'],
              ['showScorePlaceholder', '显示分值占位'],
              ['showUserNote', '显示个人笔记'],
              ['showReviewCheckboxes', '复盘勾选框'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-1.5 text-[11px] text-foreground">
              <Checkbox
                checked={options[key]}
                onCheckedChange={(v) => updateOptions({ [key]: Boolean(v) })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <label className="flex items-center gap-1.5 pt-1 text-[11px] text-muted-foreground">
          <Checkbox
            checked={options.latexBundleZipWithImages}
            onCheckedChange={(v) => updateOptions({ latexBundleZipWithImages: Boolean(v) })}
          />
          <span>LaTeX 含插图时打包为 .zip</span>
        </label>
      </OptionSection>
    </CustomScrollArea>
  );
};
