'use strict';
/* Token Radar dashboard: renders window.RADAR (written by main.ts from the sealed
   snapshot), recomputes the model in the page, and backtests it leave-one-out.
   No network: every figure comes from data.js beside this page. */
const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const money = (n) => {
  if (n === null || n === undefined) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
};
const moneyFull = (n) => '$' + Math.round(n).toLocaleString('en-US');
const pctFmt = (v) => (v === null || v === undefined ? '<span class="dim">n/a</span>' : `<span class="${v >= 0 ? 'pos' : 'neg'}">${v > 0 ? '+' : ''}${v.toFixed(1)}%</span>`);
const ageFmt = (d) => (d === null || d === undefined ? '<span class="dim">unknown</span>' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd');
const tierBadge = (t) => `<span class="tier tier-${t}">${t}</span>`;

/* ---------- model replication (same formulas as lib/model.ts) ---------- */
function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
function percentile(v, q) {
  const s = [...v].sort((a, b) => a - b);
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}
const geomean = (v) => Math.exp(v.reduce((s, x) => s + Math.log(x), 0) / v.length);
const round4 = (n) => Math.round(n * 1e4) / 1e4;

function fitScaleJS(priced, m) {
  const b = m.alpha - 1;
  const lt = (p) => Math.log(p.tvl_usd);
  const lr = (p) => Math.log(p.mcap_usd / p.tvl_usd);
  const ltRef = median(priced.map(lt));
  const intercept = median(priced.map((p) => lr(p) - b * (lt(p) - ltRef)));
  const byCat = new Map();
  for (const p of priced) {
    const r = lr(p) - (intercept + b * (lt(p) - ltRef));
    if (!byCat.has(p.category)) byCat.set(p.category, []);
    byCat.get(p.category).push(r);
  }
  const offsetOf = (rs) => (rs.length === 0 ? 0 : clamp(median(rs) * (rs.length / (rs.length + m.offset_k)), -m.offset_cap, m.offset_cap));
  const trainRes = priced.map((p) => lr(p) - (intercept + b * (lt(p) - ltRef) + offsetOf(byCat.get(p.category))));
  const bandLo = percentile(trainRes, m.band_lo_q);
  const bandHi = percentile(trainRes, m.band_hi_q);
  const categories = {};
  for (const [cat, rs] of byCat) {
    const off = offsetOf(rs);
    const centred = rs.map((r) => r - off);
    const w = rs.length / (rs.length + m.band_k);
    categories[cat] = {
      n: rs.length, offset: round4(off),
      band_lo: round4(bandLo * (1 - w) + percentile(centred, m.band_lo_q) * w),
      band_hi: round4(bandHi * (1 - w) + percentile(centred, m.band_hi_q) * w),
    };
  }
  return { lt_ref: round4(ltRef), base_multiple: round4(Math.exp(intercept)), band_lo: round4(bandLo), band_hi: round4(bandHi), categories };
}

function scoreJS(tvl, category, change7d, ageDays, fit, m) {
  const cat = category ? fit.categories[category] : undefined;
  const gm = 1 + (clamp(change7d ?? 0, m.growth_floor, m.growth_cap) / 100) * m.growth_weight;
  const mm = Math.pow(Math.log((ageDays ?? m.unknown_age_days) + 30) / Math.log(m.maturity_ref_days + 30), m.maturity_exp);
  const multiple = fit.base_multiple * Math.exp((m.alpha - 1) * (Math.log(Math.max(tvl, 1)) - fit.lt_ref)) * Math.exp(cat ? cat.offset : 0);
  return { value: tvl * multiple * gm * mm, multiple, gm, mm, cat };
}

function avgRanks(v) {
  const order = v.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x);
  const r = new Array(v.length);
  let at = 0;
  while (at < order.length) {
    let end = at;
    while (end + 1 < order.length && order[end + 1].x === order[at].x) end++;
    const mean = (at + end) / 2;
    for (let j = at; j <= end; j++) r[order[j].i] = mean;
    at = end + 1;
  }
  return r;
}
function spearman(a, b) {
  const ra = avgRanks(a), rb = avgRanks(b), n = a.length;
  const ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; }
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}
function kendall(a, b) {
  let c = 0, d = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    const s = (a[i] - a[j]) * (b[i] - b[j]);
    if (s > 0) c++; else if (s < 0) d++;
  }
  return (c - d) / ((a.length * (a.length - 1)) / 2);
}
function summarize(pred, actual, bands) {
  const apes = pred.map((v, i) => Math.abs(v - actual[i]) / actual[i]);
  const les = pred.map((v, i) => Math.abs(Math.log(v / actual[i])));
  const covered = bands.filter(([lo, hi], i) => lo <= actual[i] && actual[i] <= hi).length;
  return {
    n: actual.length,
    spearman: round4(spearman(pred, actual)),
    kendall: round4(kendall(pred, actual)),
    median_ape: round4(median(apes)),
    mean_log_error: round4(les.reduce((s, x) => s + x, 0) / les.length),
    band_coverage: round4(covered / actual.length),
    band_median_width: round4(median(bands.map(([lo, hi]) => hi / Math.max(lo, 1)))),
  };
}
function looRadar4(m) {
  const priced = D.priced;
  const pred = [], bands = [];
  for (const p of priced) {
    const fit = fitScaleJS(priced.filter((q) => q.slug !== p.slug), m);
    const s = scoreJS(p.tvl_usd, p.category, p.change_7d, p.age_days, fit, m);
    const v = Math.max(1, s.value);
    pred.push(v);
    bands.push([v * Math.exp(s.cat ? s.cat.band_lo : fit.band_lo), v * Math.exp(s.cat ? s.cat.band_hi : fit.band_hi)]);
  }
  return summarize(pred, priced.map((p) => p.mcap_usd), bands);
}
function looRadar3() {
  const priced = D.priced;
  const shrink = (own, n, t, k) => Math.exp((n * Math.log(own) + k * Math.log(t)) / (n + k));
  const pred = [], bands = [];
  for (const p of priced) {
    const others = priced.filter((q) => q.category === p.category && q.slug !== p.slug).map((q) => q.mcap_usd / q.tvl_usd);
    const glob = priced.filter((q) => q.slug !== p.slug).map((q) => q.mcap_usd / q.tvl_usd);
    const gg = geomean(glob);
    const mult = others.length === 0 ? clamp(gg, 0.05, 1.5) : clamp(shrink(geomean(others), others.length, gg, 5), 0.05, 1.5);
    const gm = 1 + (clamp(p.change_7d ?? 0, -60, 120) / 100) * 0.5;
    const mm = 0.6 + (clamp(p.age_days ?? 365, 0, 1095) / 1095) * 0.4;
    pred.push(p.tvl_usd * mult * gm * mm);
    const loM = others.length === 0 ? clamp(percentile(glob, 0.1), 0.01, 1.5) : clamp(shrink(percentile(others, 0.1), others.length, percentile(glob, 0.1), 5), 0.01, 1.5);
    const hiM = others.length === 0 ? clamp(percentile(glob, 0.9), loM, 3) : clamp(shrink(percentile(others, 0.9), others.length, percentile(glob, 0.9), 5), loM, 3);
    bands.push([p.tvl_usd * loM * gm * mm, p.tvl_usd * hiM * gm * mm]);
  }
  return summarize(pred, priced.map((p) => p.mcap_usd), bands);
}

/* ---------- state ---------- */
const state = { view: 'board', tier: 'all', cat: 'all', q: '', sort: 'rank', selected: null };
const sandbox = { on: false, params: { ...D.model }, ranks: new Map(), spearman: null };
const logMin = Math.log(Math.min(...D.rows.map((r) => r.implied_low_usd)));
const logMax = Math.log(Math.max(...D.rows.map((r) => r.implied_high_usd)));
const bandPos = (v) => ((Math.log(Math.max(v, 1)) - logMin) / (logMax - logMin)) * 100;

/* ---------- header + accounting ---------- */
function renderHeader() {
  $('modelBadge').textContent = D.model_version;
  $('snapshotNote').textContent = `Snapshot ${D.as_of} · ${D.source.replace(/^DefiLlama /, 'DefiLlama ')} · floor ${money(D.floor_usd)}`;
  const c = D.counts;
  $('accounting').innerHTML = `
    <div class="acct"><div class="n">${c.protocols}</div><div class="l">Protocols accounted</div><div class="s">every snapshot row, exactly once</div></div>
    <div class="acct ranked"><div class="n">${c.ranked}</div><div class="l">Ranked pre-token</div><div class="s">${c.watchlist} watchlist · ${c.early} early · ${c.adjacent} adjacent</div></div>
    <div class="acct live"><div class="n">${c.live}</div><div class="l">Live tokens</div><div class="s">${c.live_priced} priced: the model's fit set</div></div>
    <div class="acct aside"><div class="n">${c.set_aside}</div><div class="l">Set aside</div><div class="s">products of tokens that trade</div></div>
    <div class="acct"><div class="n">${c.ranked_watchlist_violations}</div><div class="l">Ranked violations</div><div class="s">ranked rows failing watchlist tests</div></div>`;
}

/* ---------- board ---------- */
function filteredRows() {
  const q = state.q.trim().toLowerCase();
  let rows = D.rows.filter((r) =>
    (state.tier === 'all' || r.tier === state.tier) &&
    (state.cat === 'all' || r.category === state.cat) &&
    (q === '' || `${r.name} ${r.slug} ${r.category ?? ''} ${r.chains.join(' ')}`.toLowerCase().includes(q)));
  const key = {
    rank: (r) => r.rank,
    implied: (r) => -r.implied_value_usd,
    tvl: (r) => -r.tvl_usd,
    growth: (r) => -(r.change_7d ?? -Infinity),
    age: (r) => -(r.age_days ?? -1),
    multiple: (r) => -r.multiple,
  }[state.sort];
  rows = [...rows].sort((a, b) => key(a) - key(b) || a.rank - b.rank);
  return rows;
}
function renderBoard() {
  const rows = filteredRows();
  const covered = D.rows.filter((r) => r.tier === 'watchlist').length;
  $('boardNote').innerHTML = `Showing <strong>${rows.length}</strong> of ${D.rows.length} ranked protocols · watchlist coverage <strong>${covered}/${D.counts.watchlist}</strong> · sorted by ${esc(state.sort)}${sandbox.on ? ' · <span style="color:var(--amber)">sandbox ranks shown under board ranks</span>' : ''}. Click a row for its detail and farm plan.`;
  $('boardBody').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${state.selected === r.slug ? 'selected' : ''}">
      <td class="num rank-cell">${r.rank}${sandbox.on && sandbox.ranks.has(r.slug) ? `<span class="sandbox-rank">sandbox #${sandbox.ranks.get(r.slug)}</span>` : ''}</td>
      <td><span class="proto-name">${esc(r.name)}</span><br><span class="proto-sub">${esc(r.slug)} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</span></td>
      <td>${tierBadge(r.tier)}</td>
      <td>${esc(r.category ?? '—')}</td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num">${pctFmt(r.change_7d)}</td>
      <td class="num">${ageFmt(r.age_days)}</td>
      <td class="band-cell"><span class="band-value">${money(r.implied_value_usd)}</span> <span class="band-range">${money(r.implied_low_usd)} – ${money(r.implied_high_usd)}</span>
        <div class="band-bar"><div class="band-fill" style="left:${bandPos(r.implied_low_usd)}%;width:${Math.max(bandPos(r.implied_high_usd) - bandPos(r.implied_low_usd), 1)}%"></div><div class="band-dot" style="left:${bandPos(r.implied_value_usd)}%"></div></div></td>
      <td class="num">${r.multiple.toFixed(3)}×</td>
    </tr>`).join('') || '<tr><td colspan="9" class="dim">No ranked protocol matches these filters.</td></tr>';
  for (const tr of $('boardBody').querySelectorAll('tr[data-slug]')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.slug));
  }
}

/* ---------- detail drawer ---------- */
function splitStep(s) {
  const ci = s.lastIndexOf(' Cost: ');
  if (ci < 0) return { text: s, cost: '', time: '' };
  const rest = s.slice(ci + 7);
  const ti = rest.lastIndexOf('. Time: ');
  if (ti < 0) return { text: s.slice(0, ci), cost: rest.replace(/\.$/, ''), time: '' };
  return { text: s.slice(0, ci), cost: rest.slice(0, ti), time: rest.slice(ti + 8).replace(/\.$/, '') };
}
function openDetail(slug) {
  const r = D.rows.find((x) => x.slug === slug);
  if (!r) return;
  state.selected = slug;
  const m = D.model, fit = D.fit;
  const s = scoreJS(r.tvl_usd, r.category, r.change_7d, r.age_days, fit, m);
  const recomputed = Math.max(1, Math.round(s.value));
  const match = recomputed === r.implied_value_usd;
  const flags = [];
  if (r.tier === 'adjacent') flags.push('<span class="flag warn">adjacent: off the house list on the parent-protocol record only</span>');
  if (!r.growth_reported) flags.push('<span class="flag">7-day change unreported: growth counted flat</span>');
  if (!r.age_known) flags.push('<span class="flag">no listing date: age counted as 365 days</span>');
  if (r.category_n === 0) flags.push('<span class="flag">category has no priced protocol: global centre, offset 0</span>');
  const fm = r.farm_meta;
  $('drawerBody').innerHTML = `
    <h2>${esc(r.name)}</h2>
    <p class="sub">${esc(r.slug)} · ${esc(r.category ?? 'no category')} · ${esc(r.chains.join(', '))} · listed ${esc(r.listed_at ?? 'date not reported')}</p>
    <div>${tierBadge(r.tier)} <span class="badge">board rank #${r.rank}</span></div>
    <div class="big-value">${moneyFull(r.implied_value_usd)}</div>
    <div class="big-band">band ${moneyFull(r.implied_low_usd)} – ${moneyFull(r.implied_high_usd)} · multiple ${r.multiple.toFixed(3)}× TVL</div>
    <div class="flags">${flags.join('')}</div>
    <h3>How the value is built</h3>
    <table class="kv">
      <tr><td>TVL (snapshot)</td><td>${moneyFull(r.tvl_usd)}</td></tr>
      <tr><td>Base multiple at reference TVL ${money(fit.tvl_ref)}</td><td>${fit.base_multiple.toFixed(4)}×</td></tr>
      <tr><td>Scale factor (TVL / reference)<sup>${(m.alpha - 1).toFixed(2)}</sup></td><td>${r.scale_factor.toFixed(4)}×</td></tr>
      <tr><td>Category offset (${esc(r.category ?? 'none')}, n=${r.category_n} priced)</td><td>${r.category_offset >= 0 ? '+' : ''}${r.category_offset.toFixed(4)} log</td></tr>
      <tr><td>Multiple</td><td>${r.multiple.toFixed(4)}×</td></tr>
      <tr><td>Base value (TVL × multiple)</td><td>${moneyFull(r.base_value_usd)}</td></tr>
      <tr><td>Growth multiplier (7d ${r.change_7d === null ? 'unreported' : r.change_7d.toFixed(2) + '%'})</td><td>${r.growth_multiplier.toFixed(4)}×</td></tr>
      <tr><td>Maturity multiplier (age ${r.age_days === null ? 'unknown' : r.age_days + 'd'})</td><td>${r.maturity_multiplier.toFixed(4)}×</td></tr>
      <tr><td>Implied value</td><td>${moneyFull(r.implied_value_usd)}</td></tr>
      <tr><td>Page recompute</td><td>${match ? 'matches the board value' : 'differs: ' + moneyFull(recomputed)}</td></tr>
    </table>
    <h3>Standing among ranked peers</h3>
    <table class="kv">
      <tr><td>Ranked in category</td><td>${r.category_ranked}</td></tr>
      <tr><td>TVL percentile in category</td><td>${r.tvl_percentile}</td></tr>
      <tr><td>7-day growth percentile in category</td><td>${r.growth_percentile === null ? 'n/a' : r.growth_percentile}</td></tr>
    </table>
    <h3>Farm plan</h3>
    <ol class="farm">${r.farm_steps.map((st) => { const p = splitStep(st); return `<li>${esc(p.text)}<div class="farm-meta"><span>Cost: ${esc(p.cost)}</span><span>Time: ${esc(p.time)}</span></div></li>`; }).join('')}</ol>
    <div class="outlay"><div class="big">${moneyFull(fm.est_outlay_usd)} estimated all-in</div>
      <div class="dim">${moneyFull(fm.capital_usd)} capital · ${moneyFull(fm.est_gas_usd)} gas over ${fm.hold_days} days (${fm.weeks} weekly actions) · gas setup ${moneyFull(fm.gas_setup_usd)}, weekly ${moneyFull(fm.gas_weekly_usd)}</div></div>`;
  $('drawer').classList.remove('hidden');
  $('scrim').classList.remove('hidden');
  renderBoard();
}
function closeDetail() {
  state.selected = null;
  $('drawer').classList.add('hidden');
  $('scrim').classList.add('hidden');
  renderBoard();
}

/* ---------- live + set-aside ---------- */
function renderLive() {
  $('liveNote').innerHTML = `<strong>${D.live.length}</strong> protocols record a token and trade already. They are shown at market values and never ranked; the ${D.counts.live_priced} with a market cap and category form the priced set.`;
  $('liveBody').innerHTML = D.live.map((r) => `
    <tr><td><span class="proto-name">${esc(r.name)}</span><br><span class="proto-sub">${esc(r.slug)}</span></td>
    <td>${esc(r.symbol ?? '—')}</td><td>${esc(r.category ?? '—')}</td>
    <td class="num">${money(r.tvl_usd)}</td><td class="num">${r.mcap_usd === null ? '<span class="dim">—</span>' : money(r.mcap_usd)}</td>
    <td class="num">${r.mcap_tvl_ratio === null ? '<span class="dim">—</span>' : r.mcap_tvl_ratio.toFixed(3) + '×'}</td>
    <td class="num">${pctFmt(r.change_7d)}</td><td class="num">${ageFmt(r.age_days)}</td></tr>`).join('');
}
function renderAside() {
  $('asideNote').innerHTML = `<strong>${D.set_aside.length}</strong> pre-token protocols are set aside as products of tokens that already trade, each with the watchlist rule's reason.`;
  $('asideBody').innerHTML = D.set_aside.map((r) => `
    <tr><td><span class="proto-name">${esc(r.name)}</span><br><span class="proto-sub">${esc(r.slug)} · ${esc(r.chains.slice(0, 3).join(', '))}</span></td>
    <td>${esc(r.category ?? '—')}</td><td class="num">${money(r.tvl_usd)}</td><td class="num">${pctFmt(r.change_7d)}</td>
    <td>${esc(r.reason)}</td></tr>`).join('');
}

/* ---------- model view ---------- */
function renderModel() {
  const m = D.model, fit = D.fit;
  $('formulaBox').textContent =
`lt        = ln(tvl);  ltRef = median lt over ${fit.priced_n} priced protocols
intercept = median( ln(mcap/tvl) - (alpha-1)*(lt - ltRef) )
offset(c) = clamp( median residual(c) * n/(n+${m.offset_k}), -${m.offset_cap}, +${m.offset_cap} )
multiple  = exp( intercept + (alpha-1)*(lt - ltRef) + offset )
growth    = 1 + clamp(change_7d, ${m.growth_floor}, ${m.growth_cap})/100 * ${m.growth_weight}
maturity  = ( ln(age+30) / ln(${m.maturity_ref_days + 30}) )^${m.maturity_exp}
implied   = round( tvl * multiple * growth * maturity )
band      = implied * exp( residual p${Math.round(m.band_lo_q * 100)} .. p${Math.round(m.band_hi_q * 100)}, category-blended )`;
  $('fitFacts').innerHTML = `<div class="fact-grid">
    <div class="fact"><div class="v">${m.alpha.toFixed(2)}</div><div class="k">Scale exponent α</div></div>
    <div class="fact"><div class="v">${money(fit.tvl_ref)}</div><div class="k">Reference TVL</div></div>
    <div class="fact"><div class="v">${fit.base_multiple.toFixed(4)}×</div><div class="k">Multiple at reference</div></div>
    <div class="fact"><div class="v">${fit.slope_evidence.grouped_median_slope}</div><div class="k">Grouped-median slope</div></div>
    <div class="fact"><div class="v">${fit.slope_evidence.ols_slope}</div><div class="k">Least-squares slope</div></div>
    <div class="fact"><div class="v">${fit.priced_n}</div><div class="k">Priced protocols</div></div>
  </div>`;

  const v4 = looRadar4(m);
  const v3 = looRadar3();
  const rows = [
    ['Spearman rank correlation', v4.spearman, v3.spearman, true],
    ['Kendall tau', v4.kendall, v3.kendall, true],
    ['Median absolute % error', v4.median_ape, v3.median_ape, false],
    ['Mean |log error|', v4.mean_log_error, v3.mean_log_error, false],
    ['Band coverage (p9–p91 / p10–p90)', v4.band_coverage, v3.band_coverage, true],
    ['Band median width (×)', v4.band_median_width, v3.band_median_width, false],
  ];
  $('backtestBox').innerHTML = `<table class="metrics"><thead><tr><th>Metric (n=${v4.n})</th><th>radar-4</th><th>radar-3</th></tr></thead><tbody>${
    rows.map(([label, a, b, higher]) => {
      const win4 = higher ? a > b : a < b;
      return `<tr><td>${label}</td><td class="${win4 ? 'win' : ''}">${a}</td><td class="${win4 ? '' : 'win'}">${b}</td></tr>`;
    }).join('')
  }</tbody></table>`;
  const bv = D.validation;
  const match = v4.spearman === bv.radar4.spearman && v3.spearman === bv.radar3.spearman && v4.band_coverage === bv.radar4.band_coverage;
  $('backtestCheck').textContent = match
    ? `Page recompute matches the board: radar-4 Spearman ${v4.spearman}, radar-3 Spearman ${v3.spearman}.`
    : `Page recompute: radar-4 Spearman ${v4.spearman} (board ${bv.radar4.spearman}), radar-3 Spearman ${v3.spearman} (board ${bv.radar3.spearman}).`;

  renderScatter();
  renderOffsets();
  renderSandbox();
}

function renderScatter() {
  const W = 920, H = 400, padL = 64, padR = 16, padT = 14, padB = 40;
  const xs = [...D.rows.map((r) => Math.log10(r.tvl_usd)), ...D.priced.map((p) => Math.log10(p.tvl_usd))];
  const ys = [...D.rows.map((r) => Math.log10(r.implied_value_usd)), ...D.priced.map((p) => Math.log10(p.mcap_usd))];
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
  const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
  const X = (v) => padL + ((v - x0) / (x1 - x0)) * (W - padL - padR);
  const Y = (v) => H - padB - ((v - y0) / (y1 - y0)) * (H - padT - padB);
  const tick = (e) => (e >= 9 ? '$' + Math.pow(10, e - 9) + 'B' : e >= 6 ? '$' + Math.pow(10, e - 6) + 'M' : '$' + Math.pow(10, e - 3) + 'K');
  let g = '';
  for (let e = x0; e <= x1; e++) g += `<line x1="${X(e)}" y1="${padT}" x2="${X(e)}" y2="${H - padB}" stroke="#1a2a3d"/><text x="${X(e)}" y="${H - padB + 16}" text-anchor="middle">${tick(e)}</text>`;
  for (let e = y0; e <= y1; e++) g += `<line x1="${padL}" y1="${Y(e)}" x2="${W - padR}" y2="${Y(e)}" stroke="#1a2a3d"/><text x="${padL - 6}" y="${Y(e) + 3}" text-anchor="end">${tick(e)}</text>`;
  const m = D.model, fit = D.fit;
  const refX = Math.log10(fit.tvl_ref), refY = Math.log10(fit.base_multiple * fit.tvl_ref);
  const lx0 = x0, lx1 = x1;
  g += `<line x1="${X(lx0)}" y1="${Y(refY + m.alpha * (lx0 - refX))}" x2="${X(lx1)}" y2="${Y(refY + m.alpha * (lx1 - refX))}" stroke="#f59e0b" stroke-dasharray="5 4" stroke-width="1.5"/>`;
  for (const p of D.priced) g += `<circle cx="${X(Math.log10(p.tvl_usd))}" cy="${Y(Math.log10(p.mcap_usd))}" r="3" fill="none" stroke="#8b9bb4" stroke-opacity="0.65"/>`;
  const colors = { watchlist: '#34d399', early: '#38bdf8', adjacent: '#f59e0b' };
  for (const r of D.rows) g += `<circle cx="${X(Math.log10(r.tvl_usd))}" cy="${Y(Math.log10(r.implied_value_usd))}" r="3.2" fill="${colors[r.tier]}" fill-opacity="0.85"><title>${esc(r.name)}: TVL ${money(r.tvl_usd)}, implied ${money(r.implied_value_usd)}</title></circle>`;
  g += `<text x="${(W + padL) / 2}" y="${H - 4}" text-anchor="middle">TVL (log)</text><text x="14" y="${H / 2}" transform="rotate(-90 14 ${H / 2})" text-anchor="middle">Value (log)</text>`;
  $('scatterBox').innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Scatter of TVL against implied value">${g}</svg>
    <div class="legend"><span><span class="dot" style="background:#34d399"></span>watchlist</span><span><span class="dot" style="background:#38bdf8"></span>early</span><span><span class="dot" style="background:#f59e0b"></span>adjacent</span><span><span class="dot" style="background:transparent;border:1px solid #8b9bb4"></span>priced live at actual market cap</span><span>dashed: α=${m.alpha} scale line at the reference TVL</span></div>`;
}

function renderOffsets() {
  const cats = Object.entries(D.fit.categories).sort((a, b) => b[1].offset - a[1].offset);
  $('offsetBox').innerHTML = cats.map(([cat, f]) => {
    const w = Math.abs(f.offset) / D.model.offset_cap * 50;
    const left = f.offset >= 0 ? 50 : 50 - w;
    return `<div class="offset-row"><span>${esc(cat)} <span class="dim">n=${f.n}</span></span>
      <span class="offset-bar"><span class="offset-zero"></span><span class="offset-fill ${f.offset < 0 ? 'neg' : ''}" style="left:${left}%;width:${w}%"></span></span>
      <span class="offset-val">${f.offset >= 0 ? '+' : ''}${f.offset.toFixed(3)}</span></div>`;
  }).join('');
}

/* ---------- sandbox ---------- */
const SLIDERS = [
  ['alpha', 'Scale exponent α', 0.3, 1.0, 0.01],
  ['offset_k', 'Offset shrinkage K', 1, 15, 1],
  ['offset_cap', 'Offset cap (log)', 0.05, 0.6, 0.01],
  ['growth_weight', 'Growth weight', 0, 0.5, 0.01],
  ['maturity_exp', 'Maturity exponent', 0, 0.6, 0.01],
];
function renderSandbox() {
  $('sandboxBox').innerHTML = SLIDERS.map(([key, label, lo, hi, step]) => `
    <div class="sandbox-row"><label for="sb-${key}">${label}</label>
      <input type="range" id="sb-${key}" min="${lo}" max="${hi}" step="${step}" value="${sandbox.params[key]}">
      <span class="sandbox-val" id="sbv-${key}">${sandbox.params[key]}</span></div>`).join('') +
    `<div class="sandbox-out" id="sandboxOut"></div>
     <p style="margin-top:10px"><button class="small" id="sandboxToggle">${sandbox.on ? 'Sandbox ranks: on' : 'Show sandbox ranks on board'}</button>
     <button class="small" id="sandboxReset">Reset to radar-4</button></p>`;
  for (const [key] of SLIDERS) {
    $('sb-' + key).addEventListener('input', (e) => {
      sandbox.params[key] = Number(e.target.value);
      $('sbv-' + key).textContent = e.target.value;
      runSandbox();
    });
  }
  $('sandboxToggle').addEventListener('click', () => {
    sandbox.on = !sandbox.on;
    $('sandboxToggle').textContent = sandbox.on ? 'Sandbox ranks: on' : 'Show sandbox ranks on board';
    $('sandboxToggle').classList.toggle('on', sandbox.on);
    renderBoard();
  });
  $('sandboxReset').addEventListener('click', () => {
    sandbox.params = { ...D.model };
    renderSandbox();
    runSandbox();
  });
  runSandbox();
}
function runSandbox() {
  const m = sandbox.params;
  const fit = fitScaleJS(D.priced, m);
  const scored = D.rows.map((r) => ({ slug: r.slug, rank: r.rank, v: scoreJS(r.tvl_usd, r.category, r.change_7d, r.age_days, fit, m).value }));
  scored.sort((a, b) => b.v - a.v || (a.slug < b.slug ? -1 : 1));
  sandbox.ranks = new Map(scored.map((s, i) => [s.slug, i + 1]));
  sandbox.spearman = looRadar4(m).spearman;
  const movers = scored.map((s, i) => ({ slug: s.slug, from: s.rank, to: i + 1, d: Math.abs(s.rank - (i + 1)) }))
    .sort((a, b) => b.d - a.d).slice(0, 5);
  const base = D.validation.radar4.spearman;
  $('sandboxOut').innerHTML = `Leave-one-out Spearman <span class="big">${sandbox.spearman}</span> <span class="dim">(radar-4 board: ${base}, Δ ${sandbox.spearman >= base ? '+' : ''}${(sandbox.spearman - base).toFixed(4)})</span>
    <ul class="movers">${movers.map((mv) => `<li>${esc(mv.slug)}: board #${mv.from} → sandbox #${mv.to}</li>`).join('')}</ul>`;
  if (sandbox.on) renderBoard();
}

/* ---------- wiring ---------- */
function setView(view) {
  state.view = view;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.view === view);
  for (const v of ['board', 'live', 'aside', 'model']) $('view-' + v).classList.toggle('hidden', v !== view);
}
function applyHash() {
  const h = location.hash.replace(/^#/, '');
  if (!h) return;
  const params = new URLSearchParams(h.includes('=') ? h : '');
  if (h.startsWith('detail/')) { setView('board'); openDetail(h.slice(7)); return; }
  if (params.has('detail')) { setView('board'); openDetail(params.get('detail')); return; }
  if (params.has('view')) setView(params.get('view'));
  if (params.has('tier')) {
    state.tier = params.get('tier');
    for (const c of document.querySelectorAll('#tierChips .chip')) c.classList.toggle('active', c.dataset.tier === state.tier);
  }
  if (params.has('cat')) { state.cat = params.get('cat'); $('catSel').value = state.cat; }
  if (params.has('sort')) { state.sort = params.get('sort'); $('sortSel').value = state.sort; }
  if (params.has('q')) { state.q = params.get('q'); $('q').value = state.q; }
  renderBoard();
}
function init() {
  renderHeader();
  const cats = [...new Set(D.rows.map((r) => r.category).filter(Boolean))].sort();
  $('catSel').innerHTML = '<option value="all">All categories</option>' + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  renderBoard();
  renderLive();
  renderAside();
  renderModel();
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setView(t.dataset.view));
  for (const c of document.querySelectorAll('#tierChips .chip')) c.addEventListener('click', () => {
    state.tier = c.dataset.tier;
    for (const x of document.querySelectorAll('#tierChips .chip')) x.classList.toggle('active', x === c);
    renderBoard();
  });
  $('catSel').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
  $('sortSel').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
  $('q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); });
  $('drawerClose').addEventListener('click', closeDetail);
  $('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });
  applyHash();
}
init();
