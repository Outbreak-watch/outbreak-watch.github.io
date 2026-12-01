/* Outbreak Watch feed for the trip tool.
   Reads the live outbreak list from the Outbreak Watch page (../index.html, the same website) and turns it into
   extra rows for alerts.csv. The hand-kept alerts.csv is still read and always wins: an automated row is skipped
   when alerts.csv already has a row for the same country and disease.
   Automated rows are labelled in their detail text, and their review date is 8 days after the Outbreak Watch
   snapshot date, so the tool marks them STALE if the weekly update stops running.
   Also runs in Node for testing: module.exports = { feedFromHTML }. */
(function (root) {
  'use strict';

  // Disease keywords in an Outbreak Watch event title -> pathogen id in pathogens.csv.
  // Only listed diseases can add a pathogen to a stop; anything else becomes an information-only note.
  const DISEASES = [
    [/ebola|bundibugyo|sudan virus/i, 'ebola'], [/marburg/i, 'marburg'], [/lassa/i, 'lassa'],
    [/crimean|cchf/i, 'cchf'], [/mers/i, 'mers'], [/avian influenza a\((h5|h7)/i, 'avian_flu'],
    [/nipah/i, 'nipah'], [/plague/i, 'plague'], [/junin|argentine/i, 'junin'], [/machupo|bolivian/i, 'machupo'],
    [/chapare/i, 'chapare'], [/lujo/i, 'lujo'], [/andes|hantavirus/i, 'andes'], [/sfts|severe fever with thrombocytopenia/i, 'sfts'],
    [/yellow fever/i, 'yf'], [/chikungunya/i, 'chik'], [/dengue/i, 'dengue'], [/zika/i, 'zika'], [/oropouche/i, 'oropouche'],
    [/mpox/i, 'mpox'], [/measles/i, 'measles'], [/rift valley/i, 'rvf'], [/west nile/i, 'wnv'], [/japanese encephalitis/i, 'je'],
    [/mening/i, 'mening'], [/rabies/i, 'rabies'], [/sars\b/i, 'sars']
  ];
  // Outbreak Watch country names that differ from countries.csv names/aliases.
  const NAMES = { 'congo (democratic republic)': 'COD', 'congo': 'COG', 'united states': 'USA', 'south korea': 'KOR',
    'north korea': 'PRK', "côte d'ivoire": 'CIV' };

  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’`]/g, "'").trim();
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  function block(html, name) {
    const a = html.indexOf('/*' + name + '-START*/'), b = html.indexOf('/*' + name + '-END*/');
    if (a < 0 || b < a) throw new Error('Outbreak Watch block ' + name + ' not found');
    return html.slice(a, b);
  }

  // html: text of the Outbreak Watch page. countries: parsed countries.csv rows. manual: parsed alerts.csv rows.
  // hcidRows: parsed hcid_risk.csv rows. Returns { alerts, problems, asOf }.
  function feedFromHTML(html, countries, manual, hcidRows) {
    const SNAPSHOT = new Function(block(html, 'OUTBREAKS') + ';return SNAPSHOT;')();
    let HCID_ASOF = '';
    try { HCID_ASOF = new Function(block(html, 'HCID') + ';return HCID_ASOF;')(); } catch (e) { /* optional */ }

    const iso = {};
    countries.forEach(c => {
      iso[norm(c.name)] = c.iso3;
      String(c.aliases || '').split(';').map(norm).filter(Boolean).forEach(a => { if (!iso[a]) iso[a] = c.iso3; });
    });
    Object.keys(NAMES).forEach(k => { iso[norm(k)] = NAMES[k]; });

    const diseaseOf = text => { const m = DISEASES.find(d => d[0].test(text || '')); return m ? m[1] : ''; };
    const have = new Set((manual || []).map(r => norm(r.where) + '|' + (r.pathogen || diseaseOf(r.title))));

    const alerts = [], problems = [];
    const asOf = SNAPSHOT.asOf, review = addDays(asOf, 8);
    (SNAPSHOT.events || []).forEach(ev => {
      if (ev.status === 'ended') return;
      const dis = diseaseOf(ev.title);
      (ev.countries || []).forEach((name, i) => {
        const code = iso[norm(name)];
        if (!code) { problems.push(`Outbreak Watch feed: country "${name}" (event ${ev.id}) has no match in countries.csv`); return; }
        if (dis && have.has(norm(code) + '|' + dis)) return;   // the hand-kept alerts.csv already covers it
        const red = !!dis && i === 0 && ev.status === 'active' && !ev.sporadic;
        const status = ev.status === 'countdown' ? ' (countdown to end of outbreak)' : ev.sporadic ? ' (sporadic cases)' : '';
        const pts = (ev.points || []).slice(0, 2).join(' ');
        alerts.push({
          where: code, pathogen: red ? dis : '',
          title: ev.title + status + (ev.unverified ? ' – not fully confirmed' : '') + ' [automated feed]',
          detail: [ev.fig, pts].filter(Boolean).join('. ').replace(/\.\./g, '.') +
            ' [Automated from Outbreak Watch, not hand-checked: confirm with the source.]',
          date_checked: asOf, review_by: review,
          source_url: (ev.src && ev.src[0] && ev.src[0].u) || 'https://outbreak-watch.github.io/',
          auto: true
        });
      });
    });

    // HCID listing: this tool keeps its own detailed hcid_risk.csv. Warn if Outbreak Watch has seen a newer UKHSA update.
    if (HCID_ASOF && hcidRows && hcidRows.length) {
      const dates = hcidRows.map(r => { const m = /updated (\d{1,2} \w{3,9} \d{4})/.exec(r.source || ''); return m ? new Date(m[1] + ' UTC') : null; })
        .filter(d => d && !isNaN(d)).map(d => d.toISOString().slice(0, 10)).sort();
      const mine = dates[dates.length - 1];
      if (mine && HCID_ASOF > mine)
        problems.push(`HCID listing: UKHSA updated its country-specific risk page on ${HCID_ASOF}, but hcid_risk.csv is from ${mine}. Re-check hcid_risk.csv against the UKHSA page.`);
    }
    return { alerts, problems, asOf };
  }

  // Browser: fetch the Outbreak Watch page from the same site.
  async function OW_FEED(raw, url) {
    const r = await fetch(url || '../index.html', { cache: 'no-cache' });
    if (!r.ok) throw new Error('Outbreak Watch page ' + r.status);
    return feedFromHTML(await r.text(), raw.countries || [], raw.alerts || [], raw.hcid || []);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { feedFromHTML };
  else root.OW_FEED = OW_FEED;
})(typeof window !== 'undefined' ? window : this);
