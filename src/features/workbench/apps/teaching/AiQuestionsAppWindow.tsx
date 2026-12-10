import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createEmpty, dstu, type DstuNode } from '@/dstu';
import AiQuestionGenerationPanel from '@/components/AiQuestionGenerationPanel';
import { DsButton } from '@/components/ui/DsButton';

export default function AiQuestionsAppWindow() {
  const { t } = useTranslation('workbench');
  const [banks, setBanks] = useState<DstuNode[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [target, setTarget] = useState<DstuNode | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const result = await dstu.list('/', { typeFilter: 'exam', sortBy: 'updatedAt', sortOrder: 'desc', limit: 500 });
      if (!active) return;
      if (result.ok) setBanks(result.value);
      else setError(result.error.toUserMessage());
    };
    void load();
    const unwatch = dstu.watch('*', () => void load());
    return () => { active = false; unwatch(); };
  }, []);

  const createBank = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await createEmpty({ type: 'exam' });
      if (!result.ok) {
        setError(result.error.toUserMessage());
        return;
      }
      const bank = result.value;
      setBanks(current => [bank, ...current.filter(item => item.id !== bank.id)]);
      setSelectedId(bank.id);
      setTarget(bank);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const selected = banks.find(bank => bank.id === selectedId);
  return (
    <div className="flex h-full flex-col gap-4 overflow-auto p-6">
      <label className="flex max-w-lg flex-col gap-2 text-sm">
        {t('aiQuestions.destination')}
        <select className="rounded-md border bg-background p-2" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
          <option value="">{t('aiQuestions.choose')}</option>
          {banks.map(bank => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <DsButton disabled={!selected || busy} onClick={() => selected && setTarget(selected)}>{t('apps.aiQuestions')}</DsButton>
        <DsButton variant="outline" disabled={busy} onClick={() => void createBank()}>{t('aiQuestions.create')}</DsButton>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {target && <AiQuestionGenerationPanel open examId={target.id} examName={target.name}
        onOpenChange={open => { if (!open) setTarget(null); }} />}
    </div>
  );
}
