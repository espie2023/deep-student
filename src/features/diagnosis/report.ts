import {
  buildAxisTicks,
  buildLossSummaryBullets,
  CAUSE_LABELS,
  cleanHeadlineText,
  cleanScoreNumbers,
  cleanSummaryText,
  cleanTargetText,
  dashboard,
  dashboardStyle,
  formatGainBadge,
  parseReportHeader,
} from './overview.ts';
import { esc as e, groups, type Version } from './analysis.ts';

const NAVY = '#173751';
const GREEN = '#2f745d';
const BLUE = '#2c6584';
const RED = '#b63e32';
const DEFAULT_PLAN_TAGS = ['易转化分数', '提分主方向', '核心拉分项', '冲刺提分项'] as const;

function wrapLines(value: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  let len = 0;
  for (const c of value || '') {
    if (c === '\n') {
      lines.push(line);
      line = '';
      len = 0;
      continue;
    }
    const w = /[ -~]/.test(c) ? 0.56 : 1;
    if (len + w > maxWidth / size && line) {
      lines.push(line);
      line = '';
      len = 0;
    }
    line += c;
    len += w;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

export function poster(v: Version) {
  const a = v.a;
  const { mainTitle, subTitle, scoreCardLabel } = parseReportHeader(v);
  const { t, full, got, rateText } = cleanScoreNumbers(v);
  const targetText = cleanTargetText(v);
  const types = groups(a, 'type');
  const top = groups(a, 'topic');
  const abilities = groups(a, 'ability');
  const causes = groups(a, 'cause');
  const headline = cleanHeadlineText(v);
  const summary = cleanSummaryText(v, top, abilities);
  const bullets = buildLossSummaryBullets(top, abilities, causes);

  let y = 0;
  let body = '';

  const rect = (
    x: number,
    topY: number,
    w: number,
    h: number,
    fill: string,
    r = 18,
    stroke = '',
    strokeW = 0,
  ) => {
    body += `<rect x="${x}" y="${topY}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${
      stroke ? ` stroke="${stroke}" stroke-width="${strokeW || 1.5}"` : ''
    }/>`;
  };

  const text = (
    x: number,
    topY: number,
    value: string,
    size = 30,
    color = NAVY,
    weight = 500,
    anchor: 'start' | 'middle' | 'end' = 'start',
  ) => {
    body += `<text x="${x}" y="${topY}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${e(value)}</text>`;
  };

  const link = (ids: string[]) => {
    body += `<g data-ids="${e(JSON.stringify(ids))}">`;
  };

  const shareText = (lost: number) =>
    t.canShowShare && t.loss ? `（占比≈${Math.round((lost * 100) / t.loss)}%）` : '';

  // 1. Top Dark-Navy Header Banner
  const titleFull = `${mainTitle} | 学情报告`;
  const titleLines = wrapLines(titleFull, 38, 920);
  const headerH = 98 + titleLines.length * 52;
  rect(36, 28, 1008, headerH, 'url(#heroGrad)', 26);
  rect(68, 56, 9, titleLines.length * 46 + 6, '#a7cf93', 5);
  titleLines.forEach((line, idx) => {
    text(96, 92 + idx * 50, line, 38, '#ffffff', 800);
  });
  text(96, 28 + headerH - 26, subTitle, 25, '#cde4ea', 500);
  y = 28 + headerH + 22;

  // 2. Bold Headline
  const headlineLines = wrapLines(headline, 38, 996);
  for (const line of headlineLines) {
    y += 48;
    text(42, y, line, 38, NAVY, 800);
  }
  y += 24;

  // 3. 数据快览 Card
  const structureText = types.length ? types.map((g) => `${g.name} ${g.got}/${g.max}`).join('，') : '—';
  const structLines = wrapLines(`结构得分：${structureText}`, 26, 910);
  const quickH = 122 + structLines.length * 38;
  rect(36, y, 1008, quickH, '#ffffff', 20, '#d8e7ea', 1.5);
  text(68, y + 44, '数据快览', 28, '#1c4764', 800);
  body += `<line x1="64" y1="${y + 60}" x2="1016" y2="${y + 60}" stroke="#e3eef0" stroke-width="1.5"/>`;
  text(
    68,
    y + 100,
    `✓ 试卷满分：${full !== null ? `${full} 分` : '—'}     ✓ 实得分：${got !== null ? `${got} 分` : '—'}     ✓ 得分率：${rateText}`,
    26,
    '#21425b',
    600,
  );
  structLines.forEach((line, idx) => {
    text(68, y + 142 + idx * 38, `${idx === 0 ? '✓ ' : '   '}${line}`, 26, '#21425b', 600);
  });
  y += quickH + 22;

  // 4. KPI Row: Score (+ Optional Target) + 总体判断
  const summaryLines = wrapLines(summary, 25, targetText ? 940 : 590);
  if (targetText) {
    // 2 cards side by side: Score | Target
    rect(36, y, 492, 138, '#ffffff', 20, '#d8e7ea', 1.5);
    text(70, y + 48, scoreCardLabel, 26, '#4d677a', 700);
    text(70, y + 108, got !== null ? String(got) : '—', 56, NAVY, 800);
    if (full !== null) {
      const numWidth = String(got ?? '—').length * 34;
      text(78 + numWidth, y + 106, `/ ${full}`, 30, '#6e8899', 600);
    }

    rect(552, y, 492, 138, '#ffffff', 20, '#d8e7ea', 1.5);
    text(586, y + 48, '阶段目标', 26, '#4d677a', 700);
    text(586, y + 108, targetText, 46, '#246f53', 800);
    y += 158;

    // 总体判断 card
    const judgeH = 74 + summaryLines.length * 38;
    rect(36, y, 1008, judgeH, '#ffffff', 20, '#d8e7ea', 1.5);
    text(68, y + 44, '总体判断', 28, NAVY, 800);
    summaryLines.forEach((line, idx) => {
      text(68, y + 86 + idx * 38, line, 25, '#2b495e', 500);
    });
    y += judgeH + 26;
  } else {
    // 2 balanced cards side by side: Score (340px) | 总体判断 (648px)
    const rowH = Math.max(150, 74 + summaryLines.length * 38);
    rect(36, y, 340, rowH, '#ffffff', 20, '#d8e7ea', 1.5);
    text(68, y + 50, scoreCardLabel, 26, '#4d677a', 700);
    text(68, y + 114, got !== null ? String(got) : '—', 56, NAVY, 800);
    if (full !== null) {
      const numWidth = String(got ?? '—').length * 34;
      text(76 + numWidth, y + 112, `/ ${full}`, 30, '#6e8899', 600);
    }

    rect(396, y, 648, rowH, '#ffffff', 20, '#d8e7ea', 1.5);
    text(428, y + 46, '总体判断', 28, NAVY, 800);
    summaryLines.forEach((line, idx) => {
      text(428, y + 88 + idx * 38, line, 25, '#2b495e', 500);
    });
    y += rowH + 26;
  }

  // 5. Horizontal Bar Chart Card Helper (考点失分 / 能力失分)
  function renderBarCard(cardTitle: string, items: typeof top, gradId: string, barGradId: string) {
    const positive = items.filter((g) => g.lost > 0);
    const shown = positive.slice(0, 5);
    const axis = buildAxisTicks(Math.max(1, ...shown.map((g) => g.lost)));
    const extraLine = positive.length > 5 ? 1 : 0;
    const contentH = shown.length ? shown.length * 76 + 56 + extraLine * 38 : 74;
    const cardH = 62 + contentH + 20;

    rect(36, y, 1008, cardH, '#ffffff', 20, '#d8e7ea', 1.5);
    rect(36, y, 1008, 62, `url(#${gradId})`, 20);
    rect(36, y + 38, 1008, 24, `url(#${gradId})`, 0);
    text(68, y + 43, cardTitle, 31, '#ffffff', 800);

    let rowY = y + 92;
    if (!shown.length) {
      text(68, rowY + 18, '本维度表现平稳，暂无明显失分项', 26, '#5c788b', 500);
    } else {
      for (const g of shown) {
        link(g.ids);
        const shareStr = shareText(g.lost);
        text(68, rowY + 6, g.name, 26, NAVY, 700);
        if (shareStr) {
          const nameW = wrapLines(g.name, 26, 2000)[0]!.length * 24;
          text(Math.min(720, 74 + nameW), rowY + 6, shareStr, 22, RED, 700);
        }
        text(1010, rowY + 6, `${g.lost}分`, 26, NAVY, 800, 'end');
        rect(68, rowY + 20, 942, 20, '#e6eff0', 10);
        const barW = Math.max(14, Math.min(942, (942 * g.lost) / axis.max));
        rect(68, rowY + 20, barW, 20, `url(#${barGradId})`, 10);
        body += '</g>';
        rowY += 76;
      }
      if (positive.length > 5) {
        const restLost = positive.slice(5).reduce((n, g) => n + g.lost, 0);
        text(68, rowY + 4, `其余 ${positive.length - 5} 项合计失分 ${restLost} 分`, 23, '#5c788b', 500);
        rowY += 38;
      }
      // Axis ticks
      axis.ticks.forEach((tick, i) => {
        const tx = 68 + (942 * i) / (axis.ticks.length - 1);
        text(tx, rowY + 16, String(tick), 21, '#5d778a', 600, 'middle');
      });
      text(539, rowY + 46, '失分分值', 22, '#4c677a', 600, 'middle');
    }
    y += cardH + 24;
  }

  renderBarCard('考点失分', top, 'greenGrad', 'barGreen');
  renderBarCard('能力失分', abilities, 'blueGrad', 'barBlue');

  // 6. 错因失分 Radar Card
  const causeVals = CAUSE_LABELS.map((l) => causes.find((g) => g.name === l)?.lost ?? 0);
  const radarMax = Math.max(1, ...causeVals);
  const scaleMax = radarMax <= 6 ? 6 : Math.ceil(radarMax / 2) * 2;
  const radarCardH = 560;
  rect(36, y, 1008, radarCardH, '#ffffff', 20, '#d8e7ea', 1.5);
  rect(36, y, 1008, 62, 'url(#sageGrad)', 20);
  rect(36, y + 38, 1008, 24, 'url(#sageGrad)', 0);
  text(68, y + 43, '错因失分', 31, '#ffffff', 800);

  const cx = 540;
  const cy = y + 318;
  const maxR = 164;
  const pt = (i: number, r: number): [number, number] => [
    cx + r * Math.sin((i * Math.PI) / 3),
    cy - r * Math.cos((i * Math.PI) / 3),
  ];

  for (const frac of [0.25, 0.5, 0.75, 1]) {
    const pts = CAUSE_LABELS.map((_, i) => pt(i, maxR * frac).join(',')).join(' ');
    body += `<polygon points="${pts}" stroke="#bfd4c8" stroke-width="2" fill="none"/>`;
  }
  CAUSE_LABELS.forEach((_, i) => {
    const [x2, y2] = pt(i, maxR);
    body += `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="#d2e2d9" stroke-width="1.5"/>`;
  });
  if (causeVals.some((n) => n > 0)) {
    const dataPts = causeVals.map((n, i) => pt(i, (maxR * n) / scaleMax));
    body += `<polygon points="${dataPts.map((p) => p.join(',')).join(' ')}" stroke="#447f58" stroke-width="3.5" fill="#7cb17e73"/>`;
    dataPts.forEach((p, i) => {
      if (causeVals[i]! > 0) {
        body += `<circle cx="${p[0]}" cy="${p[1]}" r="6" fill="#2f745d" stroke="#ffffff" stroke-width="2"/>`;
      }
    });
  }
  CAUSE_LABELS.forEach((label, i) => {
    const val = causeVals[i]!;
    const [lx, ly] = pt(i, maxR + 46);
    const anchor: 'start' | 'middle' | 'end' =
      i === 0 || i === 3 ? 'middle' : i === 1 || i === 2 ? 'start' : 'end';
    const dx = i === 1 || i === 2 ? -12 : i === 4 || i === 5 ? 12 : 0;
    const itemIds = causes.find((g) => g.name === label)?.ids ?? [];
    link(itemIds);
    text(lx + dx, ly, `${label} ${val}`, 26, NAVY, 700, anchor);
    if (t.canShowShare && t.loss > 0 && val > 0) {
      text(lx + dx, ly + 30, `(占比≈${Math.round((val * 100) / t.loss)}%)`, 22, RED, 700, anchor);
    }
    body += '</g>';
  });
  y += radarCardH + 24;

  // 7. 错分总结 Card (3 clean bullets, zero disclaimers)
  const wrappedBullets = bullets.map((b) => wrapLines(b, 27, 910));
  const summaryLinesTotal = wrappedBullets.reduce((s, lines) => s + lines.length, 0);
  const sumCardH = 88 + summaryLinesTotal * 42 + wrappedBullets.length * 16;
  rect(36, y, 1008, sumCardH, '#ffffff', 20, '#d8e7ea', 1.5);
  rect(36, y, 1008, 62, 'url(#oliveGrad)', 20);
  rect(36, y + 38, 1008, 24, 'url(#oliveGrad)', 0);
  text(68, y + 43, '错分总结', 31, '#ffffff', 800);
  let by = y + 106;
  for (const lines of wrappedBullets) {
    body += `<circle cx="76" cy="${by - 9}" r="7" fill="#6b956f"/>`;
    lines.forEach((line, idx) => {
      text(100, by + idx * 42, line, 27, '#1e3f57', 600);
    });
    by += lines.length * 42 + 16;
  }
  y += sumCardH + 30;

  // 8. 重点突破方向 & 提分方案
  const plans = a.plans ?? [];
  if (plans.length) {
    // Section Pill: 重点突破方向
    rect(36, y, 320, 62, 'url(#pillGrad)', 31);
    text(72, y + 42, '重点突破方向', 30, '#ffffff', 800);
    y += 82;

    plans.slice(0, 3).forEach((p, i) => {
      const matchedIds = a.rows.filter((r) => p.problem.includes(r.id)).map((r) => r.id);
      const tagText = p.tag?.trim() || DEFAULT_PLAN_TAGS[i] || '重点突破';
      const probLines = wrapLines(p.problem, 25, 830);
      const methLines = wrapLines(p.method?.trim() || p.goal, 25, 830);
      const cardH = 122 + (probLines.length + methLines.length) * 38 + 26;

      link(matchedIds);
      rect(36, y, 1008, cardH, '#ffffff', 20, '#d8e7ea', 1.5);
      rect(64, y + 24, 62, 38, '#669b78', 19);
      text(95, y + 52, `0${i + 1}`, 24, '#ffffff', 800, 'middle');
      text(142, y + 53, p.task, 30, NAVY, 800);
      rect(64, y + 74, Math.min(340, 56 + tagText.length * 24), 34, '#6e9b84', 17);
      text(82, y + 99, `★ ${tagText}`, 21, '#ffffff', 700);

      let py = y + 140;
      rect(64, py - 24, 78, 32, '#3a6a84', 16);
      text(103, py, '问题', 20, '#ffffff', 800, 'middle');
      probLines.forEach((line, idx) => {
        text(158, py + idx * 38, line, 25, '#254358', 500);
      });
      py += probLines.length * 38 + 14;

      rect(64, py - 24, 78, 32, '#6d9878', 16);
      text(103, py, '方法', 20, '#ffffff', 800, 'middle');
      methLines.forEach((line, idx) => {
        text(158, py + idx * 38, line, 25, '#254358', 500);
      });
      body += '</g>';
      y += cardH + 18;
    });

    y += 12;
    // Section Pill: 提分方案
    rect(36, y, 240, 62, 'url(#pillGrad)', 31);
    text(72, y + 42, '提分方案', 30, '#ffffff', 800);
    y += 82;

    // Table header
    const tableStartY = y;
    const rowsData = plans.map((p) => {
      const taskLines = wrapLines(p.task, 24, 240);
      const goalLines = wrapLines(p.goal, 24, 490);
      const rowH = Math.max(76, Math.max(taskLines.length, goalLines.length) * 34 + 30);
      return { p, taskLines, goalLines, rowH };
    });
    const totalTableH = 62 + rowsData.reduce((s, r) => s + r.rowH, 0);
    rect(36, tableStartY, 1008, totalTableH, '#ffffff', 20, '#d8e7ea', 1.5);
    rect(36, tableStartY, 1008, 62, 'url(#blueGrad)', 20);
    rect(36, tableStartY + 38, 1008, 24, 'url(#blueGrad)', 0);
    text(66, tableStartY + 42, '训练任务', 26, '#ffffff', 800);
    text(340, tableStartY + 42, '训练目标（达成后的能力表现）', 26, '#ffffff', 800);
    text(945, tableStartY + 42, '预计可提分', 26, '#ffffff', 800, 'middle');

    let ty = tableStartY + 62;
    rowsData.forEach(({ p, taskLines, goalLines, rowH }, idx) => {
      if (idx > 0) {
        body += `<line x1="36" y1="${ty}" x2="1044" y2="${ty}" stroke="#e4eef0" stroke-width="1.5"/>`;
      }
      const taskStart = ty + (rowH - taskLines.length * 34) / 2 + 25;
      taskLines.forEach((line, li) => {
        text(66, taskStart + li * 34, line, 24, NAVY, 800);
      });
      const goalStart = ty + (rowH - goalLines.length * 34) / 2 + 25;
      goalLines.forEach((line, li) => {
        text(340, goalStart + li * 34, line, 24, '#244258', 500);
      });
      const gainText = formatGainBadge(p.gain);
      rect(856, ty + rowH / 2 - 22, 174, 44, '#e1f0e3', 22);
      text(943, ty + rowH / 2 + 8, gainText, 24, '#266d4e', 800, 'middle');
      ty += rowH;
    });
    y = tableStartY + totalTableH + 30;
  }

  y = Math.ceil(y + 84);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${y}" viewBox="0 0 1080 ${y}" font-family="PingFang SC, Microsoft YaHei, sans-serif">` +
    '<defs>' +
    '<linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#dcebe9"/><stop offset="40%" stop-color="#f6faf9"/><stop offset="100%" stop-color="#e3efe8"/></linearGradient>' +
    '<linearGradient id="heroGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#173a56"/><stop offset="100%" stop-color="#3a6982"/></linearGradient>' +
    `<linearGradient id="greenGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${GREEN}"/><stop offset="100%" stop-color="#9cc0a2"/></linearGradient>` +
    `<linearGradient id="blueGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${BLUE}"/><stop offset="100%" stop-color="#96bfd1"/></linearGradient>` +
    '<linearGradient id="sageGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#5d8b70"/><stop offset="100%" stop-color="#b5ccb9"/></linearGradient>' +
    '<linearGradient id="oliveGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#597e6f"/><stop offset="100%" stop-color="#b5c7be"/></linearGradient>' +
    '<linearGradient id="pillGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#255570"/><stop offset="100%" stop-color="#76a2b6"/></linearGradient>' +
    '<linearGradient id="barGreen" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#a6cfa4"/><stop offset="100%" stop-color="#32785f"/></linearGradient>' +
    '<linearGradient id="barBlue" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#9dc9dc"/><stop offset="100%" stop-color="#2a6686"/></linearGradient>' +
    '</defs>' +
    '<rect width="100%" height="100%" fill="url(#bgGrad)"/>' +
    body +
    `<path fill="#9bc0b3" opacity="0.7" d="M0 ${y - 46} q300 66 650 18 t430 10 V${y} H0Z"/>` +
    '</svg>'
  );
}

export function html(v: Version) {
  const a = v.a;
  const lossCount = a.rows.filter((r) => r.score !== null && r.max !== null && r.score < r.max).length;
  const typeOptions = [...new Set(a.rows.map((r) => r.type).filter(Boolean))];
  const { mainTitle } = parseReportHeader(v);

  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;;style-src &apos;unsafe-inline&apos;;script-src &apos;unsafe-inline&apos;">' +
    `<title>${e(mainTitle)} | 学情报告</title>` +
    '<style>' +
    'body{margin:0;background:#ebf2f2;color:#173751;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}' +
    'main{max-width:1120px;margin:0 auto;padding:20px}' +
    '.q-section{background:#fff;border-radius:16px;border:1px solid #d9e6e8;box-shadow:0 4px 12px #1639510d;overflow:hidden;margin-top:16px}' +
    '.q-section>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;cursor:pointer;font-weight:800;font-size:16px;color:#173751;background:#f7fbfa;user-select:none}' +
    '.q-section>summary::-webkit-details-marker{display:none}' +
    '.q-section-left{display:flex;align-items:center;gap:10px}' +
    '.q-section-meta{font-size:13px;font-weight:600;color:#4f6b7d;background:#e8f2f0;padding:2px 10px;border-radius:999px}' +
    '.q-section-toggle{font-size:13px;font-weight:700;color:#2c6584}' +
    '.q-section[open] .q-section-toggle::before{content:"收起明细 ▴"}' +
    '.q-section:not([open]) .q-section-toggle::before{content:"展开查看 ▾"}' +
    '.q-section-body{padding:14px 18px 18px;border-top:1px solid #e6eff0}' +
    '.q-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px}' +
    '.q-toolbar select,.q-toolbar button{padding:6px 12px;border:1px solid #c3d9dc;background:#fff;border-radius:8px;color:#1f5d4e;font-size:13.5px;font-weight:600;cursor:pointer}' +
    '.q-toolbar button:hover,.q-toolbar select:hover{background:#eef6f4}' +
    '.q-item{background:#f9fcfb;border:1px solid #e3eeef;border-radius:12px;padding:10px 14px;margin-bottom:10px;overflow-wrap:anywhere}' +
    '.q-item summary{cursor:pointer;font-weight:700;color:#173751;display:flex;align-items:center;justify-content:space-between;gap:10px}' +
    '.q-score{font-size:13px;font-weight:800;padding:2px 10px;border-radius:999px;background:#e3f1e5;color:#256b4d;flex:none}' +
    '.q-score.lost{background:#f9e7e4;color:#b24334}' +
    '.q-item p{margin:8px 0 0;font-size:14px;color:#28465b;line-height:1.55}' +
    '.q-item p b{color:#173751;margin-right:6px}' +
    '@media(max-width:760px){main{padding:10px}}' +
    dashboardStyle +
    '</style><main>' +
    '<section>' +
    dashboard(v) +
    '</section>' +
    '<details class="q-section" id="q-diagnosis">' +
    '<summary><span class="q-section-left"><span>逐题诊断</span><span class="q-section-meta">共 ' +
    a.rows.length +
    ' 题' +
    (lossCount ? ' · 失分 ' + lossCount + ' 题' : '') +
    '</span></span><span class="q-section-toggle"></span></summary>' +
    '<div class="q-section-body">' +
    '<div class="q-toolbar">' +
    '<select id="q-type-filter"><option value="">全部题型</option>' +
    typeOptions.map((k) => '<option>' + e(k) + '</option>').join('') +
    '</select>' +
    '<button type="button" id="q-btn-loss">失分题</button>' +
    '<button type="button" id="q-btn-all">全部题目</button>' +
    '<button type="button" id="q-btn-toggle">全部展开 / 收起</button>' +
    '</div>' +
    a.rows
      .map((r) => {
        const isLost = r.score !== null && r.max !== null && r.score < r.max;
        const fields = [
          ['学生作答', r.answer],
          ['参考答案与要点', r.key],
          ['得分分析', r.why],
          ['改进方法', r.method],
          ...(r.knowledgeNote ? [['知识点讲解', r.knowledgeNote]] : []),
        ].filter(([, val]) => Boolean(String(val ?? '').trim()));
        return (
          '<details class="q-item" data-id="' +
          e(r.id) +
          '" data-type="' +
          e(r.type) +
          '" data-loss="' +
          Number(isLost) +
          '"><summary><span>第 ' +
          e(r.id) +
          ' 题' +
          (r.topic ? ' · ' + e(r.topic) : '') +
          '</span><span class="q-score' +
          (isLost ? ' lost' : '') +
          '">' +
          e(r.score ?? '—') +
          ' / ' +
          e(r.max ?? '—') +
          '</span></summary>' +
          fields.map(([k, val]) => '<p><b>' + k + '</b>' + e(val) + '</p>').join('') +
          '</details>'
        );
      })
      .join('') +
    '</div></details></main>' +
    '<script>' +
    'const sec=document.getElementById("q-diagnosis"),rows=[...document.querySelectorAll(".q-item")],sel=document.getElementById("q-type-filter");' +
    'function filter(f){rows.forEach(r=>r.hidden=!f(r.dataset))}' +
    'sel.onchange=()=>filter(d=>!sel.value||d.type===sel.value);' +
    'document.getElementById("q-btn-loss").onclick=()=>filter(d=>d.loss==="1");' +
    'document.getElementById("q-btn-all").onclick=()=>{sel.value="";filter(()=>true)};' +
    'document.getElementById("q-btn-toggle").onclick=()=>{const open=rows.some(r=>!r.hidden&&!r.open);rows.forEach(r=>r.open=open)};' +
    'document.querySelectorAll("[data-ids]").forEach(g=>g.onclick=()=>{const ids=JSON.parse(g.dataset.ids);if(ids.length){sec.open=true;filter(d=>ids.includes(d.id));sec.scrollIntoView({behavior:"smooth"})}});' +
    '</script></html>'
  );
}

export async function png(v: Version) {
  const image = new Image(),
    url = URL.createObjectURL(new Blob([poster(v)], { type: 'image/svg+xml' }));
  try {
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    if (image.height > 30000) throw Error('长图超限，请精简分析内容后重试');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(Error('长图生成失败')))),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
