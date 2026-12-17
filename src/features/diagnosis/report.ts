import { dashboard, dashboardStyle } from './overview.ts';
import { esc as e, totals, groups, pct, type Version } from './analysis.ts';
const navy = '#153451',
  green = '#23765e',
  blue = '#25678e';
const labels = ['知识薄弱', '审题困难', '思维卡顿', '表达不规范', '答题技巧', '时间问题'];
export function poster(v: Version) {
  const a = v.a,
    t = totals(a),
    special = v.template === '失分分析与提分方案';
  let y = 0,
    body = '';
  const block = (x: number, top: number, w: number, h: number, color: string, r = 22) => {
    body +=
      '<rect x="' +
      x +
      '" y="' +
      top +
      '" width="' +
      w +
      '" height="' +
      h +
      '" rx="' +
      r +
      '" fill="' +
      color +
      '"/>';
  };
  function text(x: number, top: number, value: string, size = 38, color = navy, weight = 500) {
    body +=
      '<text x="' +
      x +
      '" y="' +
      top +
      '" font-size="' +
      size +
      '" fill="' +
      color +
      '" font-weight="' +
      weight +
      '">' +
      e(value) +
      '</text>';
  }
  function para(value: string, size = 40, color = navy, weight = 500, x = 60, width = 960) {
    const lines: string[] = [];
    let line = '',
      len = 0;
    for (const c of value) {
      const n = /[ -~]/.test(c) ? 0.6 : 1;
      if (len + n > width / size || c === '\n') {
        lines.push(line);
        line = '';
        len = 0;
      }
      if (c !== '\n') {
        line += c;
        len += n;
      }
    }
    if (line) lines.push(line);
    for (const l of lines) {
      y += size * 1.42;
      text(x, y, l, size, color, weight);
    }
  }
  function title(name: string, color = green) {
    y += 42;
    block(36, y, 1008, 80, color);
    text(63, y + 55, name, 42, 'white', 700);
    y += 99;
  }
  function link(ids: string[]) {
    body += '<g data-ids="' + e(JSON.stringify(ids)) + '">';
  }
  const share = (lost: number) =>
    t.canShowShare && t.loss ? '（占比≈' + Math.round((lost * 100) / t.loss) + '%）' : '';
  const headerH = 156 + Math.max(0, Math.ceil(v.title.length / 22) - 1) * 56;
  block(0, 0, 1080, headerH, navy, 0);
  block(47, 39, 10, 80, '#b1d994', 5);
  for (let pos = 0; pos < v.title.length; pos += 22)
    text(81, 74 + (pos / 22) * 56, v.title.slice(pos, pos + 22), 42, 'white', 700);
  text(81, headerH - 32, '学情报告   /   ' + v.template + '   ·   ' + v.date.slice(0, 10), 30, '#c6e2e2');
  y = headerH + 20;
  para(t.unresolved ? '存在待核对事项，请先核实卷面和判分' : a.headline || '本次学习表现', 46, navy, 800);
  title('数据快览', blue);
  para('成绩  ' + t.score + '     阶段目标  ' + (v.target || '待设定'), 42, green, 700);
  para('已判得分率 ' + t.rate + '    覆盖率 ' + t.coverage);
  para(
    groups(a, 'type')
      .map((g) => g.name + ' ' + g.got + '/' + g.max)
      .join('   '),
  );
  if (t.diff || !t.full || t.base !== t.full)
    para('卷首 ' + (a.reported ?? '未知') + ' · 逐题 ' + t.sum + '/' + t.base + ' · 待核对', 40, '#a3412b');
  para(t.unresolved ? '下列统计仅包含暂可计分的题目，AI 判卷仍需老师核对。' : a.summary);
  const ai = a.rows.filter((r) => r.source.includes('AI'));
  if (ai.length) para('AI 判卷涉及 ' + ai.map((r) => r.id).join('、'), 34, blue);
  const top = groups(a, 'topic'),
    abilities = groups(a, 'ability'),
    causes = groups(a, 'cause');
  const peak = Math.max(1, ...top.concat(abilities).map((g) => g.lost));
  function bars(name: string, items: typeof top, color: string) {
    title(name, color);
    const positive = items.filter((g) => g.lost > 0);
    if (!positive.length) para(t.base ? '已判部分未失分' : '暂无判分依据');
    for (const g of positive.slice(0, 5)) {
      link(g.ids);
      para(g.name + '   ' + g.lost + ' 分' + share(g.lost), 40, navy, 600);
      y += 14;
      block(60, y, 950, 22, '#dde9ec');
      block(60, y, (950 * g.lost) / peak, 22, color);
      y += 35;
      body += '</g>';
    }
    if (positive.length > 5)
      para('其余项目失分 ' + positive.slice(5).reduce((n, g) => n + g.lost, 0) + ' 分', 36);
  }
  if (!special) {
    const bins = [0, 0, 0, 0];
    for (const g of top.filter((g) => g.name !== '待归类')) {
      const rate = g.got / g.max;
      const index = rate >= 0.85 ? 0 : rate >= 0.7 ? 1 : rate >= 0.6 ? 2 : 3;
      bins[index] = bins[index]! + g.max;
    }
    const weight = bins.reduce((x, y) => x + y, 0);
    if (weight) {
      title('考点表现 · 按已归类分值加权');
      let start = 60;
      bins.forEach((w, i) => {
        const width = (950 * w) / weight;
        if (width) block(start, y, width, 26, ['#247a68', '#5c91b4', '#dba149', '#bf674c'][i]!, 2);
        start += width;
      });
      y += 32;
      para(bins.map((w, i) => ['优秀', '良好', '中等', '薄弱'][i] + ' ' + pct(w, weight)).join('  '), 36);
    }
    title('题型与考点表现');
    for (const g of top) {
      link(g.ids);
      para(
        g.name + '   ' + g.got + '/' + g.max + '   ' + pct(g.got, g.max),
        40,
        g.got / g.max < 0.6 ? '#a3412b' : navy,
      );
      body += '</g>';
    }
  }
  bars('考点失分', top, green);
  bars('能力失分', abilities, blue);
  title('错因失分');
  const vals = labels.map((l) => causes.find((g) => g.name === l)?.lost ?? 0);
  if (vals.filter(Boolean).length >= 3) {
    const point = (i: number, r: number): [number, number] => [
      540 + r * Math.sin((i * Math.PI) / 3),
      y + 320 - r * Math.cos((i * Math.PI) / 3),
    ];
    for (const r of [55, 110, 165, 220, 0]) {
      const pts = vals.map((n, i) => point(i, r || (220 * n) / Math.max(...vals)).join(',')).join(' ');
      body +=
        '<polygon points="' +
        pts +
        '" stroke="' +
        (r ? '#b8cfc7' : green) +
        '" stroke-width="3" fill="' +
        (r ? 'none' : '#85bc9477') +
        '"/>';
    }
    labels.forEach((l, i) => {
      const [x, h] = point(i, 282);
      link(causes.find((g) => g.name === l)?.ids ?? []);
      text(x - 95, h + 10, l + ' ' + vals[i], 32, navy, 600);
      body += '</g>';
    });
    y += 650;
  }
  for (const g of causes.filter((g) => g.lost)) {
    link(g.ids);
    para(g.name + '   ' + g.lost + ' 分' + share(g.lost));
    body += '</g>';
  }
  para(
    !t.canShowShare
      ? t.loss
        ? '存在待核对分差或冲突，暂停占比与提分估算'
        : '已判部分无失分或暂无判分依据'
      : '占比按已判题总失分 ' + t.loss + ' 分计算（覆盖率 ' + t.coverage + '）',
    34,
    blue,
  );
  if (t.loss) title('错分总结', blue);
  [top, abilities, causes].forEach((gs, i) => {
    const g = gs[0];
    if (g?.lost) para(['考点', '能力', '错因'][i] + ' · ' + g.name + '，涉及 ' + g.ids.join('、') + '。');
  });
  if (t.loss && t.canShowShare && a.plans.length) {
    title('重点突破方向');
    a.plans.slice(0, 3).forEach((p, i) => {
      link(a.rows.filter((r) => p.problem.includes(r.id)).map((r) => r.id));
      para('0' + (i + 1) + '   ' + p.task, 42, green, 700);
      para(p.problem);
      para(p.goal, 40, blue);
      y += 15;
      body += '</g>';
    });
    title('提分方案', blue);
    for (const p of a.plans) {
      para(p.task + '   ·   ' + (!t.canShowShare ? '待评估' : p.gain || '待评估'), 42, green, 700);
      para(p.goal);
    }
    para('预计提分仅供参考，各项不可直接相加。', 34, blue);
  }
  if (t.warnings.length) para('另有 ' + t.warnings.length + ' 项待核对，请查阅分析日志。', 34, '#a3412b');
  y = Math.ceil(y + 120);
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="' +
    y +
    '" viewBox="0 0 1080 ' +
    y +
    '" font-family="PingFang SC, Microsoft YaHei, sans-serif"><rect width="100%" height="100%" fill="#f7faf9"/>' +
    body +
    '<path fill="#94bfaf" d="M0 ' +
    (y - 60) +
    ' q300 80 650 25 t430 10 V' +
    y +
    ' H0Z"/></svg>'
  );
}
export function html(v: Version) {
  const a = v.a,
    t = totals(a);
  const special = v.template === '失分分析与提分方案';
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;;style-src &apos;unsafe-inline&apos;;script-src &apos;unsafe-inline&apos;"><title>' +
    e(v.title) +
    '</title><style>body{margin:auto;max-width:1320px;background:#edf3f4;color:#153451;font:16px/1.65 system-ui}main{display:grid;grid-template-columns:1fr 1fr;gap:24px;padding:20px}svg{width:100%;height:auto}[data-ids]{cursor:pointer}[data-ids]:hover{opacity:.65}nav,details,aside{background:white;border-radius:14px;padding:16px;margin-bottom:12px;overflow-wrap:anywhere}nav{position:sticky;top:0}summary{cursor:pointer;font-weight:700}button,select{margin:4px;padding:7px;border:1px solid #bdd4d4;background:white;border-radius:7px;color:#206755}button{cursor:pointer}section{min-width:0}@media(max-width:760px){main{display:block;padding:8px}}' +
    dashboardStyle +
    (special ? 'main{display:block}' : '') +
    '</style><main><section>' +
    (special ? dashboard(v) : poster(v)) +
    '</section><section><nav><b>逐题诊断</b> · 点击图表筛选<br><select><option value="">全部题目</option>' +
    [...new Set(a.rows.flatMap((r) => [r.type, r.source]))]
      .filter(Boolean)
      .map((k) => '<option>' + e(k) + '</option>')
      .join('') +
    '</select><button>失分题</button><button>待核对</button><button>重置</button><button>展开 / 收起</button></nav>' +
    (t.warnings.length ? '<aside>' + t.warnings.map(e).join('<br>') + '</aside>' : '') +
    a.rows
      .map(
        (r) =>
          '<details data-id="' +
          e(r.id) +
          '" data-tags="' +
          e(JSON.stringify([r.type, r.source])) +
          '" data-loss="' +
          Number(r.score !== null && r.max !== null && r.score < r.max) +
          '" data-check="' +
          Number(!!r.issue) +
          '"><summary>' +
          e(r.id + ' · ' + r.topic + '　' + (r.score ?? '待核对') + ' / ' + (r.max ?? '—')) +
          '</summary>' +
          [
            ['来源页', r.pages],
            ['作答', r.answer],
            ['答案与要点', r.key],
            ['卷面标记（识别）', r.mark],
            ['判分', r.source],
            ['依据', r.why],
            ['疑点', r.issue],
            ['方法', r.method],
            ...(r.knowledgeNote ? [['知识点讲解', r.knowledgeNote]] : []),
          ]
            .map(([k, x]) => '<p><b>' + k + '</b>　' + e(x) + '</p>')
            .join('') +
          '</details>',
      )
      .join('') +
    '</section></main><script>const rows=[...document.querySelectorAll("details")],sel=document.querySelector("select"),buttons=document.querySelectorAll("nav button");function filter(f){rows.forEach(r=>r.hidden=!f(r.dataset))}sel.onchange=()=>filter(d=>!sel.value||JSON.parse(d.tags).includes(sel.value));buttons[0].onclick=()=>filter(d=>d.loss==="1");buttons[1].onclick=()=>filter(d=>d.check==="1");buttons[2].onclick=()=>{sel.value="";filter(()=>true)};buttons[3].onclick=()=>{const open=rows.some(r=>!r.hidden&&!r.open);rows.forEach(r=>r.open=open)};document.querySelectorAll("[data-ids]").forEach(g=>g.onclick=()=>{const ids=JSON.parse(g.dataset.ids);if(ids.length){filter(d=>ids.includes(d.id));document.querySelector("nav").scrollIntoView()}})</script></html>'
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
