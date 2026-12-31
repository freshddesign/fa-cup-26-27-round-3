(() => {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  CONFIG  (durations in seconds, delays in milliseconds)
   * ------------------------------------------------------------------ */
  const CFG = {
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    dataUrl: 'data/fa-cup-r3.json',
    factsUrl: 'data/facts.txt',            // your own extra facts, see the notes at the top of that file
    routesUrl: 'data/routes.json',         // road lines, filled in once by scripts/fetch-routes.mjs
    standingsUrl: 'data/standings.json',   // rewritten once a day by .github/workflows/deploy.yml
    focusZoomIn: 0.5,       // how much closer than the full map a selected tie is shown (0 = no zoom)
    stadiumZoom: 16,        // the "Stadium view" button
    stadiumDuration: 3,
    flyDuration: 1.8,       // time to move to the selected tie
    fitDuration: 3,         // back out to all ties
    tourDelayMs: 9000,      // time per tie in "Play tour"
  };

  const TZ = 'Europe/London';
  const LOCAL = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || TZ; } catch { return TZ; } })();   // the visitor's time zone, used for all kick-off times
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dtf = (o, tz) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: tz });
  const TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const mobile = () => matchMedia('(max-width:760px)').matches;
  // Not enough room for name labels on every pin: small circles only
  const roomy = () => { const s = map.getSize(); return !mobile() && s.x >= 860 && s.y >= 540; };
  const tiny = () => map.getZoom() < 8.5 && (!roomy() || map.getZoom() < 6.4);
  function sizeClasses() {
    const el = $('#map');
    el.classList.toggle('z-low', map.getZoom() < 8.5);
    el.classList.toggle('z-tiny', tiny());
    $('#legend').hidden = !roomy();
  }

  let map, data, matches = [], shown = [], table = {}, facts = {}, roads = {};
  const byId = new Map(), markers = new Map(), leaders = new Map();
  let atStadium = false, activeId = null, filter = 'all', listScroll = 0;
  let trip = null, tourTimer = null, tourList = [], tourIdx = 0;

  const FILTERS = [
    ['all', 'All ties', () => true],
    ['tv', 'On TV', (m) => m.tv.length > 0],
    ['bbc', 'BBC', (m) => m.tv.some((c) => c.startsWith('BBC'))],
    ['tnt', 'TNT Sports', (m) => m.tv.some((c) => c.startsWith('TNT Sports'))],
    ['london', 'London', (m) => m.home.city === 'London'],
    ['upset', 'Possible surprises', (m) => m.gap >= 2],
  ];

  /* ------------------------------ helpers ----------------------------- */
  function textOn(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#000033' : '#fff';
  }
  function badge(t, cls = '') {
    if (t.crest) return `<img class="badge ${cls}" src="${esc(t.crest)}" alt="" loading="lazy">`;
    return `<span class="badge ${cls}" style="--bg:${t.color};--fg:${textOn(t.color)}" aria-hidden="true">${esc(t.code)}</span>`;
  }
  // Turns [text](https://...) into a link. Works in facts.txt and in the texts in fa-cup-r3.json.
  const rich = (s) => esc(s).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  function parseFacts(txt) {
    const out = {}; let id = null;
    txt.split(/\r?\n/).forEach((line) => {
      const l = line.trim(), head = l.match(/^\[([a-z]{3}-[a-z]{3})\]/i);
      if (!l || l.startsWith('#')) return;
      if (head) { id = head[1].toLowerCase(); if (!data.matches.some((m) => m.id === id)) console.warn('facts.txt: unknown tie', id); return; }
      const f = l.match(/^[-*\u2013\u2022]\s*(?:([A-Z]{3}):\s*)?(.+)$/);
      if (!f || !id) { console.warn('facts.txt: line skipped:', l); return; }
      const known = f[1] && data.teams[f[1]];
      (out[id] ||= []).push({ team: known ? f[1] : null, text: known || !f[1] ? f[2] : `${f[1]}: ${f[2]}` });
    });
    return out;
  }
  const divOf = (t) => data.divisions[t.div];
  const row = (t) => table[t.code];
  const posShort = (t) => `${divOf(t).short}${row(t) ? ' ' + ordinal(row(t).pos) : ''}`;
  const posLong = (t) => `${divOf(t).name}${row(t) ? ', ' + ordinal(row(t).pos) : ''}`;
  const tvChips = (m) => (m.tv.length ? m.tv.map((c) => `<span class="tv${/^(BBC One|BBC Two|S4C|ITV|Channel)/.test(c) ? ' tv-free' : /^(HBO Max|BBC iPlayer|ITVX|discovery)/i.test(c) ? ' tv-stream' : ''}">${esc(c)}</span>`).join('') : '<span class="tv tv-none">Not live in the UK</span>');
  function notice(msg) { const n = $('#notice'); n.textContent = msg; n.hidden = false; setTimeout(() => (n.hidden = true), 9000); }

  function km(a, b) {
    const R = 6371, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const roadKm = (m) => (m.drive ? m.drive.km : m.km);
  function tripText(m) { const k = roadKm(m); return `${Math.round(k / 1.609344)} miles (${Math.round(k)} km)`; }
  function driveTime(m) {
    if (!m.drive) return '';
    const t = Math.max(5, Math.round(m.drive.min / 5) * 5), h = Math.floor(t / 60), r = t % 60;
    return [h ? `${h} h` : '', r ? `${r} min` : ''].filter(Boolean).join(' ');
  }
  // Google/OSRM encoded polyline, 5 decimals
  function decodeLine(str) {
    const out = []; let i = 0, lat = 0, lng = 0;
    const next = () => { let b, sh = 0, v = 0; do { b = str.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
    while (i < str.length) { lat += next(); lng += next(); out.push([lat / 1e5, lng / 1e5]); }
    return out;
  }

  /* -------------------------------- init ------------------------------ */
  async function init() {
    const get = async (u) => { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u); return r.json(); };
    try { data = await get(CFG.dataUrl); } catch { notice('Could not load the match data.'); return; }
    try { table = (await get(CFG.standingsUrl)).teams; } catch { table = {}; }   // the map still works without positions

    try { roads = await get(CFG.routesUrl); } catch { roads = {}; }                // without road lines a simple arc is drawn
    try { const f = await fetch(CFG.factsUrl, { cache: 'no-cache' }); if (f.ok) facts = parseFacts(await f.text()); } catch { /* optional file */ }
    Object.entries(data.teams).forEach(([code, t]) => (t.code = code));
    matches = data.matches.map((m) => {
      const date = new Date(m.kickoff), home = data.teams[m.home], away = data.teams[m.away];
      return {
        ...m, date, home, away, gap: Math.abs(home.div - away.div), km: km(home, away),
        dayKey: dtf({ year: 'numeric', month: '2-digit', day: '2-digit' }, LOCAL).format(date),
        dayLabel: dtf({ weekday: 'long', day: 'numeric', month: 'long' }, LOCAL).format(date),
        time: dtf(TIME, LOCAL).format(date),
      };
    }).sort((a, b) => a.date - b.date);
    matches.forEach((m) => byId.set(m.id, m));
    shown = matches;

    const a = matches[0].date, b = matches[matches.length - 1].date;
    $('#league-title').textContent = data.league.name;
    $('#league-sub').textContent = `${data.league.round}, ${dtf({ day: 'numeric' }, TZ).format(a)}-${dtf({ day: 'numeric', month: 'long', year: 'numeric' }, TZ).format(b)}`;
    const zone = LOCAL.split('/').pop().replace(/_/g, ' ');
    $('#tz').textContent = matches.every((m) => !ukTimeNote(m)) ? 'Kick-off times in UK time' : `Kick-off times in your time zone (${zone})`;
    $('#logo').addEventListener('error', (e) => { e.target.style.visibility = 'hidden'; }, { once: true });

    initMap(); renderChips(); renderLegend(); renderList(); addMarkers(); wire();
    countdown(); setInterval(countdown, 30000);
    zoomShown(false); sizeClasses(); spread();
  }

  function countdown() {
    const el = $('#countdown'), now = Date.now(), next = matches.find((m) => m.date > now);
    el.hidden = !next; if (!next) return;
    const min = Math.floor((next.date - now) / 60000), d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60);
    const n = (v, w) => `${v} ${w}${v === 1 ? '' : 's'}`;
    const left = d ? `${n(d, 'day')} ${n(h, 'hour')}` : h ? `${n(h, 'hour')} ${n(min % 60, 'minute')}` : n(Math.max(min, 1), 'minute');
    el.textContent = `${next === matches[0] ? 'First' : 'Next'} kick-off in ${left}`;
  }

  /* -------------------------------- map ------------------------------- */
  function initMap() {
    map = L.map('map', { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 220, minZoom: 5, maxZoom: 19 });
    L.control.zoom({ position: 'bottomright', zoomInTitle: 'Zoom in', zoomOutTitle: 'Zoom out' }).addTo(map);
    const attr = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, routes by <a href="https://project-osrm.org" target="_blank" rel="noopener">OSRM</a>';
    L.tileLayer(CFG.tileUrl, { maxZoom: 19, attribution: attr }).addTo(map);
    map.on('click', () => { if (activeId) showList(); });
    map.on('zoomstart', unspread);
    map.on('zoomend', () => { sizeClasses(); spread(); });
    $('#map').classList.add('z-low');
    // when the frame changes size, show the whole picture again
    new ResizeObserver(() => { map.invalidateSize(); if (!markers.size) return; if (activeId && !atStadium) fly(byId.get(activeId)); else if (!activeId) zoomShown(false); sizeClasses(); spread(); }).observe($('#map'));
  }

  function pinIcon(m) {
    return L.divIcon({
      className: 'pin-wrap', iconSize: [130, 64], iconAnchor: [65, 22],
      html: `<div class="pin${m.gap >= 2 ? ' is-upset' : ''}" data-id="${m.id}"><span class="pin-circle">${m.home.div}-${m.away.div}</span><span class="pin-label">${esc(m.home.code)}-${esc(m.away.code)}<span class="pin-t"> ${m.time}</span></span></div>`,
    });
  }
  function addMarkers() {
    matches.forEach((m) => {
      const mk = L.marker([m.home.lat, m.home.lng], { icon: pinIcon(m), alt: `${m.home.name} v ${m.away.name}`, riseOnHover: true }).addTo(map);
      mk.bindTooltip(`${esc(m.home.name)} v ${esc(m.away.name)}<br>${dtf({ weekday: 'short' }, LOCAL).format(m.date)} ${m.time}, ${m.tv.length ? esc(m.tv.join(', ')) : 'not live in the UK'}`, { direction: 'top', offset: [0, -24], className: 'tip' });
      mk.on('click', () => { stopTour(); select(m.id); });
      markers.set(m.id, mk);
      leaders.set(m.id, L.polyline([], { color: '#000033', weight: 1.5, opacity: 0.8, interactive: false }));
    });
  }

  /* Pins that would cover each other are pushed apart; a thin line leads back to the ground. */
  function unspread() {
    matches.forEach((m) => { markers.get(m.id)?.setLatLng([m.home.lat, m.home.lng]); leaders.get(m.id)?.remove(); });
  }
  function spread() {
    if (!markers.size) return;
    unspread();
    const low = map.getZoom() < 8.5, small = tiny();
    const W = small ? 33 : low ? 58 : 84, H = small ? 33 : low ? 51 : 70;
    const size = map.getSize();
    const P = shown.map((m) => { const p = map.latLngToContainerPoint([m.home.lat, m.home.lng]); return { m, x: p.x, y: p.y, ox: p.x, oy: p.y, fixed: m.id === activeId }; })
      .filter((p) => p.x > -200 && p.y > -200 && p.x < size.x + 200 && p.y < size.y + 200);
    for (let k = 0; k < 400; k++) {
      let hit = false;
      for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
        const a = P[i], b = P[j]; let dx = b.x - a.x, dy = b.y - a.y;
        const ox = W - Math.abs(dx), oy = H - Math.abs(dy);
        if (ox <= 0.5 || oy <= 0.5) continue;
        hit = true;
        const byX = ox < oy, amt = (byX ? ox : oy) * 0.5 + 0.2, sg = (byX ? dx : dy) >= 0 ? 1 : -1;
        const pa = a.fixed ? 0 : b.fixed ? 2 : 1, pb = b.fixed ? 0 : a.fixed ? 2 : 1;
        if (byX) { a.x -= sg * amt * pa; b.x += sg * amt * pb; } else { a.y -= sg * amt * pa; b.y += sg * amt * pb; }
      }
      if (!hit) break;
      if (k < 300) P.forEach((p) => { if (!p.fixed) { p.x += (p.ox - p.x) * 0.015; p.y += (p.oy - p.y) * 0.015; } });
    }
    P.forEach((p) => {
      if (Math.hypot(p.x - p.ox, p.y - p.oy) < 4) return;
      const ll = map.containerPointToLatLng([p.x, p.y]);
      markers.get(p.m.id).setLatLng(ll);
      if (!activeId) leaders.get(p.m.id).setLatLngs([[p.m.home.lat, p.m.home.lng], ll]).addTo(map);
    });
  }

  function zoomShown(animate = true) {
    const b = L.latLngBounds(shown.map((m) => [m.home.lat, m.home.lng]));
    const o = !roomy() ? { padding: [34, 34], maxZoom: 13 } : { paddingTopLeft: [240, 60], paddingBottomRight: [80, 60], maxZoom: 13 };   // room for the legend
    animate ? map.flyToBounds(b, { ...o, duration: CFG.fitDuration }) : map.fitBounds(b, o);
    markPins(null);
  }
  function markPins(id) {
    markers.forEach((mk, mid) => {
      const el = mk.getElement(), pin = el && $('.pin', el); if (!pin) return;
      pin.classList.toggle('is-active', mid === id);
      pin.classList.toggle('is-dim', !!id && mid !== id);
      mk.setZIndexOffset(mid === id ? 5000 : 0);
    });
    $$('.game').forEach((g) => g.classList.toggle('is-active', g.dataset.id === id));
  }

  /* ----------------------------- away trip ---------------------------- */
  function clearTrip() { if (trip) { trip.remove(); trip = null; } }
  function drawTrip(m) {
    clearTrip();
    const a = m.away, h = m.home; let pts = [];
    if (roads[m.id]) pts = decodeLine(roads[m.id]);
    else {
      const mx = (a.lng + h.lng) / 2 + (h.lat - a.lat) * 0.18, my = (a.lat + h.lat) / 2 - (h.lng - a.lng) * 0.11;
      for (let i = 0; i <= 40; i++) { const t = i / 40, u = 1 - t; pts.push([u * u * a.lat + 2 * u * t * my + t * t * h.lat, u * u * a.lng + 2 * u * t * mx + t * t * h.lng]); }
    }
    trip = L.layerGroup([
      L.polyline(pts, { color: '#fff', weight: 7, opacity: 0.9, interactive: false }),
      L.polyline(pts, { color: '#ED1C24', weight: 3.5, dashArray: '9 9', className: 'trip-line', interactive: false }),
      L.circleMarker([a.lat, a.lng], { radius: 5, color: '#fff', weight: 2, fillColor: '#ED1C24', fillOpacity: 1, interactive: false }),
      L.marker([a.lat, a.lng], { interactive: false, keyboard: false, zIndexOffset: 9000, icon: L.divIcon({ className: 'pin-wrap', iconSize: [150, 44], iconAnchor: [75, a.lat >= h.lat ? 52 : -8], html: `<div class="away-pin">${badge(a)}<span>${driveTime(m) || esc(a.name)}<small>${tripText(m)}</small></span></div>` }) }),
    ]).addTo(map);
  }
  // Moves only a little closer and stays as near to the full map as possible,
  // while both stadiums and the road between them are in view.
  function fly(m) {
    const small = !roomy(), size = map.getSize();
    const pad = small ? { l: 84, t: 62, r: 84, b: 58 } : { l: 250, t: 80, r: 100, b: 80 };   // room for the legend and buttons
    const room = L.point(pad.l + pad.r, pad.t + pad.b);
    const all = L.latLngBounds(matches.map((x) => [x.home.lat, x.home.lng]));
    const road = roads[m.id] ? L.latLngBounds(decodeLine(roads[m.id])) : L.latLngBounds([m.home.lat, m.home.lng], [m.away.lat, m.away.lng]);
    road.extend([m.home.lat, m.home.lng]).extend([m.away.lat, m.away.lng]);
    const zoom = Math.max(map.getMinZoom(), Math.min(map.getBoundsZoom(all, false, room) + CFG.focusZoomIn, map.getBoundsZoom(road, false, room)));
    const px = (ll) => map.project(ll, zoom), c = px(all.getCenter());
    c.x -= (pad.l - pad.r) / 2; c.y -= (pad.t - pad.b) / 2;
    const nw = px(road.getNorthWest()), se = px(road.getSouthEast());
    const keep = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
    c.x = keep(c.x, se.x + pad.r - size.x / 2, nw.x - pad.l + size.x / 2);
    c.y = keep(c.y, se.y + pad.b - size.y / 2, nw.y - pad.t + size.y / 2);
    map.flyTo(map.unproject(c, zoom), zoom, { duration: CFG.flyDuration });
  }

  /* ------------------------------- views ------------------------------ */
  function renderChips() {
    $('#chips').innerHTML = FILTERS.map(([k, label, fn]) => `<button type="button" class="chip${k === filter ? ' is-on' : ''}" data-f="${k}" aria-pressed="${k === filter}">${label} <i>${matches.filter(fn).length}</i></button>`).join('');
  }
  function renderLegend() {
    $('#legend').innerHTML = `<b>Division of each club</b><ol>${Object.entries(data.divisions).map(([n, d]) => `<li><i>${n}</i>${d.name}</li>`).join('')}</ol><p><i class="up"></i>Two or more divisions apart</p>`;
  }
  function setFilter(k) {
    stopTour(); filter = k;
    shown = matches.filter(FILTERS.find((f) => f[0] === k)[2]);
    const on = new Set(shown.map((m) => m.id));
    markers.forEach((mk, id) => { const has = map.hasLayer(mk); if (on.has(id) && !has) mk.addTo(map); if (!on.has(id) && has) { mk.remove(); leaders.get(id).remove(); } });
    renderChips(); renderList(); spread(); zoomShown(true);
    $('#view-list').scrollTop = 0;
  }

  function renderList() {
    let last = '', html = '';
    const side = (t) => `<span class="g-row">${badge(t)}<b>${esc(t.name)}</b><span class="g-pos">${posShort(t)}</span></span>`;
    shown.forEach((m) => {
      if (m.dayKey !== last) { last = m.dayKey; html += `<h2 class="day">${esc(m.dayLabel)}</h2>`; }
      html += `
        <button type="button" class="game" data-id="${m.id}" aria-label="${esc(m.home.name)} versus ${esc(m.away.name)}, ${m.time} your time">
          <span class="g-time">${m.time}</span>
          <span class="g-main"><span class="g-teams">${side(m.home)}${side(m.away)}</span>
          <span class="g-venue">${esc(m.home.venue)}, ${esc(m.home.city)}</span>
          <span class="g-tv">${tvChips(m)}</span></span>
        </button>`;
    });
    $('#list').innerHTML = html;
  }

  /* Button on the map: switches between the stadium and the trip view */
  function stadiumBtn(on) {
    atStadium = on;
    const b = $('#btnStadium'); b.hidden = !activeId;
    const label = on ? 'Back to map view' : 'Stadium view';
    $('span', b).textContent = label; b.title = label; b.setAttribute('aria-label', label);
  }
  function toggleStadium() {
    const m = byId.get(activeId); if (!m) return;
    if (atStadium) fly(m); else map.flyTo([m.home.lat, m.home.lng], CFG.stadiumZoom, { duration: CFG.stadiumDuration });
    stadiumBtn(!atStadium);
  }

  function closeDetail() { activeId = null; clearTrip(); stadiumBtn(false); $('#view-detail').hidden = true; $('#view-list').hidden = false; $('#view-list').scrollTop = listScroll; }
  function showList() { stopTour(); closeDetail(); zoomShown(true); $('#league-title').focus({ preventScroll: true }); }

  function select(id) {
    const m = byId.get(id); if (!m) return;
    if (!activeId) listScroll = $('#view-list').scrollTop;
    activeId = id;
    renderDetail(m);
    $('#view-list').hidden = true;
    $('#view-detail').hidden = false;
    $('#view-detail').scrollTop = 0;
    markPins(id); drawTrip(m); fly(m); stadiumBtn(false);
  }

  // UK time as a second line, only for visitors whose clock differs from the UK
  function ukTimeNote(m) {
    const day = { weekday: 'long', day: 'numeric', month: 'long' };
    const t = dtf(TIME, TZ).format(m.date), d = dtf(day, TZ).format(m.date);
    if (t === m.time && d === m.dayLabel) return '';
    return `<small>${t} UK time${d !== m.dayLabel ? ', ' + d : ''}</small>`;
  }
  // No origin parameter: Google Maps starts from the visitor's current location.
  const routeUrl = (m) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${m.home.venue}, ${m.home.city}, UK`)}`;

  function tableBlock(m) {
    const one = (t) => {
      const r = row(t); if (!r) return '';
      return `<div class="trow"><span class="pos">${r.pos}</span><span class="nm">${badge(t)}<span>${esc(t.name)}<small>${esc(divOf(t).name)}</small></span></span>
        <span class="num">${r.p}</span><span class="num">${r.gd > 0 ? '+' : ''}${r.gd}</span><span class="num pts">${r.pts}</span></div>`;
    };
    const rows = one(m.home) + one(m.away); if (!rows) return '';
    const as = [row(m.home), row(m.away)].filter(Boolean).map((r) => r.asOf).sort()[0];
    const when = dtf({ day: 'numeric', month: 'long' }, TZ).format(new Date(as));
    const note = Date.now() >= m.date ? `Positions before kick-off (${when})` : `Checked ${when}. Updated daily until kick-off.`;
    return `<section class="block"><h3>League position</h3><p class="note">${note}</p>
      <div class="trow head"><span>#</span><span>Club</span><span class="num">P</span><span class="num">GD</span><span class="num">Pts</span></div>${rows}</section>`;
  }

  function routeBlock(m) {
    const one = (t) => {
      if (!t.route) return `<div class="road"><p class="road-h">${badge(t)}<b>${esc(t.name)}</b></p><p class="muted">Enter the competition in this round.</p></div>`;
      return `<div class="road"><p class="road-h">${badge(t)}<b>${esc(t.name)}</b></p><ul>${t.route.map((r) => `<li><span class="rd">${esc(r.round)}</span><span class="op">${esc(r.opponent)} <small>${r.at === 'H' ? 'home' : 'away'}</small></span><span class="sc">${r.gf}-${r.ga}${r.pens ? `<small>${r.pens} pens</small>` : ''}</span></li>`).join('')}</ul></div>`;
    };
    if (!m.home.route && !m.away.route) return '';   // both start in the third round
    return `<section class="block"><h3>Road to the third round</h3>${one(m.home)}${one(m.away)}</section>`;
  }

  function factsBlock(m) {
    const list = facts[m.id]; if (!list) return '';
    return `<section class="block"><h3>More facts</h3><ul class="more">${list.map((f) => `<li>${f.team ? badge(data.teams[f.team]) : ''}<span>${rich(f.text)}</span></li>`).join('')}</ul></section>`;
  }

  function renderDetail(m) {
    const h = m.home, a = m.away;
    const team = (t) => `<div class="d-team">${badge(t, 'lg')}<h2>${esc(t.name)}</h2><small>${posLong(t)}</small></div>`;
    $('#detail-body').innerHTML = `
      <div class="d-head"><p>${esc(data.league.name)}, ${esc(data.league.round.toLowerCase())}</p></div>
      <div class="d-teams">${team(h)}<div class="d-vs" aria-hidden="true">v</div>${team(a)}</div>
      ${m.gap >= 2 ? `<p class="gap">${['', '', 'Two', 'Three', 'Four'][m.gap]} divisions apart</p>` : ''}
      <dl class="facts">
        <div><dt>Kick-off</dt><dd>${esc(m.dayLabel)}, ${m.time}${ukTimeNote(m)}</dd></div>
        <div><dt>Watch</dt><dd class="d-tv">${tvChips(m)}</dd></div>
        <div><dt>Stadium</dt><dd>${esc(h.venue)}, ${esc(h.city)}</dd></div>
        <div><dt>Away trip</dt><dd>${driveTime(m) ? driveTime(m) + ', ' : ''}${tripText(m)}<small>${m.drive ? 'By car' : 'Straight line'} from ${esc(a.venue)}${m.drive ? ', without traffic' : ''}</small></dd></div>
      </dl>
      <section class="block story"><h3>${esc(m.headline)}</h3><p class="lead">${rich(m.tie)}</p>
        ${m.stories.map((s) => { const t = data.teams[s.team]; return `<article>${badge(t)}<div><h4>${esc(s.title)}</h4><p>${rich(s.text)}</p></div></article>`; }).join('')}
      </section>
      ${factsBlock(m)}
      ${routeBlock(m)}
      ${tableBlock(m)}
      <a class="btn" href="${routeUrl(m)}" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 2l8 19-8-4-8 4z" fill="currentColor"/></svg>Route to the stadium</a>
      <p class="muted btn-note">Opens Google Maps with your location as the start.</p>`;
    if (!tourTimer) $('#closeDetail').focus({ preventScroll: true });
  }

  /* ------------------------------- tour: plays the ties in the current filter ------------------------------- */
  function stopTour() { if (!tourTimer) return; clearInterval(tourTimer); tourTimer = null; }
  function startTour() {
    tourList = shown.slice(); tourIdx = 0;
    const step = () => { if (tourIdx >= tourList.length) { showList(); return; } select(tourList[tourIdx++].id); };
    tourTimer = setInterval(step, CFG.tourDelayMs);
    step();
  }

  /* ----------------------------- fullscreen --------------------------- */
  function toggleFullscreen() {
    const d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) return (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    if (d.fullscreenEnabled || d.webkitFullscreenEnabled) return (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    // iPhone Safari and iframes without allowfullscreen: open the map as its own page
    window.open(location.href, '_blank', 'noopener');
  }

  /* ------------------------------- events ----------------------------- */
  function wire() {
    $('#list').addEventListener('click', (e) => { const g = e.target.closest('.game'); if (g) select(g.dataset.id); });
    $('#closeDetail').addEventListener('click', showList);
    $('#btnStadium').addEventListener('click', toggleStadium);
    $('#btnFull').addEventListener('click', toggleFullscreen);
    $('#btnReset').addEventListener('click', () => (activeId ? showList() : zoomShown(true)));
    $('#tourBtn').addEventListener('click', startTour);
    $('#chips').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) setFilter(c.dataset.f); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && activeId) showList(); });
    // any manual interaction ends the tour
    document.addEventListener('pointerdown', () => stopTour(), true);
    $('#stage').addEventListener('wheel', () => stopTour(), { capture: true, passive: true });
    ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, () => setTimeout(() => map.invalidateSize(), 150)));
  }

  init();
})();
