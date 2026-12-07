// Launch Radar: Long Tail Survival Edition — the dashboard. It reads window.SURVIVAL
// (written beside dashboard/ by main.ts) and renders the launchpad survival table with its
// Kaplan-Meier curve, the survivors board ranked by implied value, a detail drawer with the
// model's own inputs and each survivor's survival facts, and the methodology panel. No
// network: every byte it shows is in data.js. SAMPLE datasets are labelled on every view.
(function () {
  'use strict';

  var DATA = window.SURVIVAL;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', launchpad: 'all', tab: 'launchpads', sort: 'alive30', dir: -1, selected: null };

  var LABELS = {
    'pump-fun': 'Pump.fun',
    'pumpswap': 'PumpSwap',
    'raydium-launchlab': 'Raydium LaunchLab',
    'boop-fun': 'Boop.fun',
    'meteora-dbc': 'Meteora DBC',
    'heaven': 'Heaven',
    'wavebreak': 'Wavebreak',
    'token-mill': 'Token Mill'
  };
  function labelOf(dex) { return LABELS[dex] || dex; }
  var PALETTE = ['#f0a832', '#5ea8ff', '#34d399', '#f87171', '#c084fc', '#f472b6', '#2dd4bf', '#facc15'];

  // __PURE_START__
  // The pure derivation: the same arithmetic main.ts writes to board.json, mirrored here so the
  // page recomputes every row it shows. The test suite extracts this block and checks it
  // against the model for every survivor row, so the two never drift apart.
  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtPrice(n) {
    if (n === null || n === undefined || !isFinite(n) || n <= 0) return 'n/a';
    if (n >= 1) return '$' + n.toFixed(4);
    if (n >= 0.01) return '$' + n.toFixed(6);
    return '$' + n.toExponential(2);
  }
  // The model in one function: the page recomputes a survivor from its own figures and checks
  // the number board.json carries. Reserve stands in for TVL, FDV for market cap, the
  // launchpad for the category, and the 30-day price change for the growth input.
  function impliedOf(row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_30d_pct === null || row.change_30d_pct === undefined ? 0 : row.change_30d_pct));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    return Math.max(1, Math.round(row.reserve_in_usd * row.peer_multiple * growthMult * maturity));
  }
  // A survival curve as SVG polyline points: x is the day (0..30), y is the share alive (0..100).
  function curvePoints(curve, w, h) {
    return curve.map(function (p) {
      var x = (p.day / 30) * w;
      var y = h - (p.alive_pct / 100) * h;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
  }
  // What a reader should weigh before trusting a survivor: every flag comes from the row's
  // own figures and its survival history.
  function riskFlags(row) {
    var flags = ['Survived 30 days: price held at least 5% of launch with $1,000+ of reserve left.'];
    if (row.change_30d_pct !== null && row.change_30d_pct !== undefined && row.change_30d_pct < -50) flags.push('Deep drawdown from launch: ' + fmtPct(row.change_30d_pct) + ' in 30 days.');
    if (row.peak_multiple !== null && row.peak_multiple !== undefined && row.peak_multiple < 1.2) flags.push('Never ran: highest close only ' + row.peak_multiple.toFixed(2) + 'x the launch price.');
    if (row.drawdown_pct !== null && row.drawdown_pct !== undefined && row.drawdown_pct >= 80) flags.push('Gave back ' + row.drawdown_pct.toFixed(1) + '% from its peak — the top is long gone.');
    if (row.reserve_in_usd < 5000) flags.push('Thin reserve: only ' + fmtUsd(row.reserve_in_usd) + ' of liquidity left in the pool.');
    if (row.peer_count <= 2) flags.push('Few priced peers on this launchpad (' + row.peer_count + '): the multiple leans on the global median.');
    if (row.implied_value_usd < row.reserve_in_usd * 0.1) flags.push('Implied value well under reserve: the market prices this launchpad low.');
    if (flags.length === 1) flags.push('No flag from the figures: price, peak, drawdown, reserve and peers all read clean.');
    return flags;
  }
  // __PURE_END__

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('lp')) state.launchpad = params.get('lp');
    if (params.get('tab') === 'survivors' || params.get('tab') === 'method') state.tab = params.get('tab');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.launchpad !== 'all') params.set('lp', state.launchpad);
    if (state.tab !== 'launchpads') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', html: 'Launch <em>Radar</em> · Long Tail Survival' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'As of ' + DATA.as_of }),
        el('span', { text: 'Solana · ' + DATA.network }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function banner() {
    if (DATA.source === 'SAMPLE') {
      return el('div', { class: 'banner sample' },
        el('b', { text: 'SAMPLE DATA — synthetic, seeded, not real market data' }),
        el('span', { class: 'sub', text: DATA.source_detail })
      );
    }
    return el('div', { class: 'banner live' },
      el('b', { text: 'LIVE DATA — real CoinGecko onchain pools' }),
      el('span', { class: 'sub', text: DATA.source_detail })
    );
  }

  function lede() {
    var o = DATA.overall;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { html: '<b>' + o.alive30_pct + '% of Solana launches</b> are still alive after 30 days' }),
        el('p', { text: 'One cohort per launchpad: every pool created inside a 24-hour window, tracked by daily closes. A launch survives when its price holds at least 5% of launch with $1,000+ of reserve left. The survivors are priced by the same peer-multiple model as Launch Radar — reserve in place of TVL, FDV in place of market cap.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Launchpads' }), el('b', { text: String(DATA.launchpads.length) })),
        el('div', { class: 'fact' }, el('span', { text: 'Pools tracked' }), el('b', { text: String(o.pools) })),
        el('div', { class: 'fact' }, el('span', { text: 'Alive at 30d' }), el('b', { html: o.alive30_pct + '<em>%</em>' })),
        el('div', { class: 'fact' }, el('span', { text: 'Rug rate 30d' }), el('b', { html: o.rug_rate_30d_pct + '<em>%</em>' }))
      )
    );
  }

  function controls() {
    var launchpads = DATA.launchpads.map(function (lp) { return lp.launchpad; });
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search token or launchpad', value: state.q, 'aria-label': 'Search survivors' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var lpSelect = el('select', { id: 'launchpad', 'aria-label': 'Filter by launchpad' },
      el('option', { value: 'all', text: 'All launchpads' }),
      launchpads.map(function (lp) { return el('option', { value: lp, text: labelOf(lp), selected: lp === state.launchpad ? 'selected' : null }); })
    );
    lpSelect.addEventListener('change', function () { state.launchpad = lpSelect.value; writeHash(); render(); });
    var t1 = el('button', { type: 'button', 'aria-pressed': state.tab === 'launchpads' ? 'true' : 'false', text: 'Launchpads', onclick: function () { state.tab = 'launchpads'; writeHash(); render(); } });
    var t2 = el('button', { type: 'button', 'aria-pressed': state.tab === 'survivors' ? 'true' : 'false', text: 'Survivors', onclick: function () { state.tab = 'survivors'; writeHash(); render(); } });
    var t3 = el('button', { type: 'button', 'aria-pressed': state.tab === 'method' ? 'true' : 'false', text: 'Methodology', onclick: function () { state.tab = 'method'; writeHash(); render(); } });
    var count = state.tab === 'launchpads' ? DATA.launchpads.length + ' launchpads'
      : state.tab === 'survivors' ? survivorRows().length + ' survivors shown'
      : 'how the study is built';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'launchpad', text: 'Launchpad' }), lpSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'View' }), el('div', { class: 'tabs' }, t1, t2, t3)),
      el('span', { class: 'count', text: count })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function launchpadRows() {
    var list = DATA.launchpads.slice();
    if (state.launchpad !== 'all') list = list.filter(function (lp) { return lp.launchpad === state.launchpad; });
    return list.sort(function (a, b) {
      var key = state.sort;
      var av, bv;
      if (key === 'launchpad') { av = labelOf(a.launchpad); bv = labelOf(b.launchpad); }
      else if (key === 'n30') { av = a.n30; bv = b.n30; }
      else if (key === 'alive7') { av = a.alive7_30_pct; bv = b.alive7_30_pct; }
      else if (key === 'rug') { av = a.rug_rate_30d_pct; bv = b.rug_rate_30d_pct; }
      else if (key === 'ttr') { av = a.median_ttr_days === null ? Infinity : a.median_ttr_days; bv = b.median_ttr_days === null ? Infinity : b.median_ttr_days; }
      else if (key === 'peak') { av = a.median_peak_x === null ? -Infinity : a.median_peak_x; bv = b.median_peak_x === null ? -Infinity : b.median_peak_x; }
      else { av = a.alive30_pct; bv = b.alive30_pct; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.launchpad < b.launchpad ? -1 : 1;
    });
  }

  function launchpadsTable() {
    var list = launchpadRows();
    var tbody = el('tbody');
    list.forEach(function (lp) {
      tbody.appendChild(el('tr', { tabindex: '0' },
        el('td', null, el('div', { class: 'launchpad' },
          el('b', { text: labelOf(lp.launchpad) }),
          el('span', { class: 'sub', text: lp.launchpad + ' · ' + lp.n30 + ' pools in the 30d cohort, ' + lp.n7 + ' in the 7d cohort' })
        )),
        el('td', { class: 'num', text: String(lp.n30) }),
        el('td', { class: 'num', text: lp.alive7_30_pct.toFixed(1) + '%' }),
        el('td', { class: 'num', text: lp.alive30_pct.toFixed(1) + '%' }),
        el('td', { class: 'num', text: lp.above_launch_30d_pct.toFixed(1) + '%' }),
        el('td', { class: 'num ' + (lp.rug_rate_30d_pct >= 50 ? 'neg' : ''), text: lp.rug_rate_30d_pct.toFixed(1) + '%' }),
        el('td', { class: 'num', text: lp.median_ttr_days === null ? 'none rugged' : lp.median_ttr_days + 'd' }),
        el('td', { class: 'num', text: lp.median_peak_x === null ? 'n/a' : lp.median_peak_x.toFixed(2) + 'x' })
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: '30-day cohorts. Alive = price holds at least 5% of launch with $1,000+ of reserve left. Rug = price fell below 5% of launch inside 30 days.' }),
          el('thead', null, el('tr', null,
            sortHeader('launchpad', 'Launchpad'),
            sortHeader('n30', '30d n'),
            sortHeader('alive7', 'Alive 7d'),
            sortHeader('alive30', 'Alive 30d'),
            el('th', { scope: 'col', text: 'Above launch 30d' }),
            sortHeader('rug', 'Rug rate'),
            sortHeader('ttr', 'Median time-to-rug'),
            sortHeader('peak', 'Median peak')
          )),
          tbody
        )
      )
    );
  }

  function curveChart() {
    var W = 720, H = 240, PAD = 8;
    var innerW = W - PAD * 2, innerH = H - 24;
    var grid = '';
    [0, 25, 50, 75, 100].forEach(function (p) {
      var y = PAD + innerH - (p / 100) * innerH;
      grid += '<line class="grid" x1="' + PAD + '" y1="' + y.toFixed(1) + '" x2="' + (PAD + innerW) + '" y2="' + y.toFixed(1) + '"/>';
      grid += '<text class="tick" x="' + (PAD + innerW + 4) + '" y="' + (y + 3).toFixed(1) + '">' + p + '%</text>';
    });
    var xTicks = '';
    [1, 3, 7, 14, 30].forEach(function (d) {
      var x = PAD + (d / 30) * innerW;
      xTicks += '<text class="tick" x="' + x.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">d' + d + '</text>';
    });
    function lineFor(curve, color, dashed) {
      var pts = curvePoints(curve, innerW, innerH).split(' ').map(function (pt) {
        var parts = pt.split(',');
        return (PAD + Number(parts[0])).toFixed(1) + ',' + (PAD + Number(parts[1])).toFixed(1);
      }).join(' ');
      return '<polyline class="line" points="' + pts + '" stroke="' + color + '"' + (dashed ? ' stroke-dasharray="5 4"' : '') + '/>';
    }
    var lines = '';
    var legend = [];
    DATA.launchpads.forEach(function (lp, i) {
      var color = PALETTE[i % PALETTE.length];
      lines += lineFor(lp.curve, color, false);
      legend.push('<span><i style="background:' + color + '"></i>' + labelOf(lp.launchpad) + '</span>');
    });
    lines += lineFor(DATA.overall.curve, '#dbe4f0', true);
    legend.push('<span><i style="background:#dbe4f0"></i>Overall (dashed)</span>');
    var svg = '<svg viewBox="0 0 ' + (W + 44) + ' ' + H + '" role="img" aria-label="Survival curves: share of the 30-day cohort still alive at days 1, 3, 7, 14 and 30">'
      + grid + xTicks + lines + '</svg>';
    return el('section', { class: 'panel curve-panel' },
      el('h2', { text: 'Survival curves — share of the 30-day cohort still alive' }),
      el('p', { class: 'sub', text: 'Kaplan-Meier: the share alive at days 1, 3, 7, 14 and 30. A curve can only fall — the dead do not come back.' }),
      el('div', { class: 'curve-wrap', html: svg }),
      el('div', { class: 'legend', html: legend.join('') })
    );
  }

  function survivorRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.survivors.filter(function (r) {
      if (state.launchpad !== 'all' && r.launchpad !== state.launchpad) return false;
      if (!q) return true;
      var hay = [r.token_name, r.token_symbol, r.launchpad, labelOf(r.launchpad), r.pool_address].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortedSurvivors(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.token_name.toLowerCase(); bv = b.token_name.toLowerCase(); }
      else if (key === 'fdv') { av = a.fdv_usd; bv = b.fdv_usd; }
      else if (key === 'reserve') { av = a.reserve_in_usd; bv = b.reserve_in_usd; }
      else if (key === 'change') { av = a.change_30d_pct === null ? -Infinity : a.change_30d_pct; bv = b.change_30d_pct === null ? -Infinity : b.change_30d_pct; }
      else if (key === 'peak') { av = a.peak_multiple === null ? -Infinity : a.peak_multiple; bv = b.peak_multiple === null ? -Infinity : b.peak_multiple; }
      else if (key === 'peer') { av = a.peer_multiple; bv = b.peer_multiple; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.pool_address < b.pool_address ? -1 : 1;
    });
  }

  function survivorsTable() {
    var list = sortedSurvivors(survivorRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No survivor matches that filter' }),
        el('p', { text: 'Clear the search or pick another launchpad to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.launchpad = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var change = r.change_30d_pct === null ? 'n/a' : fmtPct(r.change_30d_pct);
      var changeClass = r.change_30d_pct === null ? '' : r.change_30d_pct >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.pool_address ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.pool_address); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.pool_address); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.token_name + (r.token_symbol ? ' (' + r.token_symbol + ')' : '') }),
          el('span', { class: 'sub', text: labelOf(r.launchpad) + ' · launched ' + r.pool_created_at.slice(0, 10) })
        )),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtUsd(r.fdv_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.reserve_in_usd) }),
        el('td', { class: 'num ' + changeClass, text: change }),
        el('td', { class: 'num', text: r.peak_multiple === null ? 'n/a' : r.peak_multiple.toFixed(2) + 'x' }),
        el('td', { class: 'num', text: r.peer_multiple.toFixed(2) + 'x' }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        ))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: '30-day pools still alive, strongest implied value first. Select a row for its model and survival facts.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Token'),
            sortHeader('age', 'Age'),
            sortHeader('fdv', 'FDV'),
            sortHeader('reserve', 'Reserve'),
            sortHeader('change', '30d'),
            sortHeader('peak', 'Peak'),
            sortHeader('peer', 'Peer x'),
            sortHeader('implied', 'Implied value')
          )),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    var topPeers = DATA.peers.slice(0, 8);
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every survivor is scored by one function of its own figures — the peer-multiple model carried over from Launch Radar. The peer multiple is read out of the dataset itself: the median FDV-to-reserve ratio of the surviving tokens on the launchpad, shrunk toward the global median when the launchpad has few survivors. No token name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        el('b', { text: 'implied' }), ' = round( reserve_usd x ', el('b', { text: 'peerMultiple(launchpad)' }),
        ' x (1 + clamp(change_30d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ')',
        ' x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + ') )'
      ),
      el('table', { class: 'peers' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Launchpad' }),
          el('th', { scope: 'col', class: 'num', text: 'Survivors priced' }),
          el('th', { scope: 'col', class: 'num', text: 'Launchpad median' }),
          el('th', { scope: 'col', class: 'num', text: 'Multiple used' })
        )),
        el('tbody', null, topPeers.map(function (p) {
          return el('tr', null,
            el('td', { text: labelOf(p.category) }),
            el('td', { class: 'num', text: String(p.peers) }),
            el('td', { class: 'num', text: p.median === null ? 'none' : p.median.toFixed(4) + 'x' }),
            el('td', { class: 'num', text: p.multiple.toFixed(4) + 'x' })
          );
        }))
      ),
      el('p', { class: 'sub footnote', text: 'Global median FDV/reserve across ' + DATA.peers.reduce(function (n, p) { return n + p.peers; }, 0) + ' priced survivors: ' + DATA.global_median.toFixed(4) + 'x. A survivor that records no FDV or no reserve is not priced. The board says a token survived the window by the study\u2019s definitions — never that it is safe.' })
    );
  }

  function methodPanel() {
    var t = DATA.thresholds;
    return el('section', { class: 'panel method' },
      el('h2', { text: 'Methodology — how the study is built' }),
      el('p', { text: 'This is the new feature of Launch Radar for the CoinGecko Long Tail hackathon (Analytics, Data & Media), built during the hackathon window 1–15 December 2026. Launch Radar ranked pre-token protocols; this edition asks the other end of the funnel: of the tokens that actually launch on Solana, how many survive — and what are the survivors worth?' }),
      el('h3', { text: 'Definitions' }),
      el('table', { class: 'defs' },
        el('tbody', null,
          el('tr', null, el('th', { text: 'Cohort' }), el('td', { text: 'Every pool created inside one 24-hour window on one launch venue (a CoinGecko dex id), with at least $' + t.cohort_reserve_min_usd + ' of reserve at fetch time. 7-day cohort: pools 168–192 hours old. 30-day cohort: pools 720–744 hours old.' })),
          el('tr', null, el('th', { text: 'Launchpad' }), el('td', { text: 'The DEX where the token\u2019s most liquid pool trades (CoinGecko dex id). Pump.fun launches that graduated trade on PumpSwap or Raydium and are counted there; a mint ending in \u201Cpump\u201D is a Pump.fun token.' })),
          el('tr', null, el('th', { text: 'Launch price' }), el('td', { text: 'The pool\u2019s close on its creation day (first daily OHLCV close); when that candle is missing, the first non-null close after creation.' })),
          el('tr', null, el('th', { text: 'Alive' }), el('td', { text: 'Price holds at least ' + (t.alive_fraction * 100) + '% of launch on the day, and — for the final day-7 / day-30 check — at least $' + t.alive_reserve_min_usd.toLocaleString('en-US') + ' of reserve remains. A missing candle carries the last known close forward.' })),
          el('tr', null, el('th', { text: 'Rug' }), el('td', { text: 'Price fell below ' + (t.alive_fraction * 100) + '% of launch inside the window. Time-to-rug is the first such day.' })),
          el('tr', null, el('th', { text: 'Peak multiple' }), el('td', { text: 'Highest daily close inside the window, divided by the launch price.' })),
          el('tr', null, el('th', { text: 'Drawdown' }), el('td', { text: '1 − last close / highest close, for survivors.' })),
          el('tr', null, el('th', { text: 'Peer multiple clamp' }), el('td', { text: 'Median FDV/reserve per launchpad, shrunk toward the global median (prior 5), clamped to [0.02, 30]. Widened from Launch Radar\u2019s 3.00 because token FDV/reserve centres near 5x while protocol mcap/TVL centres near 0.2x.' })),
          el('tr', null, el('th', { text: 'Survival curve' }), el('td', { text: 'Kaplan-Meier share alive at days 1, 3, 7, 14 and 30 of the 30-day cohort. It can only fall.' }))
        )
      ),
      el('h3', { text: 'CoinGecko API — how the data is fetched' }),
      el('table', { class: 'defs' },
        el('tbody', null,
          el('tr', null, el('th', { text: 'Megafilter' }), el('td', { html: '<code>GET /onchain/pools/megafilter?networks=solana&amp;dexes=&lt;dex&gt;&amp;pool_age_min=&lt;h&gt;&amp;pool_age_max=&lt;h&gt;&amp;sort=pool_created_at_desc</code> — builds the true cohorts. Analyst plan and above (Pro API base).' })),
          el('tr', null, el('th', { text: 'Pool OHLCV' }), el('td', { html: '<code>GET /onchain/networks/solana/pools/{address}/ohlcv/day?aggregate=1&amp;limit=31&amp;currency=usd</code> — one daily close per day of the window.' })),
          el('tr', null, el('th', { text: 'New pools' }), el('td', { html: '<code>GET /onchain/networks/solana/new_pools</code> — newest pools, past 48h. Free Demo API, no key. Used by the free-mode snapshot only.' })),
          el('tr', null, el('th', { text: 'DEX list' }), el('td', { html: '<code>GET /onchain/networks/solana/dexes</code> (GeckoTerminal, keyless) — the venue ids and labels.' }))
        )
      ),
      el('h3', { text: 'Solana' }),
      el('p', { text: 'Every pool and token in the study is on Solana (network id \u201Csolana\u201D): Pump.fun, PumpSwap, Raydium LaunchLab, Boop.fun, Meteora DBC, Heaven, Wavebreak and Token Mill are all Solana launch venues, and every price, reserve and FDV is read from Solana DEX pools through CoinGecko\u2019s onchain API.' }),
      el('h3', { text: 'How to refresh the data' }),
      el('pre', { text: '# Sample data (this build)\nnode tools/sample-data.mjs\nnode main.ts --input data/sample.json --output out\n\n# Free live snapshot (no key; newest pools, past 48h)\nnode tools/fetch.mjs --mode free\n\n# Full live cohorts (needs the hackathon Analyst key)\nCOINGECKO_API_KEY=<key> node tools/fetch.mjs --mode analyst\nnode main.ts --input data/live-cohorts.json --output out' }),
      el('h3', { text: 'What the dataset is' }),
      el('p', { text: DATA.source === 'SAMPLE'
        ? 'This build renders SAMPLE data: synthetic pools from a seeded generator, invented to exercise every metric. It is labelled SAMPLE on every view and must not be read as market data. Refresh with the Analyst key for the live study.'
        : 'This build renders LIVE data: ' + DATA.source_detail })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(poolAddress) {
    var row = DATA.survivors.filter(function (r) { return r.pool_address === poolAddress; })[0];
    if (!row) return;
    state.selected = poolAddress;
    writeHash();
    dialog.textContent = '';
    var recomputed = impliedOf(row, DATA.model);
    var matches = recomputed === row.implied_value_usd;
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'rankline', text: 'Survivor rank ' + row.rank + ' of ' + DATA.survivors.length + '  ·  ' + labelOf(row.launchpad) }),
        el('h2', { id: 'detail-title', text: row.token_name + (row.token_symbol ? ' (' + row.token_symbol + ')' : '') }),
        el('p', { class: 'sub', text: 'Launched ' + row.pool_created_at.slice(0, 10) + ' · pool ' + row.pool_address.slice(0, 8) + '…' })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Reserve (TVL)' }), el('b', { class: 'num', text: fmtUsd(row.reserve_in_usd) })),
        el('div', null, el('span', { text: 'Peer multiple · ' + row.peer_count + ' priced peer' + (row.peer_count === 1 ? '' : 's') }), el('b', { class: 'num', text: row.peer_multiple.toFixed(4) + 'x' })),
        el('div', null, el('span', { text: '30-day change' }), el('b', { class: 'num', text: fmtPct(row.change_30d_pct) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Age' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) }))
      ),
      el('div', { class: 'total-banner' },
        el('span', { text: 'Implied value · FDV ' + fmtUsd(row.fdv_usd) }),
        el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })
      ),
      el('p', { class: 'sub check-line', html: 'Model ' + DATA.model_version + ': recomputed here as ' + fmtUsd(recomputed) + ' — ' + (matches ? '<span class="ok">the same number board.json carries.</span>' : '<span class="bad">which differs from the board: the data would be stale.</span>') + ' An estimate, not a price.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Survival facts — 30 days' }),
      el('div', { class: 'survival-facts' },
        el('div', null, el('span', { text: 'Launch price' }), el('b', { text: fmtPrice(row.launch_price_usd) })),
        el('div', null, el('span', { text: 'Last price' }), el('b', { text: fmtPrice(row.last_price_usd) })),
        el('div', null, el('span', { text: 'Peak multiple' }), el('b', { text: row.peak_multiple === null ? 'n/a' : row.peak_multiple.toFixed(2) + 'x' })),
        el('div', null, el('span', { text: 'Drawdown from peak' }), el('b', { text: row.drawdown_pct === null ? 'n/a' : row.drawdown_pct.toFixed(1) + '%' })),
        el('div', null, el('span', { text: 'Days alive' }), el('b', { text: row.days_alive + ' / 30' })),
        el('div', null, el('span', { text: 'FDV / reserve' }), el('b', { text: row.reserve_in_usd > 0 ? (row.fdv_usd / row.reserve_in_usd).toFixed(3) + 'x' : 'n/a' }))
      )
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'What to weigh' }),
      el('ul', { class: 'flags' }, riskFlags(row).map(function (f) {
        return el('li', { class: f.indexOf('No flag') === 0 ? 'good' : '', text: f });
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(banner());
    shell.appendChild(lede());
    shell.appendChild(controls());
    if (state.tab === 'launchpads') {
      shell.appendChild(launchpadsTable());
      shell.appendChild(curveChart());
    } else if (state.tab === 'survivors') {
      shell.appendChild(survivorsTable());
      shell.appendChild(modelPanel());
    } else {
      shell.appendChild(methodPanel());
    }
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
