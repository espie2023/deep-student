import { esc, groups, totals, type Version } from './analysis.ts';

// Self-contained desktop dashboard. Every filter points back to scored rows.
export const dashboardStyle = `
.overview{background:linear-gradient(140deg,#dce9ed,#fafafa 30%,#e6f0e9);padding:22px;border-radius:18px;margin-bottom:20px}
.overview header,.overview .pair,.overview .three{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
.overview header{grid-template-columns:1.65fr 1fr}
.overview .three{grid-template-columns:repeat(3,1fr)}
.overview article{background:#ffffffeb;box-shadow:0 3px 8px #16395114;border:1px solid #ffffff96;border-radius:16px;padding:18px;min-width:0;overflow-wrap:anywhere}
.overview .hero{background:linear-gradient(125deg,#153451,#386279);color:white;border-radius:18px 18px 60px 18px;padding:25px}
.overview .hero b{display:block;font-size:24px;padding-left:15px;border-left:6px solid #a6ce98}
.overview h2{font-size:23px;margin:14px 0 0;line-height:1.35}
.overview strong{display:block;color:#256854;font-size:30px}
.overview h3{background:linear-gradient(105deg,#327660,#8baa85);color:white;border-radius:13px 13px 0 0;margin:-18px -18px 16px;padding:9px 18px;font-size:18px}
.overview article:nth-child(2) h3{background:linear-gradient(105deg,#2a6584,#81a8b6)}
.overview [data-ids]{cursor:pointer}
.overview [data-ids]:hover{background:#e6f2ef}
.overview .bar{display:grid;grid-template-columns:1.3fr 1fr 48px;align-items:center;gap:8px;padding:5px 0;font-size:14px}
.overview i{display:block;background:linear-gradient(90deg,#b6d2b4,#337861);height:15px;border-radius:12px}
.overview .pair article:nth-child(2) i{background:linear-gradient(90deg,#a3cede,#2a6584)}
.overview small{color:#ad4133;font-size:13px}
.overview table{width:100%;border-collapse:collapse;background:white}
.overview td,.overview th{padding:10px;text-align:left;border-bottom:1px solid #e2ebec;overflow-wrap:anywhere}
.overview th{background:#306580;color:white}
.overview td:last-child{color:#24634e;font-weight:bold}
.overview .radar{max-height:240px}
@media(max-width:880px){.overview header,.overview .pair,.overview .three{grid-template-columns:1fr}.overview{padding:9px}.overview .bar{grid-template-columns:1.5fr 1fr 36px}}
`;
export function dashboard(v: Version) {
  const a = v.a,
    t = totals(a);
  const types = groups(a, 'type');
  const topics = groups(a, 'topic'),
    abilities = groups(a, 'ability'),
    causes = groups(a, 'cause');
  const peak = Math.max(1, ...topics.concat(abilities).map((g) => g.lost));
  const ids = (items: string[]) => 'data-ids="' + esc(JSON.stringify(items)) + '"';
  const share = (n: number) =>
    !t.canShowShare || !t.loss ? '' : '<small>（占比≈' + Math.round((n * 100) / t.loss) + '%）</small>';
  function bars(items: typeof topics) {
    const lost = items.filter((g) => g.lost);
    return (
      lost
        .slice(0, 5)
        .map(
          (g) =>
            '<div class="bar" ' +
            ids(g.ids) +
            '><span>' +
            esc(g.name) +
            share(g.lost) +
            '</span><i style="width:' +
            (100 * g.lost) / peak +
            '%"></i><b>' +
            g.lost +
            ' 分</b></div>',
        )
        .join('') +
        (lost.length > 5 ? '其他 ' + lost.slice(5).reduce((n, g) => n + g.lost, 0) + ' 分' : '') ||
      '暂无失分记录'
    );
  }
  const names = ['知识薄弱', '审题困难', '思维卡顿', '表达不规范', '答题技巧', '时间问题'];
  const values = names.map((k) => causes.find((g) => g.name === k)?.lost ?? 0);
  const pt = (i: number, r: number) =>
    [220 + Math.sin((i * Math.PI) / 3) * r, 132 - Math.cos((i * Math.PI) / 3) * r] as const;
  const radar =
    values.filter(Boolean).length < 3
      ? ''
      : '<svg class="radar" viewBox="0 0 440 264">' +
        [24, 48, 72, 96, 0]
          .map(
            (r) =>
              '<polygon fill="' +
              (r ? 'none' : '#76ad7488') +
              '" stroke="#8bb09c" points="' +
              values.map((n, i) => pt(i, r || (96 * n) / Math.max(...values)).join(',')).join(' ') +
              '"/>',
          )
          .join('') +
        names
          .map((name, i) => {
            const [x, y] = pt(i, 119);
            return (
              '<text ' +
              ids(causes.find((g) => g.name === name)?.ids ?? []) +
              ' x="' +
              x +
              '" y="' +
              (y + 5) +
              '" text-anchor="middle" font-size="15">' +
              name +
              ' ' +
              values[i] +
              '</text>'
            );
          })
          .join('') +
        '</svg>';
  const plans = t.loss && t.canShowShare ? a.plans : [];
  return (
    '<div class="overview"><header><div class="hero"><b>' +
    esc(v.title) +
    ' · 学情报告</b><h2>' +
    esc(t.unresolved ? '存在待核对事项，请先核实卷面和判分' : a.headline) +
    '</h2></div><article><b>数据快览</b><br>满分 ' +
    (t.full ?? '未知') +
    '　已判得分率 ' +
    t.rate +
    '<br>覆盖率 ' +
    t.coverage +
    '<br>' +
    types.map((g) => esc(g.name) + ' ' + g.got + '/' + g.max).join('　') +
    '</article></header>' +
    '<div class="three"><article>本次成绩<strong>' +
    esc(t.score) +
    '</strong></article><article>阶段目标<strong>' +
    esc(v.target || '待设定') +
    '</strong></article><article><b>总体判断</b><br>' +
    esc(t.unresolved ? '下列统计仅包含暂可计分的题目，AI 判卷仍需老师核对。' : a.summary) +
    '</article></div>' +
    '<div class="pair"><article><h3>考点失分</h3>' +
    bars(topics) +
    '</article><article><h3>能力失分</h3>' +
    bars(abilities) +
    '</article><article><h3>错因失分</h3>' +
    radar +
    causes
      .filter((g) => g.lost)
      .map((g) => '<div ' + ids(g.ids) + '>' + esc(g.name) + ' ' + g.lost + ' 分' + share(g.lost) + '</div>')
      .join('') +
    '</article><article><h3>错分总结</h3>' +
    [topics, abilities, causes]
      .map((items, i) =>
        items[0]?.lost
          ? '<p>' +
            ['考点', '能力', '错因'][i] +
            ' · ' +
            esc(items[0].name) +
            '，涉及 ' +
            esc(items[0].ids.join('、')) +
            '。</p>'
          : '',
      )
      .join('') +
    (!t.canShowShare
      ? t.loss
        ? '存在待核对分差或冲突，请核实后再评估占比。'
        : '暂无失分数据。'
      : '占比按已判失分 ' + t.loss + ' 分计算（覆盖率 ' + t.coverage + '）。') +
    '<br>AI 判卷涉及 ' +
    esc(
      a.rows
        .filter((r) => r.source.includes('AI'))
        .map((r) => r.id)
        .join('、') || '无',
    ) +
    '</article></div>' +
    (plans.length
      ? '<h2>重点突破方向</h2><div class="three">' +
        plans
          .slice(0, 3)
          .map(
            (p, i) =>
              '<article ' +
              ids(a.rows.filter((r) => p.problem.includes(r.id)).map((r) => r.id)) +
              '><h3>0' +
              (i + 1) +
              '　' +
              esc(p.task) +
              '</h3><b>问题</b>　' +
              esc(p.problem) +
              '<p><b>方法</b>　' +
              esc(p.goal) +
              '</p></article>',
          )
          .join('') +
        '</div><h2>提分方案</h2><table><tr><th>训练任务</th><th>训练目标</th><th>预计可提分</th></tr>' +
        plans
          .map(
            (p) =>
              '<tr><td>' +
              esc(p.task) +
              '</td><td>' +
              esc(p.goal) +
              '</td><td>' +
              esc(!t.canShowShare ? '待评估' : p.gain || '待评估') +
              '</td></tr>',
          )
          .join('') +
        '</table>提分区间仅供参考，不可直接相加。'
      : '') +
    '</div>'
  );
}
