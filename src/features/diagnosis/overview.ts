import { esc, groups, totals, type Version } from './analysis.ts';

const SUBJECT_NAMES = [
  '语文',
  '数学',
  '英语',
  '物理',
  '化学',
  '历史',
  '地理',
  '生物',
  '道德与法治',
  '政治',
  '科学',
];

export const CAUSE_LABELS = ['知识薄弱', '审题困难', '思维卡顿', '表达不规范', '答题技巧', '时间问题'] as const;
const DEFAULT_PLAN_TAGS = ['易转化分数', '提分主方向', '核心拉分项', '冲刺提分项'] as const;

export function parseReportHeader(v: Version) {
  const parts = (v.title || '')
    .split(/[｜|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const mainTitle = parts[0] || v.title?.trim() || '学情诊断';
  const subTitle = parts.slice(1).join(' | ') || v.date.slice(0, 10);
  const matchedSubject = SUBJECT_NAMES.find((s) => mainTitle.includes(s));
  const scoreCardLabel = matchedSubject ? `${matchedSubject}成绩` : '本次成绩';
  return { mainTitle, subTitle, scoreCardLabel };
}

export function cleanScoreNumbers(v: Version) {
  const a = v.a;
  const t = totals(a);
  const full = t.full ?? (t.base || null);
  const got =
    a.confirmed !== null && full !== null && a.confirmed <= full
      ? a.confirmed
      : t.base > 0
        ? t.sum
        : a.reported !== null && full !== null
          ? a.reported
          : null;
  const rateNum = got !== null && full && full > 0 ? (got * 100) / full : null;
  const rateText =
    rateNum === null
      ? '—'
      : Number.isInteger(Math.round(rateNum * 10) / 10)
        ? `${Math.round(rateNum)}%`
        : `${rateNum.toFixed(1)}%`;
  return { t, full, got, rateText };
}

export function cleanTargetText(v: Version): string {
  const raw = (v.target || '').trim();
  if (!raw || /^(待设定|未设定|无|-|—)$/.test(raw)) return '';
  if (/^\d+(?:\.\d+)?(?:\s*[-~–—]\s*\d+(?:\.\d+)?)?$/.test(raw)) {
    return `${raw.replace(/\s*[-–—]\s*/g, '-')} 分`;
  }
  return raw;
}

export function cleanHeadlineText(v: Version): string {
  const raw = (v.a.headline || '').trim();
  if (raw && !raw.includes('存在待核对事项')) return raw;
  const types = groups(v.a, 'type');
  const strongest = [...types].sort((a, b) => (b.max ? b.got / b.max : 0) - (a.max ? a.got / a.max : 0))[0];
  const weakest = types.find((g) => g.lost > 0);
  if (strongest && weakest && strongest.name !== weakest.name) {
    return `稳住${strongest.name}基础分，重点突破${weakest.name}`;
  }
  return '稳住基础得分，精准突破核心失分点';
}

export function cleanSummaryText(
  v: Version,
  topics: ReturnType<typeof groups>,
  abilities: ReturnType<typeof groups>,
): string {
  let raw = (v.a.summary || '').trim();
  // Strip legacy internal audit prefixes if present in previously saved versions
  raw = raw
    .replace(/^本卷已锁定得分合计[\d.]+分(?:（[^）]*）)?[，,；;。.\s]*/u, '')
    .replace(/^下列统计仅包含.*$/u, '')
    .trim();
  if (raw) return raw;
  const lostTopics = topics.filter((g) => g.lost > 0 && g.name !== '待归类').slice(0, 3);
  const lostAbilities = abilities.filter((g) => g.lost > 0 && g.name !== '待归类').slice(0, 2);
  if (!lostTopics.length && !lostAbilities.length) {
    return '整体掌握扎实，各考查板块表现均衡稳定。';
  }
  const parts: string[] = [];
  const goodTopics = topics.filter((g) => g.lost === 0 && g.max > 0 && g.name !== '待归类').slice(0, 2);
  if (goodTopics.length) {
    parts.push(`具备较好的${goodTopics.map((g) => g.name).join('、')}基础`);
  } else {
    parts.push('具备一定的基础解题与信息提取能力');
  }
  const weakList = [...lostTopics.map((g) => g.name), ...lostAbilities.map((g) => g.name)].slice(0, 3);
  parts.push(`但在${weakList.join('、')}上失分较多`);
  return `${parts.join('，')}。`;
}

export function formatGainBadge(gain: string): string {
  const cleaned = (gain || '')
    .trim()
    .replace(/^(?:预计可追回|预计可提分|预计提分|可追回|可提分)\s*/u, '')
    .trim();
  if (!cleaned || /^(待评估|暂无|无)$/.test(cleaned)) return '稳步提分';
  const normalized = cleaned.replace(/(\d+)\s*[-–—~～]\s*(\d+)/g, '$1~$2');
  const withPlus = /^\d/.test(normalized) ? `+${normalized}` : normalized;
  return /分$/.test(withPlus) ? withPlus.replace(/(\d)分$/, '$1 分') : `${withPlus} 分`;
}

export function buildLossSummaryBullets(
  topics: ReturnType<typeof groups>,
  abilities: ReturnType<typeof groups>,
  causes: ReturnType<typeof groups>,
): string[] {
  const topTopics = topics
    .filter((g) => g.lost > 0 && g.name !== '待归类')
    .slice(0, 3)
    .map((g) => g.name);
  const topAbilities = abilities
    .filter((g) => g.lost > 0 && g.name !== '待归类')
    .slice(0, 3)
    .map((g) => g.name);
  const topCauses = causes
    .filter((g) => g.lost > 0 && g.name !== '待归类')
    .slice(0, 4)
    .map((g) => g.name);
  const bullets: string[] = [];
  if (topTopics.length) bullets.push(`失分主要集中在${topTopics.join('、')}。`);
  if (topAbilities.length) bullets.push(`从能力上看，${topAbilities.join('、')}是主要薄弱点。`);
  if (topCauses.length) bullets.push(`错因以${topCauses.join('、')}为主。`);
  if (!bullets.length) bullets.push('本次测试各考查维度发挥平稳，无明显失分集中项。');
  return bullets;
}

export function buildAxisTicks(peak: number): { max: number; ticks: number[] } {
  const safePeak = Math.max(1, peak);
  if (safePeak <= 5) return { max: 5, ticks: [0, 1, 2, 3, 4, 5] };
  if (safePeak <= 10) return { max: 10, ticks: [0, 2, 4, 6, 8, 10] };
  const step = Math.ceil(safePeak / 5 / 2) * 2;
  const max = step * 5;
  return { max, ticks: [0, step, step * 2, step * 3, step * 4, max] };
}

export const dashboardStyle = `
.overview{position:relative;overflow:hidden;background:linear-gradient(155deg,#d8e8e9 0%,#f5f9f8 36%,#eaf2ec 74%,#dcebe3 100%);padding:26px 26px 46px;border-radius:20px;margin-bottom:20px;color:#173751;box-shadow:0 10px 30px #15345114}
.overview::after{content:"";position:absolute;left:0;right:0;bottom:0;height:28px;background:linear-gradient(90deg,#9ec3b6,#c7dcd2 52%,#8eb8a9);opacity:.55;border-radius:50% 50% 0 0 / 100% 100% 0 0}
.ov-top{display:grid;grid-template-columns:1.58fr 1fr;gap:18px;align-items:stretch;margin-bottom:16px}
.ov-banner-col{display:flex;flex-direction:column;justify-content:space-between;gap:14px;min-width:0}
.ov-hero{background:linear-gradient(125deg,#173a56,#2c5873 72%,#3e6d86);color:#fff;border-radius:16px 16px 56px 16px;padding:20px 26px;box-shadow:0 6px 16px #173a5624}
.ov-hero-title{display:flex;align-items:center;gap:12px;font-size:24px;font-weight:800;line-height:1.3;letter-spacing:.3px}
.ov-hero-bar{width:6px;height:30px;border-radius:4px;background:#a7cf93;flex:none}
.ov-hero-sub{margin:8px 0 0 18px;font-size:14px;color:#d0e5ea;font-weight:500}
.ov-headline{margin:0;padding:0 4px;font-size:25px;font-weight:800;line-height:1.32;color:#163854;letter-spacing:.2px}
.ov-card{background:#ffffffeb;border:1px solid #ffffff;border-radius:16px;padding:16px 18px;box-shadow:0 4px 12px #16395110;min-width:0;overflow-wrap:anywhere}
.ov-quick{display:flex;flex-direction:column;justify-content:center;gap:6px}
.ov-quick-head{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:800;color:#1c4764;padding-bottom:6px;border-bottom:1px solid #e4eef0;margin-bottom:4px}
.ov-quick-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;font-size:14px;color:#21425b;font-weight:600}
.ov-quick-list li{display:flex;align-items:flex-start;gap:7px;line-height:1.45}
.ov-check{color:#4d8e5c;font-weight:900;flex:none}
.ov-kpi{display:grid;gap:14px;margin-bottom:16px}
.ov-kpi.cols-3{grid-template-columns:1fr 1fr 1.28fr}
.ov-kpi.cols-2{grid-template-columns:1fr 1.65fr}
.ov-kpi-card{display:flex;align-items:center;gap:14px;padding:16px 20px}
.ov-kpi-icon{width:46px;height:46px;border-radius:12px;background:#edf4f7;display:flex;align-items:center;justify-content:center;flex:none;color:#4f7996}
.ov-kpi-icon.green{background:#eaf4ee;color:#327a5f}
.ov-kpi-body{min-width:0;flex:1}
.ov-kpi-label{font-size:14px;font-weight:700;color:#4c6678;margin-bottom:4px}
.ov-kpi-score{font-size:36px;font-weight:800;color:#14334d;line-height:1.1;letter-spacing:-.5px}
.ov-kpi-score span{font-size:20px;font-weight:600;color:#738c9c;margin-left:3px}
.ov-kpi-target{font-size:32px;font-weight:800;color:#246f53;line-height:1.15}
.ov-judge-title{font-size:15px;font-weight:800;color:#173751;margin-bottom:5px}
.ov-judge-text{margin:0;font-size:14px;line-height:1.58;color:#2c495e;font-weight:500}
.ov-pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
.ov-chart-card{padding:0;overflow:hidden}
.ov-card-bar{display:flex;align-items:center;gap:10px;padding:10px 18px;color:#fff;font-size:18px;font-weight:800;letter-spacing:.4px}
.ov-card-bar.green{background:linear-gradient(100deg,#3d7b63,#7fa88b 65%,#b4ceb5)}
.ov-card-bar.blue{background:linear-gradient(100deg,#306a8a,#73a1b8 65%,#b1cedb)}
.ov-card-bar.sage{background:linear-gradient(100deg,#5f8c71,#91b299 68%,#c1d5c4)}
.ov-card-bar.olive{background:linear-gradient(100deg,#5b7f70,#8ba798 68%,#bfcfc6)}
.ov-card-body{padding:14px 18px 16px}
.ov-bar-row{display:grid;grid-template-columns:minmax(130px,1.25fr) 1fr 44px;align-items:center;gap:10px;padding:6px 4px;border-radius:8px;font-size:13.5px}
.ov-bar-row[data-ids]{cursor:pointer}
.ov-bar-row[data-ids]:hover{background:#edf5f3}
.ov-bar-label{color:#1c3d57;font-weight:700;line-height:1.35}
.ov-share{color:#b63e32;font-size:12px;font-weight:700;margin-left:3px;white-space:nowrap}
.ov-bar-track{height:14px;background:#e6eff0;border-radius:999px;overflow:hidden}
.ov-bar-fill{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#a6cfa4,#32785f)}
.ov-bar-fill.blue{background:linear-gradient(90deg,#9dc9dc,#2a6686)}
.ov-bar-val{font-weight:800;color:#173751;text-align:right;font-size:13.5px;white-space:nowrap}
.ov-axis{display:grid;grid-template-columns:minmax(130px,1.25fr) 1fr 44px;gap:10px;margin-top:8px;padding-top:6px;border-top:1px dashed #d6e4e6;font-size:11.5px;color:#5a7486}
.ov-axis-ticks{display:flex;justify-content:space-between;font-weight:600}
.ov-axis-caption{text-align:center;font-size:12px;color:#4f6b7d;font-weight:600;margin-top:3px;grid-column:2}
.ov-radar{width:100%;max-height:260px;display:block;margin:0 auto}
.ov-summary-list{list-style:none;margin:0;padding:4px 2px;display:flex;flex-direction:column;gap:14px}
.ov-summary-list li{position:relative;padding-left:20px;font-size:15px;line-height:1.65;color:#1e3f57;font-weight:600}
.ov-summary-list li::before{content:"";position:absolute;left:2px;top:9px;width:9px;height:9px;border-radius:50%;background:#6b956f}
.ov-sec-pill{display:inline-flex;align-items:center;gap:10px;background:linear-gradient(100deg,#255570,#4e849d 72%,#7fa9bc);color:#fff;padding:8px 24px 8px 14px;border-radius:999px;font-size:18px;font-weight:800;margin:8px 0 14px;box-shadow:0 4px 10px #25557022}
.ov-plans{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:18px}
.ov-plan-card{display:flex;flex-direction:column;gap:10px;padding:16px 16px 18px}
.ov-plan-head{display:flex;align-items:center;gap:9px}
.ov-plan-num{background:linear-gradient(135deg,#5a916f,#80b28c);color:#fff;font-size:15px;font-weight:900;padding:3px 10px;border-radius:999px;flex:none}
.ov-plan-title{font-size:16px;font-weight:800;color:#173954;line-height:1.3}
.ov-plan-tag{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;background:#6e9b84;color:#fff;font-size:12px;font-weight:700;padding:3px 12px;border-radius:999px}
.ov-plan-row{display:flex;align-items:flex-start;gap:8px;font-size:13.5px;line-height:1.55;color:#254358;font-weight:500}
.ov-row-badge{flex:none;font-size:12px;font-weight:800;padding:2px 9px;border-radius:999px;color:#fff;margin-top:1px}
.ov-row-badge.prob{background:#3a6a84}
.ov-row-badge.meth{background:#6d9878}
.ov-table-wrap{border-radius:16px;overflow:hidden;background:#fff;box-shadow:0 4px 12px #16395110;border:1px solid #e1ecee}
.ov-table{width:100%;border-collapse:collapse}
.ov-table th{background:linear-gradient(100deg,#2d6583,#5b8fa9);color:#fff;padding:11px 16px;text-align:left;font-size:14.5px;font-weight:800}
.ov-table th:last-child,.ov-table td:last-child{text-align:center;width:140px;white-space:nowrap}
.ov-table td{padding:12px 16px;border-bottom:1px solid #e7f0f1;font-size:14px;color:#1e3f57;vertical-align:middle;line-height:1.5}
.ov-table tr:last-child td{border-bottom:none}
.ov-table td:first-child{font-weight:800;color:#173751;width:28%}
.ov-gain-pill{display:inline-block;background:#e1f0e3;color:#266d4e;font-weight:800;font-size:15px;padding:4px 14px;border-radius:999px}
.ov-empty{color:#607c8f;font-size:14px;padding:8px 4px}
@media(max-width:880px){.ov-top,.ov-kpi.cols-3,.ov-kpi.cols-2,.ov-pair,.ov-plans{grid-template-columns:1fr}.overview{padding:14px 14px 36px}.ov-bar-row,.ov-axis{grid-template-columns:minmax(100px,1.2fr) 1fr 40px}}
`;

const ICONS = {
  quick:
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h10M7 13h6M7 17h4"/></svg>',
  book: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z"/><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v17h5.5A2.5 2.5 0 0 1 20 22V5.5Z"/></svg>',
  target:
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><path d="M18.5 5.5 13 11"/></svg>',
  bars: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 19v-5M12 19V9M19 19V5"/></svg>',
  nodes:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M10.8 7.2 7.2 15.8M13.2 7.2l3.6 8.6M8.5 18h7"/></svg>',
  star: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 15 9 22 9.5 16.5 14 18.2 21 12 17.2 5.8 21 7.5 14 2 9.5 9 9 12 2"/></svg>',
  summary:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
  layers:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 3 21 8 12 13 3 8 12 3"/><polyline points="3 13 12 18 21 13"/><polyline points="3 17.5 12 22.5 21 17.5"/></svg>',
};

export function dashboard(v: Version) {
  const a = v.a;
  const { mainTitle, subTitle, scoreCardLabel } = parseReportHeader(v);
  const { t, full, got, rateText } = cleanScoreNumbers(v);
  const targetText = cleanTargetText(v);
  const types = groups(a, 'type');
  const topics = groups(a, 'topic');
  const abilities = groups(a, 'ability');
  const causes = groups(a, 'cause');
  const headline = cleanHeadlineText(v);
  const summary = cleanSummaryText(v, topics, abilities);
  const bullets = buildLossSummaryBullets(topics, abilities, causes);

  const ids = (items: string[]) => 'data-ids="' + esc(JSON.stringify(items)) + '"';
  const shareInline = (n: number) =>
    !t.canShowShare || !t.loss ? '' : '<span class="ov-share">(占比≈' + Math.round((n * 100) / t.loss) + '%)</span>';

  function renderBars(items: typeof topics, variant: 'green' | 'blue') {
    const lost = items.filter((g) => g.lost > 0);
    if (!lost.length) return '<div class="ov-empty">本维度表现平稳，暂无明显失分项</div>';
    const topItems = lost.slice(0, 5);
    const axis = buildAxisTicks(Math.max(...topItems.map((g) => g.lost)));
    const rowsHtml = topItems
      .map(
        (g) =>
          '<div class="ov-bar-row" ' +
          ids(g.ids) +
          '><span class="ov-bar-label">' +
          esc(g.name) +
          shareInline(g.lost) +
          '</span><span class="ov-bar-track"><i class="ov-bar-fill ' +
          variant +
          '" style="width:' +
          Math.min(100, (100 * g.lost) / axis.max) +
          '%"></i></span><span class="ov-bar-val">' +
          g.lost +
          '分</span></div>',
      )
      .join('');
    const rest =
      lost.length > 5
        ? '<div class="ov-empty">其余 ' +
          (lost.length - 5) +
          ' 项合计失分 ' +
          lost.slice(5).reduce((n, g) => n + g.lost, 0) +
          ' 分</div>'
        : '';
    const axisHtml =
      '<div class="ov-axis"><span></span><div class="ov-axis-ticks">' +
      axis.ticks.map((tick) => '<span>' + tick + '</span>').join('') +
      '</div><span></span><div class="ov-axis-caption">失分分值</div></div>';
    return rowsHtml + rest + axisHtml;
  }

  // Radar SVG for 错因失分
  const causeValues = CAUSE_LABELS.map((k) => causes.find((g) => g.name === k)?.lost ?? 0);
  const maxCause = Math.max(1, ...causeValues);
  const radarScaleMax = maxCause <= 6 ? 6 : Math.ceil(maxCause / 2) * 2;
  const cx = 230,
    cy = 138,
    maxR = 82;
  const pt = (i: number, r: number) =>
    [cx + Math.sin((i * Math.PI) / 3) * r, cy - Math.cos((i * Math.PI) / 3) * r] as const;

  const gridPolys = [0.25, 0.5, 0.75, 1]
    .map(
      (frac) =>
        '<polygon fill="none" stroke="#b9d0c4" stroke-width="1" points="' +
        CAUSE_LABELS.map((_, i) => pt(i, maxR * frac).join(',')).join(' ') +
        '"/>',
    )
    .join('');
  const spokes = CAUSE_LABELS.map((_, i) => {
    const [x, y] = pt(i, maxR);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#cfe0d6" stroke-width="1"/>`;
  }).join('');
  const dataPoints = causeValues.map((val, i) => pt(i, (maxR * val) / radarScaleMax));
  const dataPoly =
    causeValues.some((n) => n > 0)
      ? '<polygon fill="#7cb17e73" stroke="#47825a" stroke-width="2.2" points="' +
        dataPoints.map((p) => p.join(',')).join(' ') +
        '"/>' +
        dataPoints
          .map((p, i) =>
            causeValues[i]! > 0
              ? `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="#357350" stroke="#fff" stroke-width="1.2"/>`
              : '',
          )
          .join('')
      : '';

  const radarLabels = CAUSE_LABELS.map((name, i) => {
    const val = causeValues[i]!;
    const [lx, ly] = pt(i, maxR + 28);
    const anchor = i === 0 || i === 3 ? 'middle' : i === 1 || i === 2 ? 'start' : 'end';
    const dx = i === 1 || i === 2 ? -8 : i === 4 || i === 5 ? 8 : 0;
    const shareTxt =
      t.canShowShare && t.loss > 0 && val > 0 ? `(占比≈${Math.round((val * 100) / t.loss)}%)` : '';
    const itemIds = causes.find((g) => g.name === name)?.ids ?? [];
    return (
      '<g ' +
      ids(itemIds) +
      ' style="cursor:pointer">' +
      `<text x="${lx + dx}" y="${ly}" text-anchor="${anchor}" font-size="13.5" font-weight="700" fill="#1b3e57">${esc(name)} ${val}</text>` +
      (shareTxt
        ? `<text x="${lx + dx}" y="${ly + 16}" text-anchor="${anchor}" font-size="11.5" font-weight="700" fill="#b63e32">${shareTxt}</text>`
        : '') +
      '</g>'
    );
  }).join('');

  const radarSvg =
    '<svg class="ov-radar" viewBox="0 0 460 286" role="img" aria-label="错因失分雷达图">' +
    gridPolys +
    spokes +
    dataPoly +
    radarLabels +
    '</svg>';

  const structureText = types.length
    ? types.map((g) => `${esc(g.name)} ${g.got}/${g.max}`).join('，')
    : '—';

  const plans = a.plans ?? [];

  return (
    '<div class="overview">' +
    // Top Header Row: Left Banner + Headline | Right Data Quick-View
    '<div class="ov-top">' +
    '<div class="ov-banner-col">' +
    '<div class="ov-hero">' +
    '<div class="ov-hero-title"><span class="ov-hero-bar"></span><span>' +
    esc(mainTitle) +
    ' | 学情报告</span></div>' +
    '<div class="ov-hero-sub">' +
    esc(subTitle) +
    '</div>' +
    '</div>' +
    '<h2 class="ov-headline">' +
    esc(headline) +
    '</h2>' +
    '</div>' +
    '<article class="ov-card ov-quick">' +
    '<div class="ov-quick-head">' +
    ICONS.quick +
    '<span>数据快览</span></div>' +
    '<ul class="ov-quick-list">' +
    '<li><span class="ov-check">✓</span><span>试卷满分：' +
    (full !== null ? `${full} 分` : '—') +
    '</span></li>' +
    '<li><span class="ov-check">✓</span><span>实得分：' +
    (got !== null ? `${got} 分` : '—') +
    '</span></li>' +
    '<li><span class="ov-check">✓</span><span>得分率：' +
    esc(rateText) +
    '</span></li>' +
    '<li><span class="ov-check">✓</span><span>结构得分：' +
    structureText +
    '</span></li>' +
    '</ul>' +
    '</article>' +
    '</div>' +
    // KPI Hero Row: Score | (Optional Target) | Overall Judgment
    `<div class="ov-kpi ${targetText ? 'cols-3' : 'cols-2'}">` +
    '<article class="ov-card ov-kpi-card">' +
    '<div class="ov-kpi-icon">' +
    ICONS.book +
    '</div>' +
    '<div class="ov-kpi-body">' +
    '<div class="ov-kpi-label">' +
    esc(scoreCardLabel) +
    '</div>' +
    '<div class="ov-kpi-score">' +
    (got !== null ? esc(got) : '—') +
    (full !== null ? `<span>/${esc(full)}</span>` : '') +
    '</div>' +
    '</div>' +
    '</article>' +
    (targetText
      ? '<article class="ov-card ov-kpi-card">' +
        '<div class="ov-kpi-icon green">' +
        ICONS.target +
        '</div>' +
        '<div class="ov-kpi-body">' +
        '<div class="ov-kpi-label">阶段目标</div>' +
        '<div class="ov-kpi-target">' +
        esc(targetText) +
        '</div>' +
        '</div>' +
        '</article>'
      : '') +
    '<article class="ov-card ov-kpi-card">' +
    '<div class="ov-kpi-icon">' +
    ICONS.bars +
    '</div>' +
    '<div class="ov-kpi-body">' +
    '<div class="ov-judge-title">总体判断</div>' +
    '<p class="ov-judge-text">' +
    esc(summary) +
    '</p>' +
    '</div>' +
    '</article>' +
    '</div>' +
    // 2-Column Charts Row: 考点失分 | 能力失分
    '<div class="ov-pair">' +
    '<article class="ov-card ov-chart-card">' +
    '<div class="ov-card-bar green">' +
    ICONS.bars +
    '<span>考点失分</span></div>' +
    '<div class="ov-card-body">' +
    renderBars(topics, 'green') +
    '</div>' +
    '</article>' +
    '<article class="ov-card ov-chart-card">' +
    '<div class="ov-card-bar blue">' +
    ICONS.nodes +
    '<span>能力失分</span></div>' +
    '<div class="ov-card-body">' +
    renderBars(abilities, 'blue') +
    '</div>' +
    '</article>' +
    '</div>' +
    // 2-Column Error Analysis Row: 错因失分 | 错分总结
    '<div class="ov-pair">' +
    '<article class="ov-card ov-chart-card">' +
    '<div class="ov-card-bar sage">' +
    ICONS.star +
    '<span>错因失分</span></div>' +
    '<div class="ov-card-body">' +
    radarSvg +
    '</div>' +
    '</article>' +
    '<article class="ov-card ov-chart-card">' +
    '<div class="ov-card-bar olive">' +
    ICONS.summary +
    '<span>错分总结</span></div>' +
    '<div class="ov-card-body">' +
    '<ul class="ov-summary-list">' +
    bullets.map((b) => '<li>' + esc(b) + '</li>').join('') +
    '</ul>' +
    '</div>' +
    '</article>' +
    '</div>' +
    // 重点突破方向 & 提分方案
    (plans.length
      ? '<div class="ov-sec-pill">' +
        ICONS.target +
        '<span>重点突破方向</span></div>' +
        '<div class="ov-plans">' +
        plans
          .slice(0, 3)
          .map((p, i) => {
            const matchedIds = a.rows.filter((r) => p.problem.includes(r.id)).map((r) => r.id);
            const tagText = p.tag?.trim() || DEFAULT_PLAN_TAGS[i] || '重点突破';
            const methodText = p.method?.trim() || p.goal;
            return (
              '<article class="ov-card ov-plan-card" ' +
              ids(matchedIds) +
              '>' +
              '<div class="ov-plan-head"><span class="ov-plan-num">0' +
              (i + 1) +
              '</span><span class="ov-plan-title">' +
              esc(p.task) +
              '</span></div>' +
              '<span class="ov-plan-tag">★ ' +
              esc(tagText) +
              '</span>' +
              '<div class="ov-plan-row"><span class="ov-row-badge prob">问题</span><span>' +
              esc(p.problem) +
              '</span></div>' +
              '<div class="ov-plan-row"><span class="ov-row-badge meth">方法</span><span>' +
              esc(methodText) +
              '</span></div>' +
              '</article>'
            );
          })
          .join('') +
        '</div>' +
        '<div class="ov-sec-pill">' +
        ICONS.layers +
        '<span>提分方案</span></div>' +
        '<div class="ov-table-wrap"><table class="ov-table"><thead><tr><th>训练任务</th><th>训练目标（达成后的能力表现）</th><th>预计可提分</th></tr></thead><tbody>' +
        plans
          .map(
            (p) =>
              '<tr><td>' +
              esc(p.task) +
              '</td><td>' +
              esc(p.goal) +
              '</td><td><span class="ov-gain-pill">' +
              esc(formatGainBadge(p.gain)) +
              '</span></td></tr>',
          )
          .join('') +
        '</tbody></table></div>'
      : '') +
    '</div>'
  );
}
