import React, { useState, useEffect, useRef, useMemo } from 'react';
import { teachingApi } from '@/features/workspace-teaching/api';
import { ResourceShareDialog, SHARE_LEVEL_LABELS } from '@/features/workspace-teaching/ResourceShareDialog';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import {
  cardNumber,
  visibleMark,
  guides,
  totals,
  type BackgroundJobState,
  type Draft,
  type InlineEdit,
  type PageRef,
  type Row,
  type Version,
} from './analysis';
import { html, poster, png } from './report';
import { importPages, transform, DEFAULT_PAGE_MAX_EDGE } from './pages';
import './diagnosis.css';

type RecordData = { id: string; revision: number; mine: boolean; body: Draft };
type ListItem = {
  id: string;
  title: string;
  status?: string;
  subject?: string;
  grade?: string;
  student?: string;
  exam?: string;
  date: string;
  levels: string[];
  activeJob?: BackgroundJobState | null;
};

type ReviewFilter = 'issues' | 'ai' | 'loss' | 'all';

const ENDPOINT = '/api/teaching/diagnoses';
const TEMPLATES = ['失分分析与提分方案', '通用学情诊断'] as const;
const ROLES = ['自动识别', '试卷', '答题卡', '作答卷', '答案与批改', '混合页'] as const;
const SOFT_PAGE_LIMIT = 20;
const HARD_PAGE_LIMIT = 30;

async function apiJson<T = any>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(ENDPOINT + path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '请求失败');
  return data as T;
}

function blankRecord(): RecordData {
  return {
    id: '',
    revision: 0,
    mine: true,
    body: {
      title: '',
      student: '',
      subjectId: '',
      subject: '数学',
      grade: '',
      target: '',
      exam: '',
      template: '失分分析与提分方案',
      png: true,
      html: true,
      pages: [],
      history: [],
    },
  };
}

function pageImageSrc(p: PageRef | undefined): string {
  if (!p) return '';
  return p.image || p.imageUrl || '';
}

const renderedCache = new WeakMap<Version, Map<string, Blob>>();
async function buildArtifact(v: Version, format: string): Promise<Blob> {
  const files = renderedCache.get(v) ?? new Map<string, Blob>();
  renderedCache.set(v, files);
  const prior = files.get(format);
  if (prior) return prior;
  const file =
    format === 'PNG'
      ? await png(v)
      : new Blob([format === 'MD' ? v.log : html(v)], {
          type: format === 'MD' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8',
        });
  files.set(format, file);
  return file;
}

async function saveFile(v: Version, format: string) {
  const name = (v.title + '_' + v.date.slice(0, 10)).replace(/[\\/:*?"<>|]/g, '_');
  let data: Blob;
  if (format === 'ZIP') {
    const { default: Zip } = await import('jszip');
    const zip = new Zip();
    for (const key of ['MD', ...(v.html ? ['HTML'] : []), ...(v.png ? ['PNG'] : [])]) {
      zip.file(name + '.' + key.toLowerCase(), await buildArtifact(v, key));
    }
    data = await zip.generateAsync({ type: 'blob' });
  } else {
    data = await buildArtifact(v, format);
  }
  const link = document.createElement('a');
  link.download = name + '.' + format.toLowerCase();
  link.href = URL.createObjectURL(data);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

/** Interactive image canvas supporting wheel zoom + mouse drag pan. */
function ZoomCanvas({
  src,
  alt,
  label,
  zoom,
  onZoomChange,
}: {
  src: string;
  alt: string;
  label?: string;
  zoom: number;
  onZoomChange: (next: number) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  return (
    <div className="dx-canvas-box">
      {label && <span className="dx-canvas-label">{label}</span>}
      <div
        ref={boxRef}
        className="dx-canvas-inner"
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.12 : 0.89;
              onZoomChange(Math.max(40, Math.min(300, Math.round(zoom * factor))));
            }
          }
        }}
        onMouseDown={(e) => {
          if (e.button !== 0 || !boxRef.current) return;
          dragRef.current = {
            x: e.clientX,
            y: e.clientY,
            left: boxRef.current.scrollLeft,
            top: boxRef.current.scrollTop,
          };
        }}
        onMouseMove={(e) => {
          if (!dragRef.current || !boxRef.current) return;
          boxRef.current.scrollLeft = dragRef.current.left - (e.clientX - dragRef.current.x);
          boxRef.current.scrollTop = dragRef.current.top - (e.clientY - dragRef.current.y);
        }}
        onMouseUp={() => {
          dragRef.current = null;
        }}
        onMouseLeave={() => {
          dragRef.current = null;
        }}
      >
        {src ? (
          <img
            className="dx-canvas-img"
            src={src}
            alt={alt}
            draggable={false}
            style={{ width: zoom === 100 ? '100%' : `${zoom}%` }}
          />
        ) : (
          <div style={{ padding: 40, color: '#64748b' }}>暂无可显示原图</div>
        )}
      </div>
    </div>
  );
}

export default function DiagnosisApp() {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  if (!principal?.scopes.some((scope) => scope === 'qbank:item:manage:own' || scope === 'admin:org:manage')) {
    return <div className="p-6">仅教师或管理员可使用学情诊断</div>;
  }
  return <DiagnosisWorkspace key={principal.userId} />;
}

function DiagnosisWorkspace() {
  const [rec, setRec] = useState<RecordData | null>(null);
  const [items, setItems] = useState<ListItem[]>([]);
  const [shared, setShared] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [subjects, setSubjects] = useState<{ name: string; id: string }[]>([]);

  // List filters
  const [query, setQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('');

  // Status & UI state
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyMsg, setBusyMsg] = useState('');
  const [job, setJob] = useState<BackgroundJobState | null>(null);
  const [tab, setTab] = useState<'核对' | 'HTML' | 'PNG' | 'MD'>('核对');
  const [versionIdx, setVersionIdx] = useState(-1);
  const [settingsDrawer, setSettingsDrawer] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  // Dual-pane workbench state
  const [splitPct, setSplitPct] = useState(52);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [pageIdx, setPageIdx] = useState(0);
  const [secondaryPageIdx, setSecondaryPageIdx] = useState<number | null>(null);
  const [dualPageMode, setDualPageMode] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [activeRowId, setActiveRowId] = useState<string>('');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('issues');
  const [showAlerts, setShowAlerts] = useState(false);

  // Revision state (inline quick edits + sticky natural language box)
  const [pendingEdits, setPendingEdits] = useState<Record<string, InlineEdit>>({});
  const [teacherPrompt, setTeacherPrompt] = useState('');
  const [confirmTotalDraft, setConfirmTotalDraft] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const workbenchRef = useRef<HTMLDivElement>(null);

  const refreshList = async () => {
    try {
      const list = await apiJson<ListItem[]>(shared ? '?shared=1' : '');
      setItems(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    setItems([]);
    void refreshList();
  }, [shared]);

  useEffect(() => {
    teachingApi
      .getContext()
      .then((c) => setSubjects(c.subjects))
      .catch((e) => setError(String(e)));
  }, []);

  // Poll live background job status (closing/reopening window resumes cleanly!)
  useEffect(() => {
    if (!rec?.id || !job?.running) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await apiJson<{ job: BackgroundJobState | null }>(`/job?id=${encodeURIComponent(rec.id)}`);
        if (cancelled) return;
        const latest = res.job;
        setJob(latest);
        if (latest && !latest.running) {
          if (latest.stage === 'done') {
            const fresh = await apiJson<RecordData>(`?id=${encodeURIComponent(rec.id)}`);
            if (cancelled) return;
            setRec(fresh);
            setVersionIdx(-1);
            setPendingEdits({});
            setTeacherPrompt('');
            setConfirmTotalDraft(null);
            const latestV = fresh.body.history.at(-1);
            const hasIssues = latestV ? totals(latestV.a).warnings.length > 0 : false;
            setReviewFilter(hasIssues ? 'issues' : 'all');
            setTab('核对');
            setNotice('后台诊断已完成，已加载最新版本。');
          } else if (latest.stage === 'error' && latest.error) {
            setError(latest.error);
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rec?.id, job?.running]);

  // Resizable split pane drag listener
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: MouseEvent) => {
      if (!workbenchRef.current) return;
      const rect = workbenchRef.current.getBoundingClientRect();
      const next = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(30, Math.min(72, next)));
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSplit]);

  const d = rec?.body;
  const v: Version | undefined = d?.history.at(versionIdx);
  const stats = useMemo(() => (v ? totals(v.a) : null), [v]);

  function openRecord(next: RecordData | null) {
    setRec(next);
    setJob(next?.body.activeJob ?? null);
    setPageIdx(0);
    setSecondaryPageIdx(null);
    setZoom(100);
    setVersionIdx(-1);
    setTab('核对');
    setTeacherPrompt('');
    setPendingEdits({});
    setConfirmTotalDraft(null);
    setSettingsDrawer(false);
    setExportMenuOpen(false);
    setError('');
    setNotice('');
    setShareOpen(false);
    const latestV = next?.body.history.at(-1);
    if (latestV) {
      const hasIssues = totals(latestV.a).warnings.length > 0;
      setReviewFilter(hasIssues ? 'issues' : 'all');
      setActiveRowId(latestV.a.rows.find((r) => r.issue)?.id ?? latestV.a.rows[0]?.id ?? '');
    } else {
      setActiveRowId('');
    }
  }

  function patchDraft(changes: Partial<Draft>) {
    setRec((old) => (old ? { ...old, body: { ...old.body, ...changes } } : old));
  }

  async function withBusy(label: string, fn: () => Promise<void>) {
    if (busyMsg) return;
    setError('');
    setNotice('');
    setBusyMsg(label);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyMsg('');
    }
  }

  async function handleImportFiles(files: FileList) {
    if (!d || !files.length) return;
    const imported = await importPages(files);
    const existingHashes = new Set(d.pages.map((p) => p.hash));
    let dupCount = 0;
    const unique: PageRef[] = [];
    for (const item of imported) {
      if (existingHashes.has(item.hash)) {
        dupCount += 1;
        continue;
      }
      existingHashes.add(item.hash);
      unique.push(item);
    }
    const merged = [...d.pages, ...unique];
    if (merged.length > HARD_PAGE_LIMIT) {
      throw Error(`单次诊断最多支持 ${HARD_PAGE_LIMIT} 页（当前将达到 ${merged.length} 页），请移除无关页或分批处理`);
    }
    if (dupCount > 0) setNotice(`已自动跳过 ${dupCount} 张重复页面。`);
    else if (merged.length > SOFT_PAGE_LIMIT) setNotice(`已导入 ${merged.length} 页（超过 ${SOFT_PAGE_LIMIT} 页建议精简空白页以加快分析）。`);
    patchDraft({
      pages: merged,
      exam: d.exam || files[0]!.name.replace(/\.[^.]+$/, ''),
    });
    if (d.pages.length === 0 && merged.length > 0) setPageIdx(0);
  }

  /** Persist lightweight metadata + upload any new/rotated page blobs into decoupled storage. */
  async function persistDraftAndPages(draftOverride?: Partial<Draft>): Promise<RecordData> {
    if (!rec || !d) throw Error('未打开诊断记录');
    const merged: Draft = {
      ...d,
      ...draftOverride,
      subjectId: d.subjectId || subjects.find((s) => s.name === (draftOverride?.subject ?? d.subject))?.id || '',
      title: `${draftOverride?.student ?? d.student} · ${draftOverride?.grade ?? d.grade}${draftOverride?.subject ?? d.subject} ｜ ${draftOverride?.exam ?? d.exam}`,
    };
    if (!merged.student.trim() || !merged.exam.trim() || !merged.pages.length) {
      throw Error('请填写学生姓名/代号、考试名称并导入至少 1 页材料');
    }

    // 1. Save lightweight record metadata first (strip large inline data URLs if already uploaded)
    const metaPages = merged.pages.map((p) => ({
      hash: p.hash,
      name: p.name,
      role: p.role,
      rotation: p.rotation ?? 0,
      width: p.width,
      height: p.height,
      ...(p.ocr ? { ocr: p.ocr } : {}),
    }));
    const saveRes = await apiJson<{ id: string; revision: number; pages: PageRef[] }>(
      rec.id ? `?id=${encodeURIComponent(rec.id)}&revision=${rec.revision}` : '',
      'POST',
      { ...merged, pages: metaPages, status: merged.status || '已保存材料' },
    );

    // 2. Upload only pages that have local unsaved `image` data URLs
    const toUpload = merged.pages.filter((p) => p.image && p.image.startsWith('data:'));
    if (toUpload.length > 0) {
      await apiJson(`/pages?id=${encodeURIComponent(saveRes.id)}`, 'POST', {
        pages: toUpload.map((p) => ({
          hash: p.hash,
          name: p.name,
          role: p.role,
          rotation: p.rotation ?? 0,
          width: p.width,
          height: p.height,
          image: p.image,
        })),
      });
    }

    const updatedRec: RecordData = {
      id: saveRes.id,
      revision: saveRes.revision,
      mine: true,
      body: {
        ...merged,
        pages: saveRes.pages,
      },
    };
    setRec(updatedRec);
    return updatedRec;
  }

  /** Start server-side background job (closing window will NOT cancel!). */
  async function startBackgroundDiagnosis(opts: {
    action: 'diagnose' | 'reanalyze' | 'reextract';
    reextractHashes?: string[];
    overrideConfirmTotal?: number | null;
  }) {
    const saved = await persistDraftAndPages({ status: '后台处理中' });
    const inlineEditsList = Object.values(pendingEdits);
    const confirmTotalValue =
      opts.overrideConfirmTotal !== undefined ? opts.overrideConfirmTotal : confirmTotalDraft;
    const res = await apiJson<{ job: BackgroundJobState }>(`/run?id=${encodeURIComponent(saved.id)}`, 'POST', {
      action: opts.action,
      reextractHashes: opts.reextractHashes,
      teacherPrompt: teacherPrompt.trim(),
      inlineEdits: inlineEditsList,
      confirmTotal: confirmTotalValue,
      template: saved.body.template,
      target: saved.body.target,
      png: saved.body.png,
      html: saved.body.html,
    });
    setJob(res.job);
    setSettingsDrawer(false);
    setNotice(
      opts.action === 'reanalyze'
        ? '已提交后台纯文本重分析（零图片重传），可放心切页或关闭窗口。'
        : '已提交后台多模态分析任务，关闭窗口不会中断处理。',
    );
  }

  /** Switch display template with ZERO LLM calls. */
  async function handleSwitchTemplate(nextTemplate: string) {
    if (!rec || !d) return;
    if (!rec.id || !d.history.length) {
      patchDraft({ template: nextTemplate });
      return;
    }
    await withBusy('切换展示模板（零模型调用）', async () => {
      const updated = await apiJson<RecordData>(`/template?id=${encodeURIComponent(rec.id)}`, 'POST', {
        template: nextTemplate,
        versionIndex: versionIdx === -1 ? d.history.length - 1 : versionIdx,
      });
      setRec(updated);
      setNotice(`已切换为「${nextTemplate}」（零模型调用，数据实时同步）。`);
    });
  }

  async function handleRotatePage(idx: number) {
    if (!d || !d.pages[idx]) return;
    const target = d.pages[idx]!;
    const src = pageImageSrc(target);
    if (!src) return;
    await withBusy('旋转页面', async () => {
      const rotated = await transform(src, true, DEFAULT_PAGE_MAX_EDGE);
      const nextPages = d.pages.slice();
      nextPages[idx] = {
        ...target,
        hash: rotated.hash,
        width: rotated.width,
        height: rotated.height,
        rotation: ((target.rotation ?? 0) + 90) % 360,
        hasFacts: false,
        image: rotated.dataUrl,
        imageUrl: undefined,
      };
      patchDraft({ pages: nextPages });
    });
  }

  function jumpToRow(r: Row) {
    setActiveRowId(r.id);
    if (!d?.pages.length) return;
    const cardP = r.cardPages?.[0];
    const examP = r.examPages?.[0];
    const primary = cardP ?? r.pages[0] ?? 1;
    setPageIdx(Math.max(0, Math.min(d.pages.length - 1, primary - 1)));
    if (examP && cardP && examP !== cardP) {
      setSecondaryPageIdx(Math.max(0, Math.min(d.pages.length - 1, examP - 1)));
    } else if (r.pages.length >= 2) {
      const alt = r.pages.find((pNo) => pNo !== primary);
      setSecondaryPageIdx(alt ? Math.max(0, Math.min(d.pages.length - 1, alt - 1)) : null);
    } else {
      setSecondaryPageIdx(null);
    }
  }

  function updateInlineEdit(row: Row, patch: Partial<InlineEdit>) {
    setPendingEdits((prev) => {
      const cur = prev[row.id] ?? { id: row.id };
      const next = { ...cur, ...patch };
      return { ...prev, [row.id]: next };
    });
  }

  // Filtered rows for Review Workbench
  const filteredRows = useMemo(() => {
    if (!v) return [];
    return v.a.rows.filter((r) => {
      if (reviewFilter === 'issues') return Boolean(r.issue?.trim()) || r.score === null;
      if (reviewFilter === 'ai') return Boolean(r.aiGraded) || r.source.includes('AI');
      if (reviewFilter === 'loss') return r.score !== null && r.max !== null && r.score < r.max;
      return true;
    });
  }, [v, reviewFilter]);

  const issueCount = useMemo(
    () => (v ? v.a.rows.filter((r) => Boolean(r.issue?.trim()) || r.score === null).length : 0),
    [v],
  );
  const aiCount = useMemo(
    () => (v ? v.a.rows.filter((r) => Boolean(r.aiGraded) || r.source.includes('AI')).length : 0),
    [v],
  );
  const lossCount = useMemo(
    () => (v ? v.a.rows.filter((r) => r.score !== null && r.max !== null && r.score < r.max).length : 0),
    [v],
  );

  function stepIssue(delta: -1 | 1) {
    if (!filteredRows.length) return;
    const curIndex = filteredRows.findIndex((r) => r.id === activeRowId);
    const nextIndex = curIndex < 0 ? 0 : (curIndex + delta + filteredRows.length) % filteredRows.length;
    jumpToRow(filteredRows[nextIndex]!);
  }

  const activeRow = v?.a.rows.find((r) => r.id === activeRowId);
  const activeLinkedPages = new Set(activeRow?.pages ?? []);

  // ==================================================================
  // STATE 1: LIST VIEW
  // ==================================================================
  if (!rec || !d) {
    const filteredList = items.filter((item) => {
      if (query && !item.title.toLowerCase().includes(query.toLowerCase())) return false;
      if (subjectFilter && item.subject !== subjectFilter) return false;
      if (statusFilter && !(item.status ?? '').includes(statusFilter)) return false;
      if (levelFilter && !item.levels.includes(levelFilter)) return false;
      return true;
    });

    return (
      <div className="dx">
        <div className="dx-topbar">
          <div className="dx-topbar-left">
            <h2 className="dx-title">学情诊断</h2>
            <button aria-pressed={!shared} onClick={() => { setShared(false); setLevelFilter(''); }}>
              我的诊断
            </button>
            <button aria-pressed={shared} onClick={() => { setShared(true); setLevelFilter(''); }}>
              共享诊断
            </button>
          </div>
          <div className="dx-topbar-right">
            <button onClick={() => void refreshList()}>刷新</button>
            <button
              className="dx-primary"
              onClick={() => {
                const fresh = blankRecord();
                fresh.body.subjectId = subjects.find((s) => s.name === '数学')?.id || '';
                openRecord(fresh);
              }}
            >
              ＋ 导入试卷
            </button>
          </div>
        </div>

        {error && (
          <div className="dx-banner error" role="alert">
            <span>{error}</span>
            <button className="dx-ghost" onClick={() => setError('')}>✕</button>
          </div>
        )}

        <div className="dx-scroll">
          <div className="dx-list-filters">
            <input
              placeholder="搜索学生姓名、学科或考试名称"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ minWidth: 220 }}
            />
            <select value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)}>
              <option value="">全部学科</option>
              {Object.keys(guides).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">全部状态</option>
              <option value="待核对">待核对</option>
              <option value="已完成">已完成</option>
              <option value="处理中">分析中</option>
              <option value="保存">草稿</option>
            </select>
            {shared && (
              <select value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)}>
                <option value="">全部共享范围</option>
                {Object.entries(SHARE_LEVEL_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </select>
            )}
          </div>

          {!filteredList.length ? (
            <div className="dx-empty-card">
              <h3>{shared ? '暂无共享诊断' : '从一份试卷开始学情诊断'}</h3>
              <p>
                {shared
                  ? '其他老师定向共享或按学科/班级/全校共享的诊断记录将显示在这里。'
                  : '支持 PDF、JPG、PNG 混选导入；后台小批量多模态直读原图，每页仅发 1 次图，支持高效双栏核对与离线报告导出。'}
              </p>
            </div>
          ) : (
            <div className="dx-list-table">
              {filteredList.map((item) => {
                const isRunning = item.activeJob?.running;
                const badgeCls = isRunning
                  ? 'info'
                  : item.status?.includes('完成')
                    ? 'ok'
                    : item.status?.includes('核对') || item.status?.includes('重试')
                      ? 'warn'
                      : '';
                return (
                  <div key={item.id} className="dx-list-item">
                    <button
                      className="dx-list-item-title"
                      onClick={() =>
                        void withBusy('打开诊断记录', async () => {
                          openRecord(await apiJson<RecordData>(`?id=${encodeURIComponent(item.id)}`));
                        })
                      }
                    >
                      {item.title}
                    </button>
                    <span className="dx-badge">{item.subject || '未设学科'}</span>
                    <span className={`dx-badge ${badgeCls}`}>
                      {isRunning
                        ? `${item.activeJob!.processedPages}/${item.activeJob!.totalPages} 页分析中`
                        : item.status || '草稿'}
                    </span>
                    <small style={{ color: 'hsl(var(--muted-foreground))' }}>
                      {new Date(item.date).toLocaleString()}
                    </small>
                    <div className="dx-row">
                      <button
                        onClick={() =>
                          void withBusy('打开诊断记录', async () => {
                            openRecord(await apiJson<RecordData>(`?id=${encodeURIComponent(item.id)}`));
                          })
                        }
                      >
                        {item.status?.includes('核对') ? '继续核对' : '查看'}
                      </button>
                      {!shared && (
                        <button
                          className="dx-danger"
                          onClick={() => {
                            if (!confirm('确认删除该诊断记录、原图缓存及全部版本，并撤销已有共享？')) return;
                            void withBusy('删除记录', async () => {
                              await apiJson(`?id=${encodeURIComponent(item.id)}`, 'DELETE');
                              await refreshList();
                            });
                          }}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const mine = rec.mine;
  const isRunning = Boolean(job?.running);
  const editable = mine && !busyMsg && !isRunning;
  const hasVersions = d.history.length > 0;
  const currentPage = d.pages[pageIdx];
  const secondaryPage =
    secondaryPageIdx !== null && secondaryPageIdx !== pageIdx
      ? d.pages[secondaryPageIdx]
      : d.pages[pageIdx + 1] ?? d.pages[pageIdx - 1];
  const outputs = (['MD', 'HTML', 'PNG'] as const).filter(
    (f) => f === 'MD' || (f === 'PNG' ? v?.png : v?.html),
  );
  const pendingCount = Object.keys(pendingEdits).length + (confirmTotalDraft !== null ? 1 : 0);

  // Shared Settings / Materials Editor UI (used in State 2 Setup View AND State 3 Drawer)
  const renderMaterialsEditor = (inDrawer: boolean) => (
    <div
      className={inDrawer ? '' : 'dx-card'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (editable) void withBusy('导入页面', () => handleImportFiles(e.dataTransfer.files));
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        accept=".pdf,.jpg,.jpeg,.png"
        onChange={(e) => {
          const el = e.currentTarget;
          if (!el.files?.length) return;
          void withBusy('渲染高清页面', async () => {
            try {
              await handleImportFiles(el.files!);
            } finally {
              el.value = '';
            }
          });
        }}
      />
      <button
        disabled={!editable}
        className="dx-upload-zone"
        onClick={() => fileInputRef.current?.click()}
      >
        ＋ 选择或拖入试卷 / 答题卡 / 答案（PDF、JPG、PNG，已导入 {d.pages.length}/{HARD_PAGE_LIMIT} 页）
      </button>

      {!d.pages.length ? (
        <div className="dx-empty-card">
          一次可混选试卷、答题卡与标准答案，无需按类拆分文件。每页将以高清（2048px）直入多模态事实提取。
        </div>
      ) : (
        <div className="dx-thumb-grid">
          {d.pages.map((p, idx) => (
            <div key={`${p.hash}-${idx}`} className="dx-thumb-card">
              <div className="dx-row" style={{ justifyContent: 'space-between' }}>
                <span className="dx-badge">第 {idx + 1} 页</span>
                {p.hasFacts && <span className="dx-badge ok">已缓存</span>}
              </div>
              <img src={pageImageSrc(p)} alt={p.name} />
              <small style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                {p.name}
              </small>
              <select
                disabled={!editable}
                value={p.role}
                onChange={(e) =>
                  patchDraft({
                    pages: d.pages.map((x, i) => (i === idx ? { ...x, role: e.target.value } : x)),
                  })
                }
              >
                {ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <div className="dx-row" style={{ justifyContent: 'space-between' }}>
                <button
                  disabled={!editable || idx === 0}
                  title="前移"
                  onClick={() => {
                    const next = d.pages.slice();
                    next.splice(idx - 1, 0, next.splice(idx, 1)[0]!);
                    patchDraft({ pages: next });
                  }}
                >
                  ◀
                </button>
                <button
                  disabled={!editable || idx === d.pages.length - 1}
                  title="后移"
                  onClick={() => {
                    const next = d.pages.slice();
                    next.splice(idx + 1, 0, next.splice(idx, 1)[0]!);
                    patchDraft({ pages: next });
                  }}
                >
                  ▶
                </button>
                <button disabled={!editable} title="顺时针旋转90°" onClick={() => void handleRotatePage(idx)}>
                  ↻
                </button>
                <button
                  disabled={!editable}
                  className="dx-danger"
                  title="移除该页"
                  onClick={() => {
                    patchDraft({ pages: d.pages.filter((_, i) => i !== idx) });
                    if (pageIdx >= d.pages.length - 1) setPageIdx(Math.max(0, d.pages.length - 2));
                  }}
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderMetadataForm = (inDrawer: boolean) => (
    <div className={inDrawer ? '' : 'dx-card'} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>考试与报告设置</h3>
      <div className="dx-form-grid">
        <label>
          学生姓名 / 代号 *
          <input disabled={!editable} value={d.student} onChange={(e) => patchDraft({ student: e.target.value })} placeholder="如：王杨淑雅" />
        </label>
        <label>
          年级
          <input disabled={!editable} value={d.grade} onChange={(e) => patchDraft({ grade: e.target.value })} placeholder="如：九年级" />
        </label>
        <label>
          考试名称 *
          <input disabled={!editable} value={d.exam} onChange={(e) => patchDraft({ exam: e.target.value })} placeholder="如：期中测试" />
        </label>
        <label>
          阶段目标（可选）
          <input disabled={!editable} value={d.target} onChange={(e) => patchDraft({ target: e.target.value })} placeholder="如：85分 或 80–90分" />
        </label>
        <label>
          学科
          <select
            disabled={!editable || !!rec.id}
            value={d.subject}
            onChange={(e) =>
              patchDraft({
                subject: e.target.value,
                subjectId: subjects.find((s) => s.name === e.target.value)?.id || '',
              })
            }
          >
            {[...new Set([...Object.keys(guides), ...subjects.map((s) => s.name)])].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          报告模板
          <select
            disabled={!editable}
            value={d.template}
            onChange={(e) => void handleSwitchTemplate(e.target.value)}
          >
            {TEMPLATES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
      </div>
      <small style={{ color: 'hsl(var(--muted-foreground))' }}>
        学科要点：{guides[d.subject] || guides.自定义}
      </small>
      <div className="dx-row">
        <label className="dx-row" style={{ gap: 4 }}>
          <input type="checkbox" disabled={!editable} checked={d.png} onChange={(e) => patchDraft({ png: e.target.checked })} />
          手机长图 PNG
        </label>
        <label className="dx-row" style={{ gap: 4 }}>
          <input type="checkbox" disabled={!editable} checked={d.html} onChange={(e) => patchDraft({ html: e.target.checked })} />
          电脑交互报告 HTML
        </label>
        <span className="dx-badge">Markdown 日志 · 每次必出</span>
      </div>
      <small style={{ color: 'hsl(var(--muted-foreground))' }}>
        多模态小批量直读原图（每有效页仅发 1 次图），后台执行不因关窗中断；无原判无答案的主观题先自动评分并在核对页集中提示，补充后可跑第二版。
      </small>
      <div className="dx-row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
        <button
          disabled={!editable}
          onClick={() =>
            void withBusy('保存材料草稿', async () => {
              await persistDraftAndPages({ status: '已保存材料' });
              setNotice('材料与配置已保存为私人草稿。');
            })
          }
        >
          保存草稿
        </button>
        <button
          className="dx-primary"
          disabled={!editable || !d.pages.length}
          onClick={() =>
            void withBusy('提交后台诊断任务', () =>
              startBackgroundDiagnosis({ action: hasVersions ? 'reanalyze' : 'diagnose' }),
            )
          }
        >
          {hasVersions ? '保存并重新分析' : '开始诊断'}
        </button>
      </div>
    </div>
  );

  // ==================================================================
  // STATE 2: IMPORT & SETUP VIEW (no analysis versions yet)
  // ==================================================================
  if (!hasVersions) {
    return (
      <div className="dx">
        <div className="dx-topbar">
          <div className="dx-topbar-left">
            <button onClick={() => { openRecord(null); void refreshList(); }}>‹ 返回列表</button>
            <h2 className="dx-title">{d.title || '新建学情诊断 · 导入与配置'}</h2>
          </div>
          <div className="dx-topbar-right">
            {isRunning && (
              <button
                className="dx-danger"
                onClick={() =>
                  void withBusy('取消后台任务', async () => {
                    const res = await apiJson<{ job: BackgroundJobState | null }>(
                      `/cancel?id=${encodeURIComponent(rec.id)}`,
                      'POST',
                    );
                    setJob(res.job);
                  })
                }
              >
                停止任务
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="dx-banner error" role="alert">
            <span>{error}</span>
            <button className="dx-ghost" onClick={() => setError('')}>✕</button>
          </div>
        )}
        {(isRunning || busyMsg) && (
          <div className="dx-banner progress">
            <div className="dx-row">
              <strong>{busyMsg || job?.stageLabel}</strong>
              {job && (
                <>
                  <span className="dx-progress-bar">
                    <i
                      style={{
                        width: `${job.totalPages ? Math.round((job.processedPages / job.totalPages) * 100) : 15}%`,
                      }}
                    />
                  </span>
                  <span>
                    页数 {job.processedPages}/{job.totalPages} · 缓存命中 {job.cacheHits} · 已发图 {job.sentImages}
                  </span>
                </>
              )}
            </div>
            <span className="dx-badge ok">后台运行中 · 关窗不中断</span>
          </div>
        )}
        {notice && !error && !isRunning && (
          <div className="dx-banner progress">
            <span>{notice}</span>
            <button className="dx-ghost" onClick={() => setNotice('')}>✕</button>
          </div>
        )}

        <div className="dx-scroll">
          <div className="dx-setup-grid">
            {renderMaterialsEditor(false)}
            {renderMetadataForm(false)}
          </div>
        </div>
      </div>
    );
  }

  // ==================================================================
  // STATE 3: DETAIL WORKBENCH VIEW (Fixed Topbar + Dual-Pane Independent Scroll)
  // ==================================================================
  return (
    <div className="dx">
      {/* Compact Sticky Top Bar */}
      <div className="dx-topbar">
        <div className="dx-topbar-left">
          <button onClick={() => { openRecord(null); void refreshList(); }}>‹ 记录</button>
          <h2 className="dx-title" title={d.title}>{d.title}</h2>
          <select
            value={versionIdx === -1 ? d.history.length - 1 : versionIdx}
            onChange={(e) => {
              setVersionIdx(+e.target.value);
              setTab('核对');
            }}
          >
            {d.history.map((ver, i) => (
              <option key={i} value={i}>
                第 {i + 1} 版 · {new Date(ver.date).toLocaleString()}
              </option>
            ))}
          </select>
        </div>

        <div className="dx-topbar-right">
          {mine && (
            <select
              title="切换展示模板（零模型调用）"
              disabled={isRunning || !!busyMsg}
              value={v?.template || d.template}
              onChange={(e) => void handleSwitchTemplate(e.target.value)}
            >
              {TEMPLATES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          )}
          {mine && (
            <button onClick={() => setSettingsDrawer(true)}>
              材料与设置 ({d.pages.length}页)
            </button>
          )}
          {mine && <button onClick={() => setShareOpen(true)}>共享</button>}
          {v && (
            <div className="dx-menu-wrap">
              <button className="dx-primary" onClick={() => setExportMenuOpen((o) => !o)}>
                导出 ▾
              </button>
              {exportMenuOpen && (
                <div className="dx-menu" onMouseLeave={() => setExportMenuOpen(false)}>
                  {outputs.map((fmt) => (
                    <button
                      key={fmt}
                      onClick={() => {
                        setExportMenuOpen(false);
                        void withBusy(`导出 ${fmt}`, () => saveFile(v, fmt));
                      }}
                    >
                      下载 {fmt}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      setExportMenuOpen(false);
                      void withBusy('打包导出 ZIP', () => saveFile(v, 'ZIP'));
                    }}
                  >
                    打包导出全部 (.zip)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* View Switcher Bar */}
      <div className="dx-tabs">
        <div className="dx-row">
          {(['核对', ...outputs] as const).map((k) => (
            <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {{ 核对: '识别核对', HTML: '交互报告', PNG: '手机长图', MD: '分析日志' }[k]}
              {k === '核对' && issueCount > 0 && <span className="dx-badge warn">{issueCount}</span>}
            </button>
          ))}
        </div>
        <div className="dx-row">
          {!mine && <span className="dx-badge info">共享只读模式（可对照原图与报告）</span>}
          {v && <small style={{ color: 'hsl(var(--muted-foreground))' }}>模型：{v.model}</small>}
        </div>
      </div>

      {/* Alerts & Live Background Job Banner */}
      {error && (
        <div className="dx-banner error" role="alert">
          <span>{error}</span>
          <button className="dx-ghost" onClick={() => setError('')}>✕</button>
        </div>
      )}
      {(isRunning || busyMsg) && (
        <div className="dx-banner progress">
          <div className="dx-row">
            <strong>{busyMsg || job?.stageLabel}</strong>
            {job && (
              <>
                <span className="dx-progress-bar">
                  <i
                    style={{
                      width: `${job.totalPages ? Math.round((job.processedPages / job.totalPages) * 100) : 20}%`,
                    }}
                  />
                </span>
                <span>
                  页数 {job.processedPages}/{job.totalPages} · 缓存命中 {job.cacheHits} · 发图 {job.sentImages}
                </span>
              </>
            )}
          </div>
          {isRunning && mine && (
            <button
              className="dx-danger"
              onClick={() =>
                void withBusy('取消任务', async () => {
                  const res = await apiJson<{ job: BackgroundJobState | null }>(
                    `/cancel?id=${encodeURIComponent(rec.id)}`,
                    'POST',
                  );
                  setJob(res.job);
                })
              }
            >
              取消任务
            </button>
          )}
        </div>
      )}
      {notice && !error && !isRunning && (
        <div className="dx-banner progress">
          <span>{notice}</span>
          <button className="dx-ghost" onClick={() => setNotice('')}>✕</button>
        </div>
      )}

      {/* TAB: INTERACTIVE HTML / PNG / MD */}
      {v && tab === 'HTML' && (
        <div className="dx-report-wrap" style={{ padding: 8 }}>
          <iframe title="电脑交互报告" sandbox="allow-scripts" srcDoc={html(v)} />
        </div>
      )}
      {v && tab === 'PNG' && (
        <div className="dx-report-wrap">
          <img
            className="dx-poster"
            alt="手机诊断长图"
            src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(poster(v))}
          />
        </div>
      )}
      {v && tab === 'MD' && (
        <div className="dx-report-wrap">
          <pre className="dx-md">{v.log}</pre>
        </div>
      )}

      {/* TAB: DUAL-PANE REVIEW WORKBENCH */}
      {v && stats && tab === '核对' && (
        <div
          ref={workbenchRef}
          className="dx-workbench"
          style={{ '--dx-split': `${splitPct}%` } as React.CSSProperties}
        >
          {/* LEFT PANE: FIXED ORIGINAL DOCUMENT VIEWER */}
          <div className="dx-pane-left">
            <div className="dx-viewer-toolbar">
              <div className="dx-row" style={{ gap: 4 }}>
                <button disabled={pageIdx <= 0} onClick={() => setPageIdx((i) => Math.max(0, i - 1))}>◀</button>
                <select value={pageIdx} onChange={(e) => setPageIdx(+e.target.value)} style={{ maxWidth: 160 }}>
                  {d.pages.map((p, i) => (
                    <option key={`${p.hash}-${i}`} value={i}>
                      {i + 1}/{d.pages.length} · {p.role} · {p.name}
                    </option>
                  ))}
                </select>
                <button
                  disabled={pageIdx >= d.pages.length - 1}
                  onClick={() => setPageIdx((i) => Math.min(d.pages.length - 1, i + 1))}
                >
                  ▶
                </button>
                <button
                  title="快速跳到试卷首张"
                  onClick={() => {
                    const idx = d.pages.findIndex((p) => /试卷|卷/.test(p.role) || /试卷/.test(p.name));
                    if (idx >= 0) setPageIdx(idx);
                  }}
                >
                  试卷
                </button>
                <button
                  title="快速跳到答题卡首张"
                  onClick={() => {
                    const idx = d.pages.findIndex((p) => /卡|作答/.test(p.role) || /卡/.test(p.name));
                    if (idx >= 0) setPageIdx(idx);
                  }}
                >
                  答题卡
                </button>
              </div>

              <div className="dx-row" style={{ gap: 4 }}>
                <button
                  aria-pressed={dualPageMode}
                  disabled={d.pages.length < 2}
                  title="宽屏并排对照试卷题干与答题卡"
                  onClick={() => setDualPageMode((m) => !m)}
                >
                  双页对照
                </button>
                <button onClick={() => setZoom((z) => Math.max(50, z - 20))}>－</button>
                <button onClick={() => setZoom(100)}>{zoom}%</button>
                <button onClick={() => setZoom((z) => Math.min(260, z + 20))}>＋</button>
                {mine && currentPage && (
                  <button
                    disabled={!editable}
                    title="顺时针旋转当前页 90°"
                    onClick={() => void handleRotatePage(pageIdx)}
                  >
                    ↻
                  </button>
                )}
                {mine && currentPage && (
                  <button
                    disabled={!editable}
                    title="仅重识别当前这 1 页（发送 1 张图片）"
                    onClick={() => {
                      if (!confirm(`确定仅重新识别「第 ${pageIdx + 1} 页 · ${currentPage.name}」吗？\n预计发送 1 张图片，其余页将复用缓存。`)) return;
                      void withBusy('重识别当前页', () =>
                        startBackgroundDiagnosis({ action: 'reextract', reextractHashes: [currentPage.hash] }),
                      );
                    }}
                  >
                    重识别本页
                  </button>
                )}
              </div>
            </div>

            {/* Interactive Zoom & Pan Canvas Stage */}
            <div className="dx-canvas-stage">
              <ZoomCanvas
                src={pageImageSrc(currentPage)}
                alt={currentPage?.name || '原图'}
                label={currentPage ? `第 ${pageIdx + 1} 页 · ${currentPage.role}` : undefined}
                zoom={zoom}
                onZoomChange={setZoom}
              />
              {dualPageMode && secondaryPage && (
                <ZoomCanvas
                  src={pageImageSrc(secondaryPage)}
                  alt={secondaryPage.name}
                  label={`对照 · 第 ${d.pages.indexOf(secondaryPage) + 1} 页 · ${secondaryPage.role}`}
                  zoom={zoom}
                  onZoomChange={setZoom}
                />
              )}
            </div>

            {/* Bottom Compact Thumbnail Filmstrip */}
            <div className="dx-filmstrip">
              {d.pages.map((p, idx) => {
                const isActive = idx === pageIdx;
                const isLinked = activeLinkedPages.has(idx + 1);
                return (
                  <button
                    key={`${p.hash}-${idx}`}
                    className={`dx-film-item ${isActive ? 'active' : ''} ${isLinked ? 'linked' : ''}`}
                    onClick={() => setPageIdx(idx)}
                    title={`第 ${idx + 1} 页 · ${p.name}（${p.role}）`}
                  >
                    <img src={pageImageSrc(p)} alt={`第 ${idx + 1} 页`} />
                    <span>
                      P{idx + 1} {p.role === '答题卡' ? '卡' : p.role === '试卷' ? '卷' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* DRAGGABLE SPLIT DIVIDER */}
          <div
            className={`dx-divider ${draggingSplit ? 'active' : ''}`}
            onMouseDown={() => setDraggingSplit(true)}
            title="左右拖动调整原图与核对面板比例"
          />

          {/* RIGHT PANE: LAYERED REVIEW PANEL + STICKY BOTTOM BAR */}
          <div className="dx-pane-right">
            {/* Compact Reconciliation Header */}
            <div className="dx-summary-bar">
              <div className="dx-summary-top">
                <div className="dx-row">
                  <span className="dx-score-pill">{stats.score}</span>
                  <span className="dx-badge info">得分率 {stats.rate}</span>
                  <span className="dx-badge">覆盖率 {stats.coverage}</span>
                  {stats.diff ? (
                    <span className="dx-badge warn">
                      卷首 {v.a.reported} vs 逐题 {stats.sum}（差 {Math.abs(stats.diff)} 分）
                    </span>
                  ) : null}
                </div>
                <div className="dx-row">
                  {mine && stats.diff ? (
                    <>
                      <button
                        disabled={!editable}
                        onClick={() => {
                          setConfirmTotalDraft(v.a.reported);
                          setNotice(`已预选「确认卷首总分 ${v.a.reported} 分」，点击底部「重新智能分析」生效。`);
                        }}
                      >
                        确认卷首 {v.a.reported}
                      </button>
                      <button
                        disabled={!editable}
                        onClick={() => {
                          setConfirmTotalDraft(stats.sum);
                          setNotice(`已预选「以逐题合计 ${stats.sum} 分为准」，点击底部「重新智能分析」生效。`);
                        }}
                      >
                        以逐题 {stats.sum} 为准
                      </button>
                    </>
                  ) : null}
                  {(stats.warnings.length > 0 || (v.a.zoneSummaries?.length ?? 0) > 0) && (
                    <button onClick={() => setShowAlerts((s) => !s)}>
                      {showAlerts ? '收起规则与告警' : `规则与告警 (${stats.warnings.length})`}
                    </button>
                  )}
                </div>
              </div>

              {/* Concentrated AI Subjective Prompt Banner (V0.7 Section 3) */}
              {(v.a.aiSubjectiveIds?.length ?? 0) > 0 && (
                <div className="dx-ai-tip">
                  <span>
                    第 {v.a.aiSubjectiveIds!.join('、')} 题无老师批改与标准答案，已先由 AI 自动评分。
                  </span>
                  <div className="dx-row">
                    <button onClick={() => setReviewFilter('ai')}>查看 AI 判卷题</button>
                    {mine && (
                      <button
                        onClick={() => {
                          setTeacherPrompt((t) =>
                            `${t ? t + '\n' : ''}关于第 ${v.a.aiSubjectiveIds!.join('、')} 题评分标准补充：`,
                          );
                          promptInputRef.current?.focus();
                        }}
                      >
                        补充标准跑第二版
                      </button>
                    )}
                  </div>
                </div>
              )}

              {showAlerts && (
                <div className="dx-collapsible-alerts">
                  {v.a.zoneSummaries?.map((z, i) => (
                    <div key={`z-${i}`}>• 分区规则：{z}</div>
                  ))}
                  {stats.warnings.map((w, i) => (
                    <div key={`w-${i}`}>⚠ {w}</div>
                  ))}
                </div>
              )}
            </div>

            {/* Filter Pills & Sequential Issue Stepper */}
            <div className="dx-filter-bar">
              <div className="dx-row" style={{ gap: 5 }}>
                <button aria-pressed={reviewFilter === 'issues'} onClick={() => setReviewFilter('issues')}>
                  全部异常 ({issueCount})
                </button>
                <button aria-pressed={reviewFilter === 'ai'} onClick={() => setReviewFilter('ai')}>
                  AI 判卷 ({aiCount})
                </button>
                <button aria-pressed={reviewFilter === 'loss'} onClick={() => setReviewFilter('loss')}>
                  失分题 ({lossCount})
                </button>
                <button aria-pressed={reviewFilter === 'all'} onClick={() => setReviewFilter('all')}>
                  全部 ({v.a.rows.length})
                </button>
              </div>
              <div className="dx-row" style={{ gap: 4 }}>
                <button disabled={!filteredRows.length} onClick={() => stepIssue(-1)}>‹ 上一题</button>
                <button disabled={!filteredRows.length} onClick={() => stepIssue(1)}>下一题 ›</button>
              </div>
            </div>

            {/* Independently Scrolling Question Review Cards */}
            <div className="dx-question-list">
              {!filteredRows.length ? (
                <div className="dx-empty-card">
                  当前筛选下无题目。可切换「全部」查看全部 {v.a.rows.length} 道题明细。
                </div>
              ) : (
                filteredRows.map((r) => {
                  const edit = pendingEdits[r.id];
                  const isActive = r.id === activeRowId;
                  const hasIssue = Boolean(r.issue?.trim()) || r.score === null;
                  const cardIdText = cardNumber(r.card);

                  return (
                    <div
                      key={r.id}
                      className={`dx-qcard ${isActive ? 'active' : ''} ${edit ? 'edited' : hasIssue ? 'has-issue' : ''}`}
                      onClick={() => jumpToRow(r)}
                    >
                      <div className="dx-qcard-head">
                        <div className="dx-row">
                          <strong>第 {r.id} 题</strong>
                          {cardIdText && cardIdText !== r.id && <span className="dx-badge">卡号 {cardIdText}</span>}
                          <span className="dx-badge">{r.topic || '待归类'}</span>
                          <span className={`dx-badge ${r.source.includes('AI') ? 'ai' : hasIssue ? 'warn' : 'ok'}`}>
                            {r.score ?? '待核对'} / {r.max ?? '—'} · {r.source || '未定来源'}
                          </span>
                          {edit && <span className="dx-badge ok">待提交修订</span>}
                        </div>
                        <div className="dx-row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
                          {(r.examPages?.length ? r.examPages : r.pages.slice(0, 1)).map((pNo) => (
                            <button
                              key={`e-${pNo}`}
                              onClick={() => {
                                setActiveRowId(r.id);
                                setPageIdx(Math.max(0, pNo - 1));
                              }}
                            >
                              看P{pNo}
                            </button>
                          ))}
                          {r.cardPages?.map((pNo) => (
                            <button
                              key={`c-${pNo}`}
                              onClick={() => {
                                setActiveRowId(r.id);
                                setPageIdx(Math.max(0, pNo - 1));
                              }}
                            >
                              看卡P{pNo}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="dx-qcard-meta">
                        <div><b>学生作答：</b>{r.answer || '未识别'}</div>
                        <div><b>卷面标记：</b>{visibleMark(r.mark) || '未见标记'}</div>
                        <div><b>答案/要点：</b>{r.key || '—'}</div>
                        <div><b>判分依据：</b>{r.why || '—'}</div>
                      </div>

                      {r.issue && <div className="dx-qcard-issue">⚠ {r.issue}</div>}

                      {/* In-place Structured Quick-Edit Bar (Owner only) */}
                      {mine && (
                        <div onClick={(e) => e.stopPropagation()}>
                          <div className="dx-inline-edit">
                            <input
                              type="number"
                              min={0}
                              max={r.max ?? undefined}
                              step="0.5"
                              disabled={!editable}
                              placeholder={`实得/${r.max ?? '?'}`}
                              value={edit?.score !== undefined ? (edit.score ?? '') : (r.score ?? '')}
                              onChange={(e) => {
                                const val = e.target.value === '' ? null : Number(e.target.value);
                                updateInlineEdit(r, { score: val });
                              }}
                            />
                            <input
                              disabled={!editable}
                              placeholder="修正学生作答"
                              value={edit?.answer !== undefined ? edit.answer : r.answer}
                              onChange={(e) => updateInlineEdit(r, { answer: e.target.value })}
                            />
                            <input
                              disabled={!editable}
                              placeholder="原判/扣分说明（选填）"
                              value={edit?.note ?? ''}
                              onChange={(e) => updateInlineEdit(r, { note: e.target.value })}
                            />
                          </div>
                          <div className="dx-inline-actions">
                            <div className="dx-row">
                              <button
                                disabled={!editable}
                                aria-pressed={Boolean(edit?.confirmOk)}
                                onClick={() =>
                                  updateInlineEdit(r, {
                                    confirmOk: !edit?.confirmOk,
                                    ...(edit?.score === undefined && r.score !== null ? { score: r.score } : {}),
                                  })
                                }
                              >
                                {edit?.confirmOk ? '✓ 已标记确认无误' : '✓ 确认无误'}
                              </button>
                              <button
                                disabled={!editable}
                                onClick={() => {
                                  setTeacherPrompt((t) => `${t ? t + '\n' : ''}第 ${r.id} 题：`);
                                  promptInputRef.current?.focus();
                                }}
                              >
                                引用到补充说明
                              </button>
                            </div>
                            {edit && (
                              <button
                                className="dx-ghost"
                                onClick={() =>
                                  setPendingEdits((prev) => {
                                    const copy = { ...prev };
                                    delete copy[r.id];
                                    return copy;
                                  })
                                }
                              >
                                撤销本题修改
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Sticky Bottom Action Bar (Always reachable without scrolling!) */}
            {mine && (
              <div className="dx-sticky-footer">
                <textarea
                  ref={promptInputRef}
                  disabled={!editable}
                  value={teacherPrompt}
                  onChange={(e) => setTeacherPrompt(e.target.value)}
                  placeholder="多题自然语言补充说明（可与上方就地修改同时提交，零重传原图）。例如：第 12 题(2)写的是 x=3，给 2 分；选择题旁 -6 是整组扣分。"
                />
                <div className="dx-row" style={{ justifyContent: 'space-between' }}>
                  <div className="dx-row">
                    {pendingCount > 0 && <span className="dx-badge ok">已就地修改 {pendingCount} 项</span>}
                    {confirmTotalDraft !== null && (
                      <span className="dx-badge info">总分确认：{confirmTotalDraft} 分</span>
                    )}
                    {(pendingCount > 0 || teacherPrompt.trim()) && (
                      <button
                        className="dx-ghost"
                        disabled={!editable}
                        onClick={() => {
                          setPendingEdits({});
                          setConfirmTotalDraft(null);
                          setTeacherPrompt('');
                        }}
                      >
                        清空待提交改动
                      </button>
                    )}
                  </div>
                  <button
                    className="dx-primary"
                    disabled={!editable}
                    onClick={() =>
                      void withBusy('提交纯文本重新分析', () =>
                        startBackgroundDiagnosis({ action: 'reanalyze' }),
                      )
                    }
                  >
                    重新智能分析（零重传图）
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MATERIALS & SETTINGS DRAWER (Collapsed by default in Workbench state) */}
      {settingsDrawer && mine && (
        <div className="dx-drawer-mask" onClick={() => setSettingsDrawer(false)}>
          <div className="dx-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="dx-topbar">
              <h3 style={{ margin: 0 }}>材料管理与分析设置</h3>
              <button onClick={() => setSettingsDrawer(false)}>关闭 ✕</button>
            </div>
            <div className="dx-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {renderMetadataForm(true)}
              {renderMaterialsEditor(true)}
            </div>
          </div>
        </div>
      )}

      {shareOpen && (
        <ResourceShareDialog
          open
          onClose={() => setShareOpen(false)}
          resourceId={rec.id}
          resourceTitle={d.title}
          resourceType="diagnosis"
          resourceMeta={{ subjectId: d.subjectId }}
        />
      )}
    </div>
  );
}
