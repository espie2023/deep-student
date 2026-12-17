import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Buildings,
  ChalkboardTeacher,
  ClockCounterClockwise,
  Folder,
  Rows,
  User,
  UsersThree,
} from '@phosphor-icons/react';
import { SidebarFrameIcon, SidebarFrameWithLeftRailIcon } from '@/app/shell/DesktopShellIcons';
import { DsButton } from '@/components/ui/DsButton';
import {
  WorkbenchSidebarSurface,
  WorkbenchSidebarRow,
  WorkbenchSidebarRowLabel,
} from '@/features/workbench/components/sidebar';
import { WorkbenchSidebarLayout } from '@/features/workbench/apps/system/SystemWindowShared';
import { classifyWbSysWidth, type WbSysSizeClass } from '@/features/workbench/apps/system/useWbSysSize';
import '@/features/workbench/apps/content/ResourceAppWorkspace.css';
import {
  teachingApi,
  type DiagnosisWorkspaceDirectoryPayload,
  type QbankFolderItem,
  type ShareableResourceType,
} from '@/features/workspace-teaching/api';
import { ResourceShareDialog } from '@/features/workspace-teaching/ResourceShareDialog';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import {
  cardNumber,
  visibleMark,
  guides,
  markdown,
  needsTeacherReview,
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
import {
  DiagnosisLibraryMainView,
  type DiagnosisListItem,
  type DiagnosisNavFilter,
} from './DiagnosisLibraryMainView';
import './diagnosis.css';

type RecordData = { id: string; revision: number; mine: boolean; body: Draft };
type ShareDialogTarget = {
  resourceType: ShareableResourceType;
  resourceId: string;
  resourceTitle: string;
  resourceMeta?: Record<string, unknown>;
};

type ReviewFilter = 'issues' | 'ai' | 'loss' | 'all';

const ENDPOINT = '/api/teaching/diagnoses';
const SIDEBAR_PREF_KEY = 'wb.resourceWorkspace.diagnosis.sidebar';
const SIDEBAR_AUTO_COLLAPSE_WIDTH = 1100;
const TEMPLATES = ['失分分析与提分方案'] as const;
const DEFAULT_TEMPLATE = TEMPLATES[0];
const ROLES = ['自动识别', '试卷', '答题卡', '作答卷', '答案与批改', '混合页'] as const;
const SOFT_PAGE_LIMIT = 20;
const HARD_PAGE_LIMIT = 30;

function readSidebarPreference(): 'open' | 'collapsed' | null {
  try {
    const v = window.localStorage.getItem(SIDEBAR_PREF_KEY);
    return v === 'open' || v === 'collapsed' ? v : null;
  } catch {
    return null;
  }
}

function writeSidebarPreference(v: 'open' | 'collapsed'): void {
  try {
    window.localStorage.setItem(SIDEBAR_PREF_KEY, v);
  } catch {
    // Ignore storage unavailability
  }
}

function preferredReportTab(body: Draft): 'HTML' | 'PNG' | 'MD' {
  return body.html ? 'HTML' : body.png ? 'PNG' : 'MD';
}

function pickInitialReviewFocus(a: Version['a']): { filter: ReviewFilter; rowId: string } {
  const firstIssue = a.rows.find((r) => Boolean(r.issue?.trim()) || r.score === null);
  if (firstIssue) return { filter: 'issues', rowId: firstIssue.id };
  const firstAi = a.rows.find((r) => Boolean(r.aiGraded) || r.source.includes('AI'));
  if (firstAi) return { filter: 'ai', rowId: firstAi.id };
  return { filter: 'all', rowId: a.rows[0]?.id ?? '' };
}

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
      template: DEFAULT_TEMPLATE,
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
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const [rec, setRec] = useState<RecordData | null>(null);
  const [ownItems, setOwnItems] = useState<DiagnosisListItem[]>([]);
  const [sharedItems, setSharedItems] = useState<DiagnosisListItem[]>([]);
  const [workspaceDir, setWorkspaceDir] = useState<DiagnosisWorkspaceDirectoryPayload | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(null);
  const [subjects, setSubjects] = useState<{ name: string; id: string }[]>([]);

  // Aligned 6-category navigation + folder state (matching 题库 ResourceAppWorkspace)
  const [navFilter, setNavFilter] = useState<DiagnosisNavFilter>('all');
  const [activePersonalFolderId, setActivePersonalFolderId] = useState<string | null>(null);
  const [activePublicFolderId, setActivePublicFolderId] = useState<string | null>(null);
  const [activeSharedFolderId, setActiveSharedFolderId] = useState<string | null>(null);
  const [createTargetFolderId, setCreateTargetFolderId] = useState<string | null>(null);

  // Collapsible sidebar & responsive width class (kept available when opening a diagnosis!)
  const shellRef = useRef<HTMLDivElement>(null);
  const [shellWidth, setShellWidth] = useState(1200);
  const [sizeClass, setSizeClass] = useState<WbSysSizeClass>('wide');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readSidebarPreference() === 'collapsed');
  const [drawerOpen, setDrawerOpen] = useState(false);

  // List filters
  const [query, setQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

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

  useEffect(() => {
    const el = shellRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = (w: number) => {
      if (w <= 0) return;
      setShellWidth(w);
      setSizeClass(classifyWbSysWidth(w));
    };
    update(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      update(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const canSeeTeacherShares = useMemo(() => {
    const scopes = new Set(principal?.scopes ?? []);
    return (
      scopes.has('qbank:item:read:shared') ||
      scopes.has('resource:share:teacher') ||
      scopes.has('resource:share:manage:all')
    );
  }, [principal?.scopes]);

  const canShareItems = useMemo(() => {
    const scopes = new Set(principal?.scopes ?? []);
    return (
      scopes.has('resource:share:class') ||
      scopes.has('resource:share:subject_grade') ||
      scopes.has('resource:share:school') ||
      scopes.has('resource:share:teacher') ||
      scopes.has('qbank:item:share:class') ||
      scopes.has('qbank:item:share:subject_grade') ||
      scopes.has('qbank:item:share:school') ||
      scopes.has('qbank:item:share:teacher')
    );
  }, [principal?.scopes]);

  const refreshList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const [mineList, sharedList, dir] = await Promise.all([
        apiJson<DiagnosisListItem[]>(''),
        apiJson<DiagnosisListItem[]>('?shared=1').catch(() => [] as DiagnosisListItem[]),
        teachingApi.getDiagnosisWorkspaceDirectory().catch(() => null),
      ]);
      setOwnItems(mineList);
      setSharedItems(sharedList);
      if (dir) setWorkspaceDir(dir);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setListError(msg);
      setError(msg);
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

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
    let inFlight = false;
    const recordId = rec.id;
    const timer = setInterval(async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const res = await apiJson<{ job: BackgroundJobState | null }>(`/job?id=${encodeURIComponent(recordId)}`);
        if (cancelled) return;
        const latest = res.job;
        if (latest && !latest.running) {
          clearInterval(timer);
          if (latest.stage === 'done') {
            // Fetch fresh record BEFORE flipping job.running=false so effect cleanup never cancels refresh!
            const fresh = await apiJson<RecordData>(`?id=${encodeURIComponent(recordId)}`);
            if (cancelled) return;
            setRec(fresh);
            setJob(latest);
            setVersionIdx(-1);
            setPendingEdits({});
            setTeacherPrompt('');
            setConfirmTotalDraft(null);
            void refreshList();
            const latestV = fresh.body.history.at(-1);
            const stillNeedsReview = latestV ? needsTeacherReview(latestV.a) : false;
            const focus = latestV
              ? pickInitialReviewFocus(latestV.a)
              : { filter: 'all' as ReviewFilter, rowId: '' };
            setReviewFilter(focus.filter);
            setActiveRowId(focus.rowId);
            if (latestV && !stillNeedsReview) {
              setTab(preferredReportTab(fresh.body));
              setNotice('分析已完成且无待核对异常，已自动打开学情报告。');
            } else {
              setTab('核对');
              setNotice('后台分析已完成，已刷新最新核对结果；确认后可点击「下一步」查看报告。');
            }
          } else {
            setJob(latest);
            if (latest.stage === 'error' && latest.error) {
              setError(latest.error);
            }
          }
        } else {
          setJob(latest);
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        inFlight = false;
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
    setShareTarget(null);
    if (next && shellWidth < SIDEBAR_AUTO_COLLAPSE_WIDTH && readSidebarPreference() !== 'open') {
      setSidebarCollapsed(true);
    }
    const latestV = next?.body.history.at(-1);
    if (latestV && next) {
      const isCompleted = next.body.status === '已完成' || !needsTeacherReview(latestV.a);
      const focus = pickInitialReviewFocus(latestV.a);
      setTab(isCompleted ? preferredReportTab(next.body) : '核对');
      setReviewFilter(focus.filter);
      setActiveRowId(focus.rowId);
    } else {
      setTab('核对');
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
    const wasNewRecord = !rec.id;
    const saveRes = await apiJson<{ id: string; revision: number; pages: PageRef[] }>(
      rec.id ? `?id=${encodeURIComponent(rec.id)}&revision=${rec.revision}` : '',
      'POST',
      { ...merged, pages: metaPages, status: merged.status || '已保存材料' },
    );
    if (wasNewRecord && createTargetFolderId) {
      await teachingApi
        .moveDiagnosisToFolder({ diagnosisId: saveRes.id, folderId: createTargetFolderId })
        .catch(() => {});
      setCreateTargetFolderId(null);
    }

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
      template: DEFAULT_TEMPLATE,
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

  /** Regenerate report locally with updated metadata/template/output flags (ZERO LLM calls). */
  async function handleRegenerateReport() {
    if (!rec?.id || !d || !d.history.length) return;
    const student = d.student.trim();
    const grade = d.grade.trim();
    const exam = d.exam.trim();
    const target = d.target.trim();
    const template = d.template || DEFAULT_TEMPLATE;
    if (!student || !exam) {
      throw Error('请填写学生姓名/代号与考试名称后再重新生成报告');
    }
    const nextTitle = `${student} · ${grade}${d.subject} ｜ ${exam}`;
    const targetIdx = versionIdx === -1 ? d.history.length - 1 : Math.max(0, Math.min(d.history.length - 1, versionIdx));
    const currentVer = d.history[targetIdx]!;
    const updatedVer: Version = {
      ...currentVer,
      title: nextTitle,
      target,
      template,
      png: d.png,
      html: d.html,
    };
    updatedVer.log = markdown(
      {
        ...d,
        student,
        grade,
        exam,
        target,
        template,
        title: nextTitle,
        history: d.history.slice(0, targetIdx),
      },
      updatedVer,
    );
    const nextHistory = d.history.map((item, i) => (i === targetIdx ? updatedVer : item));
    const saved = await persistDraftAndPages({
      student,
      grade,
      exam,
      target,
      template,
      png: d.png,
      html: d.html,
      history: nextHistory,
    });
    setSettingsDrawer(false);
    if (tab === '核对') {
      setTab(saved.body.html ? 'HTML' : saved.body.png ? 'PNG' : 'MD');
    }
    setNotice('已按最新设置重新生成报告（未调用模型）。');
  }

  async function handleNextStep() {
    if (!rec || !d) return;
    setTab(preferredReportTab(d));
    if (rec.mine && d.status !== '已完成') {
      try {
        await persistDraftAndPages({ status: '已完成' });
        void refreshList();
      } catch {
        // Best-effort status update; already switched to report tab
      }
    }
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

  // Derived workspace directory data for sidebar & library view (aligned 1:1 with 题库)
  const personalFolders = workspaceDir?.personalFolders ?? [];
  const publicSchoolFolders = workspaceDir?.publicSchoolFolders ?? [];
  const publicSubjectFolders = workspaceDir?.publicSubjectFolders ?? [];
  const itemFolderMap = workspaceDir?.itemFolderMap ?? {};
  const ownerNamesByDiagnosisId = workspaceDir?.ownerNamesByDiagnosisId ?? {};
  const myShares = workspaceDir?.myShares ?? [];
  const receivedDiagnosisShares = workspaceDir?.receivedDiagnosisShares ?? [];
  const receivedFolderShares = workspaceDir?.receivedFolderShares ?? [];
  const canManagePublicFolders = workspaceDir?.canManagePublicFolders ?? false;

  const sharedItemsById = useMemo(
    () => new Map(sharedItems.map((it) => [it.id, it])),
    [sharedItems],
  );

  const personalFolderItemCounts = useMemo(() => {
    const folderById = new Map(personalFolders.map((f) => [f.id, f]));
    const counts = new Map<string, number>();
    for (const item of ownItems) {
      let cursor = itemFolderMap[item.id] ?? null;
      const visited = new Set<string>();
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        counts.set(cursor, (counts.get(cursor) ?? 0) + 1);
        cursor = folderById.get(cursor)?.parentId ?? null;
      }
    }
    return counts;
  }, [ownItems, personalFolders, itemFolderMap]);

  const classShareCount = useMemo(
    () =>
      receivedDiagnosisShares.filter((s) => s.category === 'class').length +
      receivedFolderShares.filter((s) => s.category === 'class').length,
    [receivedDiagnosisShares, receivedFolderShares],
  );
  const schoolShareCount = useMemo(
    () =>
      receivedDiagnosisShares.filter((s) => s.category === 'school').length +
      receivedFolderShares.filter((s) => s.category === 'school').length,
    [receivedDiagnosisShares, receivedFolderShares],
  );
  const teacherShareCount = useMemo(
    () =>
      receivedDiagnosisShares.filter((s) => s.category === 'teacher').length +
      receivedFolderShares.filter((s) => s.category === 'teacher').length,
    [receivedDiagnosisShares, receivedFolderShares],
  );
  const allNavCount =
    ownItems.length + classShareCount + schoolShareCount + (canSeeTeacherShares ? teacherShareCount : 0);
  const recentItemsCount = Math.min(ownItems.length, 20);

  const toggleSidebar = () => {
    if (sizeClass === 'compact') {
      setDrawerOpen((o) => !o);
    } else {
      setSidebarCollapsed((prev) => {
        const next = !prev;
        writeSidebarPreference(next ? 'collapsed' : 'open');
        return next;
      });
    }
  };

  const sidebarToggleButton = (
    <DsButton
      variant="ghost"
      size="icon"
      iconOnly
      className="h-7 w-7 shrink-0"
      onClick={toggleSidebar}
      title={sidebarCollapsed || (sizeClass === 'compact' && !drawerOpen) ? '展开左侧导航' : '收起左侧导航'}
      aria-label={sidebarCollapsed || (sizeClass === 'compact' && !drawerOpen) ? '展开左侧导航' : '收起左侧导航'}
    >
      {sidebarCollapsed || (sizeClass === 'compact' && !drawerOpen) ? (
        <SidebarFrameIcon className="h-4 w-4" />
      ) : (
        <SidebarFrameWithLeftRailIcon className="h-4 w-4" />
      )}
    </DsButton>
  );

  const selectNavFilter = (next: DiagnosisNavFilter) => {
    setNavFilter(next);
    setActivePersonalFolderId(null);
    setActivePublicFolderId(null);
    setActiveSharedFolderId(null);
    if (rec) openRecord(null);
  };

  const renderSidebarFolderTree = (
    folders: QbankFolderItem[],
    activeId: string | null,
    onPick: (folderId: string) => void,
    countsMap?: Map<string, number>,
  ) => {
    if (folders.length === 0) return null;
    const byParent = new Map<string | null, QbankFolderItem[]>();
    for (const f of folders) {
      const list = byParent.get(f.parentId) ?? [];
      list.push(f);
      byParent.set(f.parentId, list);
    }
    const rows: React.ReactNode[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const f of byParent.get(parentId) ?? []) {
        const cnt = countsMap ? (countsMap.get(f.id) ?? 0) : undefined;
        rows.push(
          <div key={f.id} style={{ paddingLeft: `${14 + depth * 12}px` }}>
            <WorkbenchSidebarRow
              isActive={!rec && activeId === f.id}
              onClick={() => onPick(f.id)}
              leftSlot={<Folder size={13} weight="duotone" />}
              rightSlot={
                cnt !== undefined ? <small className="font-mono tabular-nums">{cnt}</small> : undefined
              }
            >
              <WorkbenchSidebarRowLabel>{f.name}</WorkbenchSidebarRowLabel>
            </WorkbenchSidebarRow>
          </div>,
        );
        if (depth < 4) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  };

  const sidebarNode = (
    <WorkbenchSidebarSurface ariaLabel="学情诊断导航" className="wb-resource-workspace-sidebar">
      <nav
        className="wb-resource-workspace-nav min-h-0 flex-1 overflow-y-auto border-b-0 pt-2 content-start"
        aria-label="学情诊断导航"
        data-wb-drawer-stay
      >
        <WorkbenchSidebarRow
          isActive={!rec && navFilter === 'all' && !activePersonalFolderId && !activePublicFolderId}
          onClick={() => selectNavFilter('all')}
          leftSlot={<Rows size={14} />}
          rightSlot={<small className="font-mono tabular-nums">{allNavCount}</small>}
        >
          <WorkbenchSidebarRowLabel>全部</WorkbenchSidebarRowLabel>
        </WorkbenchSidebarRow>
        <WorkbenchSidebarRow
          isActive={!rec && navFilter === 'recent'}
          onClick={() => selectNavFilter('recent')}
          leftSlot={<ClockCounterClockwise size={14} />}
          rightSlot={<small className="font-mono tabular-nums">{recentItemsCount}</small>}
        >
          <WorkbenchSidebarRowLabel>最近使用</WorkbenchSidebarRowLabel>
        </WorkbenchSidebarRow>
        <WorkbenchSidebarRow
          isActive={!rec && navFilter === 'mine' && !activePersonalFolderId}
          onClick={() => selectNavFilter('mine')}
          leftSlot={<User size={14} />}
          rightSlot={<small className="font-mono tabular-nums">{ownItems.length}</small>}
        >
          <WorkbenchSidebarRowLabel>我的</WorkbenchSidebarRowLabel>
        </WorkbenchSidebarRow>
        {renderSidebarFolderTree(
          personalFolders,
          navFilter === 'mine' ? activePersonalFolderId : null,
          (folderId) => {
            setNavFilter('mine');
            setActivePersonalFolderId(folderId);
            setActivePublicFolderId(null);
            setActiveSharedFolderId(null);
            if (rec) openRecord(null);
          },
          personalFolderItemCounts,
        )}
        <WorkbenchSidebarRow
          isActive={!rec && navFilter === 'class'}
          onClick={() => selectNavFilter('class')}
          title="含班级与同科按年级"
          leftSlot={<UsersThree size={14} />}
          rightSlot={<small className="font-mono tabular-nums">{classShareCount}</small>}
        >
          <WorkbenchSidebarRowLabel>班级共享</WorkbenchSidebarRowLabel>
        </WorkbenchSidebarRow>
        <WorkbenchSidebarRow
          isActive={!rec && navFilter === 'school' && !activePublicFolderId}
          onClick={() => selectNavFilter('school')}
          leftSlot={<Buildings size={14} />}
          rightSlot={<small className="font-mono tabular-nums">{schoolShareCount}</small>}
        >
          <WorkbenchSidebarRowLabel>学校共享</WorkbenchSidebarRowLabel>
        </WorkbenchSidebarRow>
        {renderSidebarFolderTree(
          publicSchoolFolders,
          navFilter === 'school' ? activePublicFolderId : null,
          (folderId) => {
            setNavFilter('school');
            setActivePublicFolderId(folderId);
            setActivePersonalFolderId(null);
            setActiveSharedFolderId(null);
            if (rec) openRecord(null);
          },
        )}
        {canSeeTeacherShares && (
          <>
            <WorkbenchSidebarRow
              isActive={!rec && navFilter === 'teacher' && !activePublicFolderId}
              onClick={() => selectNavFilter('teacher')}
              leftSlot={<ChalkboardTeacher size={14} />}
              rightSlot={<small className="font-mono tabular-nums">{teacherShareCount}</small>}
            >
              <WorkbenchSidebarRowLabel>同科教师共享</WorkbenchSidebarRowLabel>
            </WorkbenchSidebarRow>
            {renderSidebarFolderTree(
              publicSubjectFolders,
              navFilter === 'teacher' ? activePublicFolderId : null,
              (folderId) => {
                setNavFilter('teacher');
                setActivePublicFolderId(folderId);
                setActivePersonalFolderId(null);
                setActiveSharedFolderId(null);
                if (rec) openRecord(null);
              },
            )}
          </>
        )}
      </nav>
      <footer className="wb-resource-workspace-sidebar-footer" data-wb-drawer-stay>
        <span className="font-mono tabular-nums">{ownItems.length} 份我的诊断</span>
      </footer>
    </WorkbenchSidebarSurface>
  );

  const wrapWorkspace = (content: React.ReactNode) => (
    <div ref={shellRef} className="h-full w-full min-h-0 min-w-0 overflow-hidden">
      <WorkbenchSidebarLayout
        sidebar={sidebarNode}
        sizeClass={sizeClass}
        navLabel="学情诊断导航"
        sidebarCollapsed={sidebarCollapsed}
        drawerOpen={drawerOpen}
        onDrawerOpenChange={setDrawerOpen}
        hideDrawerHandle
      >
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{content}</div>
      </WorkbenchSidebarLayout>
      {shareTarget && (
        <ResourceShareDialog
          open
          onClose={() => setShareTarget(null)}
          resourceId={shareTarget.resourceId}
          resourceTitle={shareTarget.resourceTitle}
          resourceType={shareTarget.resourceType}
          resourceMeta={shareTarget.resourceMeta}
          onChanged={() => void refreshList()}
        />
      )}
    </div>
  );

  // ==================================================================
  // STATE 1: LIST VIEW (Aligned 1:1 with 题库 ExamLibraryMainView)
  // ==================================================================
  if (!rec || !d) {
    return wrapWorkspace(
      <DiagnosisLibraryMainView
        navFilter={navFilter}
        activePersonalFolderId={activePersonalFolderId}
        activePublicFolderId={activePublicFolderId}
        activeSharedFolderId={activeSharedFolderId}
        onSelectPersonalFolder={(fid) => {
          setActivePersonalFolderId(fid);
          setActiveSharedFolderId(null);
        }}
        onSelectPublicFolder={(fid) => {
          setActivePublicFolderId(fid);
          setActiveSharedFolderId(null);
        }}
        onSelectSharedFolder={(fid) => setActiveSharedFolderId(fid)}
        ownItems={ownItems}
        sharedItemsById={sharedItemsById}
        loading={listLoading}
        error={listError}
        query={query}
        onQueryChange={setQuery}
        subjectFilter={subjectFilter}
        onSubjectFilterChange={setSubjectFilter}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        personalFolders={personalFolders}
        publicSchoolFolders={publicSchoolFolders}
        publicSubjectFolders={publicSubjectFolders}
        itemFolderMap={itemFolderMap}
        ownerNamesByDiagnosisId={ownerNamesByDiagnosisId}
        defaultOwnerName={principal?.displayName || '我'}
        myShares={myShares}
        receivedDiagnosisShares={receivedDiagnosisShares}
        receivedFolderShares={receivedFolderShares}
        canSeeTeacherShares={canSeeTeacherShares}
        canShareItems={canShareItems}
        canManagePublicFolders={canManagePublicFolders}
        onRetry={() => void refreshList()}
        onCreateDiagnosis={() => {
          setCreateTargetFolderId(navFilter === 'mine' ? activePersonalFolderId : null);
          const fresh = blankRecord();
          fresh.body.subjectId = subjects.find((s) => s.name === '数学')?.id || '';
          openRecord(fresh);
        }}
        onOpenDiagnosis={(diagId) =>
          void withBusy('打开诊断记录', async () => {
            openRecord(await apiJson<RecordData>(`?id=${encodeURIComponent(diagId)}`));
          })
        }
        onRenameDiagnosis={async (item, nextTitle) => {
          await apiJson(`?id=${encodeURIComponent(item.id)}`, 'PATCH', { title: nextTitle });
          await refreshList();
        }}
        onDeleteDiagnosis={(item) => {
          if (!confirm(`确认删除「${item.title}」的原图缓存及全部版本，并撤销已有共享？`)) return;
          void withBusy('删除记录', async () => {
            await apiJson(`?id=${encodeURIComponent(item.id)}`, 'DELETE');
            await refreshList();
          });
        }}
        onShareDiagnosis={(item) =>
          setShareTarget({
            resourceType: 'diagnosis',
            resourceId: item.id,
            resourceTitle: item.title,
            resourceMeta: { subjectId: item.subjectId || '' },
          })
        }
        onShareFolder={(folder) =>
          setShareTarget({
            resourceType: 'diagnosis_folder',
            resourceId: folder.id,
            resourceTitle: folder.name,
            resourceMeta: folder.subjectId ? { subjectId: folder.subjectId } : {},
          })
        }
        onDirectoryChanged={() => void refreshList()}
        sidebarToggleSlot={sidebarToggleButton}
      />,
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
          <input disabled={!editable} value={d.student} onChange={(e) => patchDraft({ student: e.target.value })} placeholder="请输入学生姓名或代号" />
        </label>
        <label>
          年级
          <input disabled={!editable} value={d.grade} onChange={(e) => patchDraft({ grade: e.target.value })} placeholder="如：初三 / 高一" />
        </label>
        <label>
          考试名称 *
          <input disabled={!editable} value={d.exam} onChange={(e) => patchDraft({ exam: e.target.value })} placeholder="如：第一学期期中考试" />
        </label>
        <label>
          阶段目标（可选）
          <input disabled={!editable} value={d.target} onChange={(e) => patchDraft({ target: e.target.value })} placeholder="如：80-85分（留空则不显示）" />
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
            value={TEMPLATES.includes(d.template as (typeof TEMPLATES)[number]) ? d.template : DEFAULT_TEMPLATE}
            onChange={(e) => patchDraft({ template: e.target.value })}
          >
            {TEMPLATES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
      </div>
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
          {hasVersions ? '重新分析' : '开始诊断'}
        </button>
        {hasVersions && rec.id && (
          <button
            className="dx-primary"
            disabled={!editable}
            title="仅按当前考试与报告设置重新输出报告，不调用模型"
            onClick={() => void withBusy('重新生成报告', handleRegenerateReport)}
          >
            重新生成报告
          </button>
        )}
      </div>
    </div>
  );

  // ==================================================================
  // STATE 2: IMPORT & SETUP VIEW (no analysis versions yet)
  // ==================================================================
  if (!hasVersions) {
    return wrapWorkspace(
      <div className="dx">
        <div className="dx-topbar">
          <div className="dx-topbar-left">
            {sidebarToggleButton}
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
  return wrapWorkspace(
    <div className="dx">
      {/* Compact Sticky Top Bar */}
      <div className="dx-topbar">
        <div className="dx-topbar-left">
          {sidebarToggleButton}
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
            <button onClick={() => setSettingsDrawer(true)}>
              材料与设置 ({d.pages.length}页)
            </button>
          )}
          {mine && (
            <button
              onClick={() =>
                setShareTarget({
                  resourceType: 'diagnosis',
                  resourceId: rec.id,
                  resourceTitle: d.title,
                  resourceMeta: { subjectId: d.subjectId },
                })
              }
            >
              共享
            </button>
          )}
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
                      {{ MD: '分析日志(MD)', HTML: '交互报告(HTML)', PNG: '手机长图(PNG)' }[fmt]}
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
                  placeholder="多题自然语言补充说明。例如：第12题（2）写的是 x=3，给2分；选择题旁-6 是整组扣分。"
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
                  <div className="dx-row">
                    <button
                      className={
                        pendingCount === 0 && !teacherPrompt.trim() && confirmTotalDraft === null
                          ? 'dx-primary'
                          : undefined
                      }
                      disabled={isRunning}
                      title="完成核对并进入交互报告或手机长图"
                      onClick={() => void handleNextStep()}
                    >
                      下一步
                    </button>
                    <button
                      className={
                        pendingCount > 0 || Boolean(teacherPrompt.trim()) || confirmTotalDraft !== null
                          ? 'dx-primary'
                          : undefined
                      }
                      disabled={!editable}
                      onClick={() =>
                        void withBusy('提交纯文本重新分析', () =>
                          startBackgroundDiagnosis({ action: 'reanalyze' }),
                        )
                      }
                    >
                      重新智能分析
                    </button>
                  </div>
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
    </div>,
  );
}
