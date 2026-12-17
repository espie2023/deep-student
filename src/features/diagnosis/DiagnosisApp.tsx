import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { teachingApi } from '@/features/workspace-teaching/api';
import { ResourceShareDialog, SHARE_LEVEL_LABELS } from '@/features/workspace-teaching/ResourceShareDialog';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import { cardNumber, visibleMark, guides, markdown, totals, validate, type Draft, type Version } from './analysis';
import { html, poster, png } from './report';
import { importPages, transform } from './pages';
import './diagnosis.css';

type RecordData = { id: string; revision: number; mine: boolean; body: Draft };
type Item = { status?: string; id: string; title: string; date: string; levels: string[] };
const endpoint = '/api/teaching/diagnoses';
async function request(path = '', method = 'GET', body?: Draft) {
  const res = await fetch(endpoint + path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '请求失败');
  return data;
}
function blank(): RecordData {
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
const templates = ['失分分析与提分方案', '通用学情诊断'];
const formats = ['MD', 'HTML', 'PNG'];
async function ai(payload: unknown) {
  return JSON.parse(await invoke<string>('qbank_diagnosis', { content: JSON.stringify(payload) }));
}
const rendered = new WeakMap<Version, Map<string, Blob>>();
async function artifact(v: Version, format: string) {
  const files = rendered.get(v) ?? new Map<string, Blob>();
  rendered.set(v, files);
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
  const name = (v.title + '_' + v.date).replace(/[\\/:*?"<>|]/g, '_');
  let data: Blob;
  if (format === 'ZIP') {
    const { default: Zip } = await import('jszip');
    const zip = new Zip();
    for (const key of ['MD', ...(v.html ? ['HTML'] : []), ...(v.png ? ['PNG'] : [])]) {
      zip.file(name + '.' + key.toLowerCase(), await artifact(v, key));
    }
    data = await zip.generateAsync({ type: 'blob' });
  } else data = await artifact(v, format);
  const link = document.createElement('a');
  link.download = name + '.' + format.toLowerCase();
  link.href = URL.createObjectURL(data);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export default function DiagnosisApp() {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  if (!principal?.scopes.some((scope) => scope === 'qbank:item:manage:own' || scope === 'admin:org:manage'))
    return <div className="p-6">仅教师可使用学情诊断</div>;
  return <Workspace key={principal.userId} />;
}
function Workspace() {
  const [rec, setRec] = useState<RecordData | null>(null),
    [items, list] = useState<Item[]>([]),
    [shared, toggle] = useState(false),
    [share, setShare] = useState(false);
  const [subjects, setSubjects] = useState<{ name: string; id: string }[]>([]),
    [query, search] = useState(''),
    [level, scope] = useState('');
  const [error, fail] = useState(''),
    [busy, progress] = useState(''),
    [teacher, prompt] = useState(''),
    [page, select] = useState(0),
    [tab, view] = useState('核对'),
    [version, pick] = useState(-1);
  const user = useWorkspaceAuthStore((s) => s.principal?.userId);
  const stop = useRef(false),
    input = useRef<HTMLInputElement>(null);
  const refresh = () =>
    request(shared ? '?shared=1' : '')
      .then(list)
      .catch((e) => fail(String(e)));
  useEffect(() => {
    list([]);
    void refresh();
  }, [shared]);
  useEffect(() => {
    teachingApi
      .getContext()
      .then((c) => setSubjects(c.subjects))
      .catch((e) => fail(String(e)));
  }, []);
  function open(r: RecordData | null) {
    setRec(r);
    select(0);
    pick(-1);
    view('核对');
    prompt('');
    fail('');
    setShare(false);
  }
  async function run(msg: string, fn: () => Promise<void>) {
    if (busy) return;
    fail('');
    progress(msg);
    stop.current = false;
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));
    } finally {
      progress('');
    }
  }
  function check() {
    if (useWorkspaceAuthStore.getState().principal?.userId !== user) throw Error('登录账号已变更，停止处理');
    if (stop.current) throw Error('已停止，已识别的页面可继续使用');
  }
  const d = rec?.body,
    v = d?.history.at(version),
    p = d?.pages[page];
  function patch(changes: Partial<Draft>) {
    setRec((old) => old && { ...old, body: { ...old.body, ...changes } });
  }
  async function add(files: FileList) {
    if (!d || !files.length) return;
    const pages = [...d.pages, ...(await importPages(files))];
    if (pages.some((a, i) => pages.findIndex((b) => a.image === b.image) !== i))
      fail('检测到相同页面，请检查是否重复导入。');
    patch({ pages, exam: d.exam || files[0].name.replace(/\.[^.]+$/, '') });
    select(d.pages.length);
  }
  async function analyze(draftOnly = false) {
    if (!rec || !d) return;
    if (!d.student.trim() || !d.exam.trim() || !d.pages.length) throw Error('请填写学生、考试名称并导入材料');
    const data = {
      ...d,
      status: draftOnly ? '已保存材料' : '待继续',
      subjectId: d.subjectId || subjects.find((s) => s.name === d.subject)?.id || '',
      title: d.student + ' · ' + d.grade + d.subject + ' ｜ ' + d.exam,
      pages: d.pages.map((p) => ({ ...p })),
    };
    let id = rec.id,
      revision = rec.revision;
    async function save() {
      if (useWorkspaceAuthStore.getState().principal?.userId !== user)
        throw Error('登录账号已变更，停止保存');
      const next = await request(id ? '?id=' + id + '&revision=' + revision : '', 'POST', data);
      id = next.id;
      revision = next.revision;
      setRec({ id, revision, mine: true, body: { ...data, pages: [...data.pages] } });
    }
    await save();
    if (draftOnly) {
      await refresh();
      open(null);
      return;
    }
    try {
      for (const [i, item] of data.pages.entries()) {
        check();
        if (item.ocr) continue;
        progress('文档识别 ' + (i + 1) + ' / ' + data.pages.length + ' · ' + item.name);
        try {
          item.ocr = await ai({ image: item.image.split(',')[1] });
        } catch (e) {
          throw Error(item.name + ' 识别失败：' + (e instanceof Error ? e.message : JSON.stringify(e)));
        }
        if ((i + 1) % 3 === 0) await save();
      }
      check();
      progress('匹配试题、核对批注并生成学情分析…');
      const prior = d.history.at(-1)?.a;
      const requestData = {
        subject: d.subject,
        grade: d.grade,
        guide: guides[d.subject] || guides.自定义,
        exam: d.exam,
        target: d.target,
        teacher,
        prior,
        pages: data.pages.map(({ image, ...rest }, i) => ({ page: i + 1, ...rest })),
      };
      const photos = [];
      for (const item of data.pages) photos.push((await transform(item.image)).split(',')[1]);
      check();
      const result = await ai({ request: JSON.stringify(requestData), photos });
      check();
      const a = validate(result.analysis, data.pages.length, result.visual);
      if (!teacher.trim()) a.confirmed = prior?.confirmed ?? null;
      if (prior?.reported != null && a.reported !== prior.reported) {
        a.issues.push('卷首读数与上版不一致，保留首次读数，请核实。');
        a.reported = prior.reported;
      }
      if (prior && !teacher.trim()) {
        const previous = new Map(prior.rows.map((row) => [row.id, row]));
        for (const row of a.rows) {
          const old = previous.get(row.id);
          if (old?.source.includes('教师修订') && old.score !== row.score) {
            Object.assign(row, old);
            a.issues.push('已保留第 ' + row.id + ' 题的教师修订。');
          }
        }
      }
      if (!result.visual) a.issues.push('当前主模型仅处理 OCR 结果，手写批注、涂卡和作图请对照原图复核。');
      const next: Version = {
        a,
        title: data.title,
        template: d.template,
        teacher,
        png: d.png,
        html: d.html,
        date: new Date().toISOString(),
        target: d.target,
        model: result.model,
        visual: result.visual,
        log: '',
      };
      next.log = markdown(data, next);
      next.failed = [];
      for (const format of ['MD', ...(d.html ? ['HTML'] : []), ...(d.png ? ['PNG'] : [])]) {
        progress('正在生成 ' + format);
        try {
          await artifact(next, format);
        } catch (e) {
          next.failed.push(format);
          fail(format + ' 生成失败，可单独重试。' + String(e));
        }
      }
      data.status = next.failed.length ? '部分生成失败' : totals(a).warnings.length ? '待核对' : '已完成';
      data.history = [...d.history, next];
      await save();
      pick(-1);
      prompt('');
      view(totals(a).warnings.length ? '核对' : next.html ? 'HTML' : next.png ? 'PNG' : 'MD');
    } catch (e) {
      if (data.history === d.history) {
        data.status = stop.current ? '已暂停' : '待重试';
        await save();
      }
      throw e;
    }
  }
  const alert = error && (
    <div role="alert" className="dx-alert">
      {error}
    </div>
  );
  const status = busy && (
    <div className="dx-status">
      {busy}{' '}
      <button
        onClick={() => {
          stop.current = true;
        }}
      >
        停止后续处理
      </button>
    </div>
  );
  if (!rec || !d)
    return (
      <div className="dx">
        <header>
          <h2>学情诊断</h2>
          <button
            className="dx-primary"
            onClick={() => {
              const r = blank();
              r.body.subjectId = subjects.find((s) => s.name === '数学')?.id || '';
              open(r);
            }}
          >
            ＋ 导入试卷
          </button>
        </header>
        <nav>
          {['我的诊断', '共享诊断'].map((label, i) => (
            <button
              key={i}
              aria-pressed={shared === !!i}
              onClick={() => {
                toggle(!!i);
                scope('');
              }}
            >
              {label}
            </button>
          ))}
          <input placeholder="搜索学生、学科或考试" value={query} onChange={(e) => search(e.target.value)} />
          {shared && (
            <select value={level} onChange={(e) => scope(e.target.value)}>
              <option value="">全部共享</option>
              {Object.entries(SHARE_LEVEL_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          )}
          <button onClick={refresh}>刷新</button>
        </nav>
        {alert}
        {status}
        {!items.length && (
          <article>
            <h3>{shared ? '暂无共享诊断' : '从一份试卷开始'}</h3>
            <p>
              {shared
                ? '获得授权的诊断将显示在这里。'
                : '导入 PDF 或试卷照片，可同时添加答题卡、标准答案和老师的批改记录。'}
            </p>
          </article>
        )}
        {items
          .filter((i) => i.title.includes(query) && (!level || i.levels.includes(level)))
          .map((item) => (
            <article key={item.id} className="dx-line">
              <button onClick={() => run('打开记录', async () => open(await request('?id=' + item.id)))}>
                {item.title}
              </button>
              <small>
                {item.status}　{new Date(item.date).toLocaleString()}
              </small>
              {!shared && (
                <button
                  onClick={() => {
                    if (confirm('删除该记录及全部版本，并撤销已有共享？'))
                      void run('删除记录', async () => {
                        await request('?id=' + item.id, 'DELETE');
                        await refresh();
                      });
                  }}
                >
                  删除
                </button>
              )}
            </article>
          ))}
      </div>
    );
  const mine = rec.mine,
    stats = v && totals(v.a),
    editable = mine && !busy;
  const outputs = formats.filter((f) => f === 'MD' || (f === 'PNG' ? v?.png : v?.html));
  return (
    <div className="dx">
      <header>
        <button
          disabled={!!busy}
          onClick={() => {
            open(null);
            void refresh();
          }}
        >
          ‹ 记录
        </button>
        <h2>{d.title || '新建诊断'}</h2>
        {mine && v && <button onClick={() => setShare(true)}>共享</button>}
        {v && (
          <select
            value={version === -1 ? d.history.length - 1 : version}
            onChange={(e) => {
              pick(+e.target.value);
              view('核对');
            }}
          >
            {d.history.map((x, i) => (
              <option value={i} key={i}>
                第 {i + 1} 版 · {new Date(x.date).toLocaleString()}
              </option>
            ))}
          </select>
        )}
      </header>
      {alert}
      {status}
      {v && (
        <nav>
          {['核对', ...outputs].map((k) => (
            <button aria-pressed={tab === k} key={k} onClick={() => view(k)}>
              {{ 核对: '诊断核对', HTML: '交互报告', MD: '分析日志', PNG: '手机长图' }[k]}
            </button>
          ))}
          {outputs.map((f) => (
            <button key={f} onClick={() => run('导出 ' + f, () => saveFile(v, f))}>
              下载 {f}
            </button>
          ))}
          <button
            onClick={() =>
              run('导出全部', async () => {
                await saveFile(v, 'ZIP');
              })
            }
          >
            打包导出
          </button>
        </nav>
      )}
      {v?.failed?.map((f) => (
        <div key={f} className="dx-alert">
          {f} 生成失败
          {mine && (
            <button
              onClick={() =>
                run('重试 ' + f, async () => {
                  await artifact(v, f);
                  const updated = { ...v, failed: v.failed?.filter((x) => x !== f) };
                  const body = { ...d, history: d.history.map((x) => (x === v ? updated : x)) };
                  if (d.history.at(-1) === v && !updated.failed?.length)
                    body.status = totals(v.a).warnings.length ? '待核对' : '已完成';
                  const saved = await request('?id=' + rec.id + '&revision=' + rec.revision, 'POST', body);
                  setRec({ ...rec, revision: saved.revision, body });
                })
              }
            >
              单独重试
            </button>
          )}
        </div>
      ))}
      {v && tab === 'HTML' && <iframe title="交互报告" sandbox="allow-scripts" srcDoc={html(v)} />}
      {v && tab === 'PNG' && (
        <img
          className="dx-poster"
          alt="诊断长图"
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(poster(v))}
        />
      )}
      {v && tab === 'MD' && <pre>{v.log}</pre>}
      {tab === '核对' && (
        <>
          {stats && (
            <article>
              <h3>
                {stats.score}　·　已判得分率 {stats.rate}　·　覆盖率 {stats.coverage}
              </h3>
              <p>
                卷首读数 {v.a.reported ?? '未提供'}　教师确认 {v.a.confirmed ?? '未确认'}　逐题合计{' '}
                {stats.sum}/{stats.base}
              </p>
              {stats.warnings.map((w, i) => (
                <p className="dx-alert" key={i}>
                  {w}
                </p>
              ))}
            </article>
          )}
          <div className={mine ? 'dx-cols' : ''}>
            {mine && (
              <article
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (editable) void run('读取页面', () => add(e.dataTransfer.files));
                }}
              >
                <input
                  ref={input}
                  type="file"
                  hidden
                  multiple
                  accept=".pdf,.jpg,.jpeg,.png"
                  onChange={(e) => {
                    const el = e.currentTarget;
                    void run('读取页面', async () => {
                      try {
                        await add(el.files!);
                      } finally {
                        el.value = '';
                      }
                    });
                  }}
                />
                <button disabled={!editable} className="dx-upload" onClick={() => input.current?.click()}>
                  ＋ 选择或拖入 PDF、JPG、PNG
                </button>
                {p && (
                  <>
                    <nav>
                      <select value={page} onChange={(e) => select(+e.target.value)}>
                        {d.pages.map((x, i) => (
                          <option key={i} value={i}>
                            {i + 1} / {d.pages.length} · {x.name}
                          </option>
                        ))}
                      </select>
                      <select
                        disabled={!editable}
                        value={p.role}
                        onChange={(e) =>
                          patch({
                            pages: d.pages.map((x, i) => (i === page ? { ...x, role: e.target.value } : x)),
                          })
                        }
                      >
                        {['自动识别', '试卷', '答题卡', '作答卷', '答案与批改', '混合页'].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                      {[-1, 1].map((step) => (
                        <button
                          key={step}
                          disabled={!editable || !d.pages[page + step]}
                          onClick={() => {
                            const pages = d.pages.slice();
                            pages.splice(page, 1);
                            pages.splice(page + step, 0, p);
                            patch({ pages });
                            select(page + step);
                          }}
                        >
                          {step < 0 ? '前移' : '后移'}
                        </button>
                      ))}
                      <button
                        disabled={!editable}
                        onClick={() =>
                          run('旋转页面', async () => {
                            const pages = d.pages.slice();
                            pages[page] = {
                              ...p,
                              image: await transform(p.image, true, 2200),
                              ocr: undefined,
                            };
                            patch({ pages });
                          })
                        }
                      >
                        旋转
                      </button>
                      <button
                        disabled={!editable}
                        onClick={() => {
                          patch({ pages: d.pages.filter((_, i) => page !== i) });
                          select(0);
                        }}
                      >
                        移除
                      </button>
                    </nav>
                    <details>
                      <summary>原图与识别文字（点击放大）</summary>
                      <div className="dx-zoom">
                        <img src={p.image} alt={p.name} />
                      </div>
                      <pre>{p.ocr?.text}</pre>
                    </details>
                    <img className="dx-page" src={p.image} alt={p.name} />
                  </>
                )}
              </article>
            )}
            <section>
              {mine && (
                <fieldset disabled={!editable}>
                  <h3>分析设置</h3>
                  <div className="dx-grid">
                    {(
                      [
                        ['student', '学生姓名或代号'],
                        ['grade', '年级'],
                        ['exam', '考试名称'],
                        ['target', '阶段目标（可选）'],
                      ] as const
                    ).map(([k, l]) => (
                      <label key={k}>
                        {l}
                        <input value={d[k]} onChange={(e) => patch({ [k]: e.target.value })} />
                      </label>
                    ))}
                    <label>
                      学科
                      <select
                        disabled={!!rec.id}
                        value={d.subject}
                        onChange={(e) =>
                          patch({
                            subject: e.target.value,
                            subjectId: subjects.find((s) => s.name === e.target.value)?.id || '',
                          })
                        }
                      >
                        {[...new Set([...Object.keys(guides), ...subjects.map((s) => s.name)])].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      报告模板
                      <select value={d.template} onChange={(e) => patch({ template: e.target.value })}>
                        {templates.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <small>{guides[d.subject] || guides.自定义}</small>
                  <nav>
                    <label>
                      <input
                        type="checkbox"
                        checked={d.png}
                        onChange={(e) => patch({ png: e.target.checked })}
                      />{' '}
                      手机长图
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={d.html}
                        onChange={(e) => patch({ html: e.target.checked })}
                      />{' '}
                      交互 HTML
                    </label>{' '}
                    <small>MD 每次生成</small>
                  </nav>
                  <textarea
                    value={teacher}
                    onChange={(e) => prompt(e.target.value)}
                    placeholder="补充说明，可一次修正多题。例如第 12 题作答为 x=3，老师给 2 分。"
                  />
                  <p>
                    使用平台 OCR 和语言模型处理材料。主观题缺少批改和评分要点时将由 AI 自动评分，请复核。
                    {v ? '重新分析基于最新版。' : ''}
                  </p>
                  <nav>
                    <button onClick={() => run('保存草稿', () => analyze(true))}>保存材料</button>
                    <button className="dx-primary" onClick={() => run('保存材料', () => analyze())}>
                      {v ? '重新智能分析' : '开始诊断'}
                    </button>
                  </nav>
                </fieldset>
              )}
              {v && (
                <article>
                  <h3>逐题依据 · {v.a.rows.length} 项</h3>
                  {v.a.rows.map((r) => (
                    <details key={r.id} open={!!r.issue}>
                      <summary>
                        {r.id} · {r.topic}　{r.score ?? '待核对'}/{r.max ?? '—'}　{r.source === 'AI判卷（答案来源待核实）' ? '旧版判分依据待核对' : r.source}
                      </summary>
                      <p>
                        答题卡题号 {cardNumber(r.card) || '—'}　学生作答 {r.answer || '未识别'}
                      </p>
                      <p>
                        卷面标记（识别） {visibleMark(r.mark) || '未识别到标记'}
                      </p>
                      <p>参考答案或要点 {r.key || '—'}</p>
                      <p>{r.why}</p>
                      <p>{r.issue}</p>
                      {mine &&
                        r.pages.map((i) => (
                          <button key={i} onClick={() => select(i - 1)}>
                            第 {i} 页
                          </button>
                        ))}
                      {mine && (
                        <button onClick={() => prompt((t) => t + '\n' + r.id + '：')}>补充说明</button>
                      )}
                    </details>
                  ))}
                </article>
              )}
            </section>
          </div>
        </>
      )}
      {share && (
        <ResourceShareDialog
          open
          onClose={() => setShare(false)}
          resourceId={rec.id}
          resourceTitle={d.title}
          resourceType="diagnosis"
          resourceMeta={{ subjectId: d.subjectId }}
        />
      )}
    </div>
  );
}
