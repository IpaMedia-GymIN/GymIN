import { loadData, getSupa, fetchAll, PLAN_COLORS } from './data.js?v=__BUILD__';
import { templates } from './mailtemplates.js?v=__BUILD__';
import {
  loadInformative, informativaAttiva, loadEventi, registraEventi, eventiDaModulo, eventoRevoca,
  schedaPrivacyHtml, storicoHtml, informativaHtml, moduloSocioHtml, privacyFromRow,
} from './privacy.js?v=__BUILD__';
import { initImporta, renderImporta, contaDaVerificare } from './importa.js?v=__BUILD__';

const $ = (s, r = document) => r.querySelector(s);
const euro = (n) => '€ ' + Math.round(n).toLocaleString('it-IT');
// Nessun dato personale (email, telefono) nei log o nei messaggi di errore.
const redact = (v) => String(v ?? '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]').replace(/\+?\d[\d\s.-]{7,}\d/g, '[tel]');
const errMsg = (err) => redact(err?.message || err);
const fmtDate = (d) => new Date(d).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
// Escape HTML: ogni dato (soci, piani, log, email) inserito con innerHTML passa da qui.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const AV = ['#f4511e', '#2563eb', '#0d9488', '#7c3aed', '#db2777', '#0891b2', '#ca8a04', '#4f46e5'];

let DATA = null;
const MAILBOX = [];
const reminded = new Set();
const memState = { filter: 'Attivo', query: '', page: 1, PER: 9, expWindow: 7, sort: null };   // sort: null | 'asc' | 'desc' (scadenza)
let planFilter = 'attivo';
let socioMode = 'new';
let editSid = null;
let expWindow = 7;   // fascia "in scadenza" della dashboard
// fascia giorni alla scadenza: "In scadenza" = 0–7 (oltre è Attivo)
const EXP_BANDS = { 7: [0, 7] };
const inExpBand = (dleft, w) => { const [lo, hi] = EXP_BANDS[w]; return dleft >= lo && dleft <= hi; };
const expBandLabel = (w) => { const [lo, hi] = EXP_BANDS[w]; return lo ? `tra ${lo} e ${hi} giorni` : `entro ${hi} giorni`; };
// soci in scadenza: abbonamenti a tempo nella fascia expWindow + carnet con ingressi quasi esauriti (in fondo)
const expiringList = () => DATA.members.filter((m) => m.end && (m.plan.entrate ? m.stato === 'In scadenza' : inExpBand(m.dleft, expWindow)))
  .sort((a, b) => (!!a.plan.entrate - !!b.plan.entrate) || (a.dleft - b.dleft));

const ic = {
  euro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 7a7 7 0 1 0 0 10M5 10h8M5 14h8"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/></svg>',
  door: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>',
};

// ---------- helpers di stato ----------
let isAdmin = false;          // utente amministratore (vedi setupUser)
let sezioniNascoste = [];     // sezioni nascoste agli altri utenti (vedi caricaSezioni)
const addMonths = (d, m) => { const x = new Date(d); x.setMonth(x.getMonth() + m); return x; };
const giorniTo = (d) => { const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((new Date(d) - t) / 86400000); };
const statoDa = (dleft) => (dleft < 0 ? 'Scaduto' : dleft <= 7 ? 'In scadenza' : 'Attivo');
// stato che tiene conto dei carnet a consumo
const computeStato = (m) => m.plan.entrate ? (m.entrateResidue <= 0 ? 'Scaduto' : m.entrateResidue <= 1 ? 'In scadenza' : 'Attivo') : statoDa(m.dleft);
// testo colonna "Scadenza": data per gli abbonamenti a tempo, entrate residue per i carnet
const scadCell = (m) => m.stato === 'Senza abbonamento' || !m.end ? '<span style="color:var(--ink-3)">—</span>' : m.plan.entrate ? `${m.entrateResidue}/${m.plan.entrate} entrate` : fmtDate(m.end);
function nextTessera() {
  const nums = DATA.members.map((m) => +(String(m.id).match(/(\d+)/)?.[1] || 0));
  return 'GY-' + (Math.max(1200, ...nums) + 1);
}
// piani proponibili per un nuovo abbonamento: i disattivati restano solo nello storico
const activePlans = () => DATA.plans.filter((p) => p.attivo !== false);
function recomputePlans() {
  for (const p of DATA.plans) {
    const list = DATA.members.filter((m) => m.plan.name === p.name);
    p.count = list.length;
    p.active = list.filter((m) => m.stato === 'Attivo').length;
  }
}

// ---------- toast ----------
function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.innerHTML = `<span class="ti">${kind === 'warn' ? ic.alert : kind === 'mail' ? ic.mail : ic.check}</span><span>${esc(msg)}</span>`;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 3200);
}

// conferma non bloccante in basso a destra (sostituisce window.confirm, che su iPad/PWA può non aprirsi)
function askConfirm(msg, okLabel = 'Conferma', icon = ic.mail) {
  return new Promise((resolve) => {
    const t = document.createElement('div');
    t.className = 'toast ask'; t.setAttribute('role', 'alertdialog');
    t.innerHTML = `<span class="ti">${icon}</span><span>${msg}</span><div class="tact"><button type="button" class="btn-ghost" data-a="0">Annulla</button><button type="button" class="btn-sm" data-a="1">${okLabel}</button></div>`;
    const done = (v) => { t.classList.add('out'); setTimeout(() => t.remove(), 300); resolve(v); };
    t.addEventListener('click', (e) => { const b = e.target.closest('button[data-a]'); if (b) done(b.dataset.a === '1'); });
    $('#toasts').appendChild(t);
    t.querySelector('[data-a="1"]').focus();
  });
}

// ---------- tooltip istantaneo (data-tip) ----------
const tipEl = document.createElement('div');
tipEl.className = 'tip'; tipEl.hidden = true;
document.body.appendChild(tipEl);
function showTip(el) {
  // niente tooltip sulle voci di menu: al passaggio del mouse la barra si espande e mostra le etichette
  if (el.classList.contains('nav')) return;
  const txt = el.getAttribute('data-tip'); if (!txt) return;
  tipEl.textContent = txt; tipEl.hidden = false;
  const r = el.getBoundingClientRect();
  const below = r.top < 46;
  tipEl.dataset.pos = below ? 'below' : 'above';
  tipEl.style.left = (r.left + r.width / 2) + 'px';
  tipEl.style.top = (below ? r.bottom + 8 : r.top - 8) + 'px';
}
const hideTip = () => { tipEl.hidden = true; };
// logo: se l'immagine non si carica resta il simbolo SVG (al posto di onerror inline, bloccato dalla CSP)
document.querySelectorAll('.mark.logo img').forEach((img) => {
  const ko = () => img.parentNode.classList.remove('logo');
  if (img.complete && !img.naturalWidth) ko(); else img.addEventListener('error', ko);
});
document.addEventListener('mouseover', (e) => { const el = e.target.closest('[data-tip]'); if (el) showTip(el); });
document.addEventListener('mouseout', (e) => { const el = e.target.closest('[data-tip]'); if (el && !el.contains(e.relatedTarget)) hideTip(); });
document.addEventListener('click', hideTip, true);
window.addEventListener('scroll', hideTip, true);

// ---------- rendering base ----------
function sparkline(data, color) {
  const w = 82, h = 34, mx = Math.max(...data), mn = Math.min(...data);
  const pts = data.map((v, i) => [i / (data.length - 1) * w, h - 2 - ((v - mn) / (mx - mn || 1)) * (h - 6)]);
  const d = 'M' + pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="${d} L${w},${h} L0,${h} Z" fill="${color}" opacity=".12"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${pts.at(-1)[0].toFixed(1)}" cy="${pts.at(-1)[1].toFixed(1)}" r="2.6" fill="${color}"/></svg>`;
}
function kpi(label, icon, bg, col, val, trend, tclass, spark) {
  return `<div class="kpi"><div class="klabel"><span class="kbadge" style="background:${bg};color:${col}">${icon}</span>${label}</div>
    <div class="kval num">${val}</div><div class="ktrend"><span class="${tclass}">${trend}</span></div>${spark || ''}</div>`;
}
const tagFor = (s) => s === 'Attivo' ? '<span class="tag g">Attivo</span>' : s === 'In scadenza' ? '<span class="tag w">In scadenza</span>' : s === 'Senza abbonamento' ? '<span class="tag n">Senza abbonamento</span>' : '<span class="tag b">Scaduto</span>';
// badge "UP": anagrafica toccata dall'import abbonamenti (soci.aggiornato_da_import)
const upBadge = (m) => (m && m.importUp ? ' <span class="tag g up" data-tip="Aggiornato da import">UP</span>' : '');
const who = (m) => `<div class="who" data-member="${m.sid}" role="button" tabindex="0" data-tip="Apri scheda socio"><div class="av" style="background:${m.av}">${esc(initials(m.nome))}</div><div><b>${esc(m.nome)}${upBadge(m)}</b><span>${esc(m.id)}</span></div></div>`;
const zapSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/></svg>';
const refreshSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>';
const mailSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>';
const doorSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>';
const cardSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/></svg>';
const trashSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';
const editSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
// stessi pulsanti-icona usati sia in tabella sia nella scheda socio
const actionIcons = (m) => `<button class="ibtn edit" data-edit="${m.sid}" data-tip="Modifica dati" aria-label="Modifica dati">${editSvg}</button><button class="ibtn remind" data-remind="${m.sid}" data-tip="Invia promemoria" aria-label="Invia promemoria">${mailSvg}</button><button class="ibtn quick" data-quickrenew="${m.sid}" data-tip="Rinnovo rapido · mantiene il piano" aria-label="Rinnovo rapido">${zapSvg}</button><button class="ibtn full" data-renew="${m.sid}" data-tip="Rinnova · scegli il piano" aria-label="Rinnova con opzioni">${refreshSvg}</button>${m.plan.entrate ? `<button class="ibtn entry" data-entry="${m.sid}" data-tip="Registra ingresso · scala un'entrata" aria-label="Registra ingresso">${doorSvg}</button>` : ''}<button class="ibtn pay" data-payments="${m.sid}" data-tip="Visualizza pagamenti" aria-label="Visualizza pagamenti">${cardSvg}</button>`;
const actionsCell = (m) => `<td><div class="actions-cell">${actionIcons(m)}</div></td>`;

function renderDashboard() {
  const { revenue } = DATA;
  const members = DATA.members.filter((m) => m.stato !== 'Senza abbonamento');
  const attivi = members.filter((m) => m.stato === 'Attivo');
  const scad = members.filter((m) => m.stato === 'In scadenza');
  const scaduti = members.filter((m) => m.stato === 'Scaduto');
  const rev = revenue.map((r) => r.value);
  const cur = rev.at(-1), prev = rev.at(-2) || cur;
  const growth = prev ? ((cur - prev) / prev * 100) : 0;

  $('#kpis').innerHTML =
    kpi('Fatturato (mese)', ic.euro, 'var(--accent-soft)', 'var(--accent-ink)', euro(cur), `${growth >= 0 ? '↑' : '↓'} ${Math.abs(growth).toFixed(1)}% vs mese prec.`, growth >= 0 ? 'trend-up' : 'trend-dn', sparkline(rev.slice(6), 'var(--accent)')) +
    kpi('Contratti attivi', ic.users, 'var(--good-bg)', 'var(--good)', attivi.length, `${(attivi.length / members.length * 100).toFixed(0)}% dei soci`, 'trend-up', '') +
    kpi('In scadenza (7gg)', ic.alert, 'var(--warn-bg)', 'var(--warn)', scad.length, 'Da contattare per rinnovo', '', '') +
    kpi('Contratti scaduti', ic.door, 'var(--bad-bg)', 'var(--bad)', scaduti.length, 'Recuperabili con win-back', '', '');

  const expAll = expiringList();
  const exp = expAll.slice(0, 12);
  $('#exp-title').textContent = `In scadenza ${expBandLabel(expWindow)}`;
  $('#exp-sub').textContent = `${expAll.length} ${expAll.length === 1 ? 'socio' : 'soci'} · da contattare per il rinnovo`;
  document.querySelectorAll('#exp-filters .chip').forEach((c) => c.classList.toggle('active', +c.dataset.w === expWindow));
  $('#expiring tbody').innerHTML = exp.map((m) => `<tr><td>${who(m)}</td><td><span class="plan-pill">${esc(m.plan.name)}</span></td><td class="mono">${m.plan.entrate ? scadCell(m) : `${fmtDate(m.end)} <span style="color:var(--warn);font-weight:600">· ${m.dleft}gg</span>`}</td><td class="mono">${euro(m.plan.price)}</td>${actionsCell(m)}</tr>`).join('') || `<tr><td colspan="5" style="text-align:center;color:var(--ink-3);padding:20px">Nessun socio in scadenza ${expBandLabel(expWindow)}</td></tr>`;
}

function renderMembers() {
  const list = DATA.members.filter((m) => {
    const mf = memState.filter === 'all' || (memState.filter === 'In scadenza' && m.end && !m.plan.entrate
      ? inExpBand(m.dleft, memState.expWindow)
      : m.stato === memState.filter);
    const q = (memState.query || '').toLowerCase();
    const nome = (m.nome || '').toLowerCase();
    const email = (m.email || '').toLowerCase();
    const id = String(m.id || '').toLowerCase();
    const mailQuery = !q || nome.includes(q) || email.includes(q) || id.includes(q);
    return mf && mailQuery;
  });
  if (memState.sort) {                         // ordina per scadenza; soci senza scadenza sempre in fondo
    const dir = memState.sort === 'asc' ? 1 : -1;
    const t = (m) => (m.stato !== 'Senza abbonamento' && m.end ? new Date(m.end).getTime() : null);
    list.sort((a, b) => { const x = t(a), y = t(b); return x === null ? (y === null ? 0 : 1) : y === null ? -1 : (x - y) * dir; });
  }
  $('#sort-scad').textContent = memState.sort === 'asc' ? ' ▲' : memState.sort === 'desc' ? ' ▼' : ' ⇅';
  const pages = Math.max(1, Math.ceil(list.length / memState.PER));
  if (memState.page > pages) memState.page = pages;
  const slice = list.slice((memState.page - 1) * memState.PER, memState.page * memState.PER);
  $('#memtable tbody').innerHTML = slice.map((m) => `<tr><td>${who(m)}</td><td class="mono">${esc(m.id)}</td><td><span class="plan-pill">${esc(m.plan.name)}</span></td><td class="mono">${fmtDate(m.start)}</td><td class="mono">${scadCell(m)}</td><td>${tagFor(m.stato)}</td>${actionsCell(m)}</tr>`).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--ink-3);padding:28px">Nessun socio trovato</td></tr>';
  $('#memcount').textContent = `${list.length} soci · pagina ${memState.page} di ${pages}`;
  let pg = `<button ${memState.page === 1 ? 'disabled' : ''} data-p="prev">‹</button>`;
  for (let i = 1; i <= pages && i <= 6; i++) pg += `<button class="${i === memState.page ? 'active' : ''}" data-p="${i}">${i}</button>`;
  pg += `<button ${memState.page === pages ? 'disabled' : ''} data-p="next">›</button>`;
  $('#mempager').innerHTML = pg;
}

function renderPlans() {
  const { plans } = DATA;
  const list = plans.filter((p) => {
    if (planFilter === 'attivo') return p.attivo !== false;
    if (planFilter === 'disattivo') return p.attivo === false;
    return true;
  });

  $('#plans').innerHTML = list.map((p) => `<div class="plancard${p.name === 'Annuale' ? ' feat' : ''}">${p.name === 'Annuale' ? '<div class="ribbon">Più venduto</div>' : ''}
    <h3>${esc(p.name)}</h3><div class="price num">${euro(p.price)}</div>
    <div class="sub-metric"><span>Soci attivi</span><b class="num">${p.active} / ${p.count}</b></div>
    <div class="sub-metric"><span>Durata</span><b>${p.dur} ${p.dur === 1 ? 'mese' : 'mesi'}</b></div>
    ${p.entrate ? `<div class="sub-metric"><span>Entrate</span><b>${p.entrate} ticket</b></div>` : ''}
    ${!p.attivo ? `<div class="sub-metric"><span>Stato</span><b style="color:var(--warn)">Disattivo</b></div>` : ''}
    <div style="margin-top:16px;display:flex;justify-content:flex-end"><button class="btn-row" data-plan-edit="${p.id || p.name}">Modifica</button></div>
    </div>`).join('') || '<div style="grid-column:1/-1;text-align:center;color:var(--ink-3);padding:28px;border:1px dashed var(--line);border-radius:12px">Nessun piano trovato per questo filtro.</div>';

  const mrr = plans.filter((p) => planFilter === 'all' || (planFilter === 'attivo' ? p.attivo !== false : p.attivo === false ? false : true)).map((p) => ({ p, v: p.active * p.mcost }));
  const tot = mrr.reduce((a, b) => a + b.v, 0), mx = Math.max(...mrr.map((m) => m.v), 1);
  $('#mrr-tot').textContent = 'MRR totale: ' + euro(tot);
  $('#mrrchart').innerHTML = mrr.map((m) => `<div class="distrow"><span class="dl">${esc(m.p.name)}</span><div class="track"><div class="fill" style="width:${(m.v / mx * 100).toFixed(0)}%;background:${m.p.color}"></div></div><span class="dv">${euro(m.v)}</span></div>`).join('') || '<div style="padding:14px 0;color:var(--ink-3)">Nessun dato per il filtro attuale.</div>';
}

function renderAccessi() {
  $('#acctable tbody').innerHTML = DATA.accessi.map((a) => `<tr><td class="mono" style="font-weight:600">${esc(a.time)}</td><td><div class="who"><div class="av" style="background:${a.av}">${esc(initials(a.nome))}</div><div><b>${esc(a.nome)}${upBadge(a)}</b><span>${esc(a.id)}</span></div></div></td><td><span class="plan-pill">${esc(a.plan)}</span></td><td class="mono">${esc(a.ing)}</td><td>${a.ok ? (a.warnScad ? '<span class="tag w">Valido · in scadenza</span>' : '<span class="tag g">Valido</span>') : '<span class="tag b">Negato</span>'}</td></tr>`).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--ink-3);padding:24px">Nessun ingresso registrato</td></tr>';
}

function renderPosta() {
  $('#c-posta').textContent = MAILBOX.length || '';
  $('#posta tbody').innerHTML = MAILBOX.map((m, i) => `<tr data-i="${i}" style="cursor:pointer"><td class="mono">${m.when.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</td><td><span class="plan-pill">${esc(m.tipoLabel)}</span></td><td><b>${esc(m.nome)}</b><br><span style="color:var(--ink-3);font-size:12px">${esc(m.destinatario)}</span></td><td>${esc(m.subject)}</td><td>${m.channel === 'real' ? '<span class="tag g">Reale</span>' : m.channel === 'mailpit' ? '<span class="tag g">Mailpit</span>' : '<span class="tag w">Anteprima</span>'}</td></tr>`).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--ink-3);padding:28px">Nessuna mail inviata. Aggiungi un socio o invia i promemoria di rinnovo.</td></tr>';
}

async function canManagePlans() {
  const supa = await getSupa();
  if (!supa) return false;
  const { data: { user }, error } = await supa.auth.getUser();
  if (error || !user) return false;
  return (user.app_metadata?.role === 'admin') || (user.user_metadata?.role === 'admin');
}

function renderAll() {
  $('#c-mem').textContent = DATA.members.length;
  renderDashboard(); renderMembers(); renderPlans(); renderAccessi(); renderPosta();
}

// ---------- CONFIG RUNTIME / SETTINGS ----------
// ambiente di test (stesso dominio della produzione): impostazioni salvate a parte, mai mescolate
const SETTINGS_STORAGE_KEY = window.GYMIN_CONFIG?.ENV === 'test' ? 'gymin-settings-test' : 'gymin-settings';

function loadSettingsFromStorage() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}
function applyStoredConfig() {
  const stored = loadSettingsFromStorage();
  const base = window.GYMIN_CONFIG || {};
  window.GYMIN_CONFIG = { ...base, ...stored };
}
function saveSettingsToStorage(next) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  window.GYMIN_CONFIG = { ...(window.GYMIN_CONFIG || {}), ...next };
}
function resetSettingsToDefault() {
  try { localStorage.removeItem(SETTINGS_STORAGE_KEY); } catch {}
  const base = window.GYMIN_CONFIG || {};
  window.GYMIN_CONFIG = { ...base };
  populateSettingsForm();
  toast('Impostazioni ripristinate ai valori di default', 'warn');
}
function populateSettingsForm() {
  const cfg = { ...(window.GYMIN_CONFIG || {}), ...loadSettingsFromStorage() };
  $('#s-mailpit-url').value = cfg.MAILPIT_URL || '';
  $('#s-mailer-api-url').value = cfg.MAILER_API_URL || '';
  $('#s-mailer-api-key').value = cfg.MAILER_API_KEY || '';
  $('#s-contatti').value = contattiRule(cfg);
}
function openSettingsModal() {
  populateSettingsForm();
  $('#s-sezioni-box').hidden = !isAdmin;
  $('#s-licenza-box').hidden = !isAdmin;
  $('#s-report-box').hidden = !isAdmin;
  $('#s-report-ora').required = isAdmin;
  $('#s-report-ora').value = reportOra;
  $('#s-qr-box').hidden = !isAdmin;
  $('#s-qr-attivo').checked = qrAttivo;
  $('#s-term-box').hidden = !isAdmin;
  $('#s-term-shelly').value = termImp.shelly_url || '';
  $('#s-term-cam').value = termImp.fotocamera || '';
  $('#s-licenza').value = isoToLocalInput(licenzaScadenza);
  $('#s-sezioni').innerHTML = SEZIONI.map(([k, t]) => `<label style="display:flex;align-items:center;gap:8px;font-size:13.5px;cursor:pointer">
    <input type="checkbox" data-sez="${k}" ${sezioniNascoste.includes(k) ? '' : 'checked'}> ${t}</label>`).join('');
  openModal('modal-settings');
}
async function saveSettingsFromModal(e) {
  e.preventDefault();
  const form = {
    MAILPIT_URL: $('#s-mailpit-url').value.trim(),
    MAILER_API_URL: $('#s-mailer-api-url').value.trim(),
    MAILER_API_KEY: $('#s-mailer-api-key').value.trim(),
    CONTATTI_OBBLIGATORI: $('#s-contatti').value,
  };
  saveSettingsToStorage(form);
  if (isAdmin && !(await salvaSezioni())) return;
  if (isAdmin && !(await salvaLicenza())) return;
  if (isAdmin && !(await salvaReportOra())) return;
  if (isAdmin && !(await salvaQrAttivo())) return;
  if (isAdmin && !(await salvaTerminale())) return;
  closeModal('modal-settings');
  applyContattiRule();
  toast(isAdmin ? 'Impostazioni salvate' : 'Impostazioni salvate nel browser', 'mail');
}

applyStoredConfig();

// Recapiti obbligatori per il socio: 'uno' (default) | 'email' | 'telefono' | 'entrambi' | 'nessuno'
const CONTATTI_RULES = {
  uno: { tel: false, email: false, hint: '** almeno uno tra telefono ed email' },
  email: { tel: false, email: true, hint: '** email obbligatoria' },
  telefono: { tel: true, email: false, hint: '** telefono obbligatorio' },
  entrambi: { tel: true, email: true, hint: '** telefono ed email obbligatori' },
  nessuno: { tel: false, email: false, hint: '' },
};
const contattiRule = (cfg = window.GYMIN_CONFIG || {}) => (CONTATTI_RULES[cfg.CONTATTI_OBBLIGATORI] ? cfg.CONTATTI_OBBLIGATORI : 'uno');
function applyContattiRule() {
  const key = contattiRule(), rule = CONTATTI_RULES[key];
  const mark = (wrap, on) => { $(wrap).classList.toggle('req-alt', on); $(`${wrap} label i`).hidden = !on; };
  mark('#f-tel-wrap', key === 'uno' || rule.tel);
  mark('#f-email-wrap', key === 'uno' || rule.email);
  $('#f-contatti-hint').textContent = rule.hint;
  $('#f-contatti-hint').hidden = !rule.hint;
}

// ---------- MAIL ----------
async function toMailpit(mail) {
  const url = window.GYMIN_CONFIG && window.GYMIN_CONFIG.MAILPIT_URL;
  if (!url) return false;
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/api/v1/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ From: { Email: 'no-reply@gymin.local', Name: 'GymIN' }, To: [{ Email: mail.destinatario }], Subject: mail.subject, HTML: mail.html }),
    });
    return r.ok;
  } catch { return false; }
}
let selectedMailIndex = 0;

async function sendMail({ tipo, tipoLabel, member, subject, html }) {
  const mail = { tipo, tipoLabel, nome: member.nome, destinatario: member.email, subject, html, when: new Date(), channel: 'preview' };
  if (await toMailpit(mail)) mail.channel = 'mailpit';
  MAILBOX.unshift(mail);
  selectedMailIndex = 0;
  renderPosta();
  return mail;
}
async function sendRealMail() {
  const cfg = window.GYMIN_CONFIG || {};
  const url = cfg.MAILER_API_URL;
  const mail = MAILBOX[selectedMailIndex] || MAILBOX[0];
  if (!url) { toast('Configura MAILER_API_URL in config.js per usare il canale reale.', 'warn'); return; }
  if (!mail) { toast('Nessuna mail in coda da inviare.', 'warn'); return; }

  try {
    // la funzione send-mail accetta solo lo staff autenticato: si invia il token della sessione
    const supa = await getSupa();
    const { data: { session } = {} } = supa ? await supa.auth.getSession() : {};
    if (!session?.access_token) throw new Error('Sessione scaduta: rientra per inviare email reali.');
    const headers = buildMailerHeaders(cfg, session.access_token);
    const r = await fetch(url.replace(/\/$/, ''), {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: mail.destinatario, subject: mail.subject, html: mail.html, tipo: mail.tipo, rif: `${mail.tipo}:${Date.now()}` }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Invio reale non riuscito');
    mail.channel = 'real';
    renderPosta();
    toast(`Email reale inviata a ${mail.destinatario}`, 'mail');
  } catch (err) {
    toast(err.message || 'Invio reale fallito', 'error');
  }
}
function clearPosta() {
  if (!MAILBOX.length) { toast('La posta è già vuota', 'warn'); return; }
  MAILBOX.length = 0;
  reminded.clear();
  renderPosta();
  toast('Posta svuotata');
}
function openMailPreview(i) {
  const m = MAILBOX[i]; if (!m) return;
  selectedMailIndex = i;
  $('#mail-subject').textContent = m.subject;
  $('#mail-to').textContent = m.destinatario;
  $('#mailframe').srcdoc = m.html;
  openModal('modal-mail');
}
async function sendReminderTo(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  if (!m.email) { toast('Il socio non ha un indirizzo email', 'warn'); return; }
  if (!(await askConfirm(`Inviare 1 mail di promemoria a <b>${esc(m.nome)}</b> (${esc(m.email)})?`, 'Invia'))) return;
  const { subject, html } = templates.rinnovo(m, Math.max(0, m.dleft));
  const mail = await sendMail({ tipo: 'rinnovo', tipoLabel: 'Rinnovo', member: m, subject, html });
  reminded.add(m.sid);
  toast(mail.channel === 'mailpit' ? `Promemoria inviato a Mailpit · ${m.email}` : `Promemoria generato (anteprima) · ${m.nome}`, 'mail');
}
// QR d'ingresso: tessera di tipo 'qr' creata da staff_qr_socio() e inviata via email.
// Se il socio ha già un QR, si può reinviare lo stesso oppure rigenerarlo (il vecchio smette di funzionare).
async function inviaQrIngresso(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  if (!m.email) { toast('Il socio non ha un indirizzo email', 'warn'); return; }
  if (!(await askConfirm(`Inviare il QR d'ingresso a <b>${esc(m.nome)}</b> (${esc(m.email)})?`, 'Invia'))) return;
  try {
    const supa = await getSupa();
    if (!supa) throw new Error('database non disponibile');
    let { data, error } = await supa.rpc('staff_qr_socio', { p_socio_id: m.sid, p_rigenera: false });
    if (error) throw error;
    if (!data.nuovo && await askConfirm('Il socio ha già un QR. Vuoi <b>generarne uno nuovo</b>? Il vecchio smetterà subito di funzionare. Con <i>Annulla</i> si reinvia quello attuale.', 'Nuovo QR')) {
      ({ data, error } = await supa.rpc('staff_qr_socio', { p_socio_id: m.sid, p_rigenera: true }));
      if (error) throw error;
    }
    const codice = data.codice;
    const { subject, html } = templates.qrIngresso(m, codice);
    const mail = await sendMail({ tipo: 'qr', tipoLabel: 'QR ingresso', member: m, subject, html });
    if ((window.GYMIN_CONFIG || {}).MAILER_API_URL) await sendRealMail();
    else toast(mail.channel === 'mailpit' ? `QR inviato a Mailpit · ${m.email}` : `QR generato (anteprima in Posta) · ${m.nome}`, 'mail');
    // l'email con il QR si apre subito: si vede cosa riceve il socio e si può già provare al terminale
    closeModal('modal-scheda');
    openMailPreview(MAILBOX.indexOf(mail));
  } catch (err) {
    console.error(errMsg(err));
    toast(`QR non inviato: ${errMsg(err)}`, 'warn');
  }
}
async function sendReminders() {
  const list = expiringList().filter((m) => m.email && !reminded.has(m.sid));
  if (!list.length) { toast('Nessun nuovo promemoria da inviare', 'warn'); return; }
  if (!(await askConfirm(`Stai per inviare <b>${list.length}</b> mail di promemoria. Confermi?`, 'Invia'))) return;
  for (const m of list) {
    const { subject, html } = templates.rinnovo(m, Math.max(0, m.dleft));
    await sendMail({ tipo: 'rinnovo', tipoLabel: 'Rinnovo', member: m, subject, html });
    reminded.add(m.sid);
  }
  const real = !!(window.GYMIN_CONFIG && window.GYMIN_CONFIG.MAILPIT_URL);
  toast(`${list.length} promemoria di rinnovo ${real ? 'inviati a Mailpit' : 'generati (anteprima)'}`, 'mail');
}

// ---------- MODALI ----------
function openModal(id) { $('#' + id).hidden = false; document.body.style.overflow = 'hidden'; }
function closeModal(id) { $('#' + id).hidden = true; document.body.style.overflow = ''; }

function openSocioModal(mode = 'new', sid = null) {
  if (!DATA || !Array.isArray(DATA.plans) || !Array.isArray(DATA.members)) {
    toast('Dati non ancora pronti: aspetta il caricamento dell’anagrafica.', 'warn');
    return;
  }
  socioMode = mode; editSid = sid;
  $('#socioform').reset();
  socioError('');
  $('#socio-dup').hidden = true;
  $('#f-piano').innerHTML = activePlans().map((p) => `<option value="${esc(p.name)}">${esc(p.name)} — ${euro(p.price)} · ${p.dur} mese/i</option>`).join('');
  const isNew = mode === 'new';
  $('#socio-title').textContent = isNew ? 'Nuovo socio' : 'Modifica socio';
  $('#socio-sub').textContent = isNew ? 'Anagrafica + primo abbonamento' : 'Aggiorna i dati anagrafici';
  $('#socio-submit').textContent = isNew ? 'Aggiungi socio' : 'Salva modifiche';
  $('#socio-abbsection').hidden = !isNew;
  applyContattiRule();
  closeModal('modal-scheda');
  if (isNew) {
    $('#f-inizio').value = new Date().toISOString().slice(0, 10);
    $('#f-consenso').checked = true;
  } else {
    const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
    const set = (id, v) => { $(id).value = v || ''; };
    set('#f-nome', m.firstName || m.nome.split(' ')[0]);
    set('#f-cognome', m.lastName || m.nome.split(' ').slice(1).join(' '));
    set('#f-email', m.email); set('#f-tel', m.telefono);
    set('#f-sesso', m.sesso); set('#f-nascita', m.dataNascita); set('#f-cf', m.cf);
    set('#f-indirizzo', m.indirizzo); set('#f-citta', m.citta); set('#f-cap', m.cap);
    set('#f-note', m.note);
    $('#f-consenso').checked = !!m.consenso;
  }
  openModal('modal-socio');
  setTimeout(() => $('#f-nome').focus(), 50);
}
function readSocioForm() {
  const nome = $('#f-nome').value.trim(), cognome = $('#f-cognome').value.trim();
  return {
    firstName: nome, lastName: cognome, nome: `${nome} ${cognome}`,
    email: $('#f-email').value.trim().toLowerCase(), telefono: $('#f-tel').value.trim(),
    sesso: $('#f-sesso').value, dataNascita: $('#f-nascita').value, cf: $('#f-cf').value.trim().toUpperCase(),
    indirizzo: $('#f-indirizzo').value.trim(), citta: $('#f-citta').value.trim(), cap: $('#f-cap').value.trim(),
    note: $('#f-note').value.trim(), consenso: $('#f-consenso').checked,
  };
}

// ---------- Supabase: soci e abbonamenti ----------
// Nessuna funzione qui sovrascrive un socio esistente con i dati di un altro:
// se l'email è già usata si blocca e l'operatore sceglie dalla schermata "Record già presente".
async function findSocioByEmail(supa, email, excludeId = null) {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) return null;
  let query = supa.from('soci').select('id,nome,cognome,email,tessera').eq('email', clean);
  if (excludeId) query = query.neq('id', excludeId);
  const { data, error } = await query.limit(1);
  if (error) throw error;
  return data && data.length ? data[0] : null;
}
const emailTakenError = () => new Error('Record già presente: l’email indicata è già usata da un altro socio.');

const socioPayload = (f) => ({
  nome: f.firstName,
  cognome: f.lastName,
  email: f.email || null,
  telefono: f.telefono || null,
  data_nascita: f.dataNascita || null,
  sesso: f.sesso || null,
  codice_fiscale: f.cf || null,
  indirizzo: f.indirizzo || null,
  citta: f.citta || null,
  cap: f.cap || null,
  note: f.note || null,
  consenso_mail: !!f.consenso,
});

async function insertSocio(supa, f, tessera) {
  const taken = await findSocioByEmail(supa, f.email);
  if (taken) throw emailTakenError(taken);
  const { data, error } = await supa.from('soci').insert({ ...socioPayload(f), tessera: tessera || null }).select('id,tessera').single();
  if (error) throw error;
  return data;
}

async function updateSocio(supa, sid, f) {
  const taken = await findSocioByEmail(supa, f.email, sid);
  if (taken) throw emailTakenError(taken);
  const { error } = await supa.from('soci').update(socioPayload(f)).eq('id', sid);
  if (error) throw error;
}

// Nuovo abbonamento (+ pagamento) per un socio già salvato.
async function insertAbbonamento(supa, socioId, plan, start, end, metodo = 'contanti', importo = plan.price) {
  const planLookup = plan.id ? { key: 'id', value: plan.id } : { key: 'nome', value: plan.name };
  const { data: planRow, error: planErr } = await supa.from('piani').select('id').eq(planLookup.key, planLookup.value).maybeSingle();
  if (planErr) throw planErr;
  if (!planRow) throw new Error(`Piano non trovato in database: ${plan.name}`);

  const { data: ab, error: abbErr } = await supa.from('abbonamenti').insert({
    socio_id: socioId,
    piano_id: planRow.id,
    data_inizio: start.toISOString().slice(0, 10),
    data_scadenza: end.toISOString().slice(0, 10),
    entrate_residue: plan.entrate ? Number(plan.entrate) : null,
    stato: 'attivo',
  }).select('id').single();
  if (abbErr) throw abbErr;

  const { error: payErr } = await supa.from('pagamenti').insert({
    abbonamento_id: ab.id,
    socio_id: socioId,
    importo: Number(importo || 0),
    metodo: metodo || 'contanti',
    data: new Date().toISOString(),
  });
  if (payErr) throw payErr;
}

// ---------- validazione + controllo duplicati anagrafica ----------
// confronto "morbido": minuscolo, senza accenti/apostrofi, spazi compattati
const normName = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const normTel = (v) => String(v || '').replace(/\D/g, '').replace(/^(0039|39)(?=3\d{8,9}$)/, '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUP_LABEL = { email: 'stessa email', tel: 'stesso cellulare', nome: 'stesso nome e cognome' };

// Soci già presenti con stessa email, stesso telefono o stesso nome+cognome (anche invertiti).
// Ritorna [{ m, why: ['email'|'tel'|'nome', ...] }], prima i match per email.
function findDuplicates(f) {
  const n = normName(f.firstName), c = normName(f.lastName);
  const email = f.email.toLowerCase(), tel = normTel(f.telefono);
  const out = [];
  for (const m of DATA.members) {
    if (socioMode === 'edit' && m.sid === editSid) continue;
    const mn = normName(m.firstName ?? m.nome.split(' ')[0]), mc = normName(m.lastName ?? m.nome.split(' ').slice(1).join(' '));
    const why = [];
    if (email && (m.email || '').toLowerCase() === email) why.push('email');
    if (tel.length >= 6 && normTel(m.telefono) === tel) why.push('tel');
    if (n && c && ((mn === n && mc === c) || (mn === c && mc === n))) why.push('nome');
    if (why.length) out.push({ m, why });
  }
  return out.sort((x, y) => y.why.includes('email') - x.why.includes('email') || y.why.length - x.why.length);
}

// Avviso mentre si digita (solo informativo: la scelta si fa al salvataggio).
function renderDuplicates() {
  const box = $('#socio-dup');
  const d = findDuplicates(readSocioForm());
  if (!d.length) { box.hidden = true; box.innerHTML = ''; return d; }
  box.className = 'dupbox';
  box.innerHTML = `<b>Attenzione: ${d.length === 1 ? 'esiste già un socio simile' : `esistono già ${d.length} soci simili`}. Al salvataggio potrai scegliere se usare il record esistente.</b>
    <ul>${d.map(({ m, why }) => `<li><span>${esc(m.nome)} <small>· ${esc(m.id)} · ${why.map((w) => DUP_LABEL[w]).join(', ')}</small></span></li>`).join('')}</ul>`;
  box.hidden = false;
  return d;
}

function socioError(msg, fields = []) {
  ['#f-nome', '#f-cognome', '#f-tel', '#f-email'].forEach((id) => $(id).classList.toggle('invalid', fields.includes(id)));
  const el = $('#socio-err');
  el.textContent = msg || '';
  el.hidden = !msg;
  if (fields[0]) $(fields[0]).focus();
  return !msg;
}

// Regole: nome e cognome obbligatori; recapiti secondo CONTATTI_OBBLIGATORI (Impostazioni); formati validi.
function validateSocio(f) {
  if (!f.firstName || !f.lastName) {
    return socioError('Nome e cognome sono obbligatori.', [!f.firstName && '#f-nome', !f.lastName && '#f-cognome'].filter(Boolean));
  }
  const key = contattiRule(), rule = CONTATTI_RULES[key];
  if (key === 'uno' && !f.telefono && !f.email) return socioError('Inserisci almeno un recapito: telefono oppure email.', ['#f-tel', '#f-email']);
  if (rule.tel && !f.telefono) return socioError('Il telefono è obbligatorio.', ['#f-tel']);
  if (rule.email && !f.email) return socioError('L\'email è obbligatoria.', ['#f-email']);
  if (f.email && !EMAIL_RE.test(f.email)) return socioError('L\'indirizzo email non è valido.', ['#f-email']);
  if (f.telefono && normTel(f.telefono).length < 6) return socioError('Il numero di telefono non è valido.', ['#f-tel']);
  return socioError('');
}

// ---------- schermata "Record già presente" ----------
let pendingSocio = null;   // dati del modulo in attesa della scelta dell'operatore
function openDupModal(f, dups) {
  pendingSocio = f;
  const isNew = socioMode === 'new';
  const emailClash = dups.some((d) => d.why.includes('email'));
  const val = (v) => (v ? esc(v) : '<span style="color:var(--ink-3)">—</span>');
  const card = ({ m, why }) => {
    const hl = (k, v) => `<div class="${why.includes(k) ? 'hit' : ''}">${v}</div>`;
    return `<div class="dupcard">
      <div class="dupcard-head">
        <div class="av" style="background:${m.av}">${initials(m.nome)}</div>
        <div style="flex:1;min-width:0">${hl('nome', `<b>${esc(m.nome)}${upBadge(m)}</b>`)}<small>Tessera ${esc(m.id)} · ${esc(m.stato)}${m.plan && m.plan.name !== '—' ? ' · ' + esc(m.plan.name) : ''}</small></div>
      </div>
      <div class="dupmatch">${why.map((w) => `<span class="tag w">${DUP_LABEL[w]}</span>`).join('')}</div>
      <dl class="dupdl">
        <dt>Email</dt><dd>${hl('email', val(m.email))}</dd>
        <dt>Cellulare</dt><dd>${hl('tel', val(m.telefono))}</dd>
        <dt>Data di nascita</dt><dd>${m.dataNascita ? esc(fmtDate(m.dataNascita)) : val('')}</dd>
        <dt>Codice fiscale</dt><dd>${val(m.cf)}</dd>
        <dt>Indirizzo</dt><dd>${val([m.indirizzo, m.cap, m.citta].filter(Boolean).join(', '))}</dd>
      </dl>
      <div class="dupcard-foot">${isNew
        ? `<button type="button" class="btn-primary" data-dup-use="${esc(m.sid)}">Sì, usa questo</button>`
        : `<button type="button" class="btn-ghost" data-dup-open="${esc(m.sid)}">Apri la sua scheda</button>`}</div>
    </div>`;
  };
  $('#modal-dup .modal').innerHTML = `
    <div class="mhead"><div><h3>Record già presente</h3><div class="msub">${isNew
      ? `Esiste già ${dups.length === 1 ? 'un socio' : 'più di un socio'} con questi dati. Vuoi usare questo?`
      : 'Questi dati corrispondono a un altro socio già registrato.'}</div></div><button type="button" class="xbtn" data-dup-back>×</button></div>
    <div class="mbody">
      ${dups.map(card).join('')}
      ${isNew ? `<p class="duphint">Scegliendo <b>“Sì, usa questo”</b> il record esistente <b>non viene modificato</b>: gli viene solo aggiunto l'abbonamento scelto (${esc($('#f-piano').value)}).</p>` : ''}
      ${emailClash ? `<p class="duphint bad">L'email <b>${esc(f.email)}</b> appartiene già a un altro socio: per ${isNew ? 'creare un socio diverso' : 'salvare'} torna al modulo e cambiala.</p>` : ''}
    </div>
    <div class="mfoot">
      <button type="button" class="btn-ghost" data-dup-back>Torna al modulo</button>
      ${emailClash ? '' : `<button type="button" class="btn-ghost" data-dup-force>${isNew ? 'No, crea un nuovo socio' : 'Salva comunque'}</button>`}
    </div>`;
  $('#modal-dup').hidden = false;
}
function closeDupModal() { $('#modal-dup').hidden = true; pendingSocio = null; }

async function submitSocio(e) {
  e.preventDefault();
  const f = readSocioForm();
  if (!validateSocio(f)) return;
  const dups = findDuplicates(f);
  if (dups.length) { openDupModal(f, dups); return; }
  await saveSocio(f);
}

function resetMemberList() {
  memState.filter = 'Attivo'; memState.query = ''; memState.page = 1;
  $('#memsearch').value = '';
  document.querySelectorAll('#memfilters .chip').forEach((c) => c.classList.toggle('active', c.dataset.f === 'Attivo'));
  $('#mem-expfilters').hidden = true;
}
const formPlan = () => {
  const plan = DATA.plans.find((p) => p.name === $('#f-piano').value);
  const start = new Date($('#f-inizio').value || Date.now());
  return { plan, start, end: addMonths(start, plan.dur), metodo: $('#f-metodo').value };
};

async function saveSocio(f) {
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }

  if (socioMode === 'edit') {
    const m = DATA.members.find((x) => x.sid === editSid); if (!m) return;
    try {
      await updateSocio(supa, m.sid, f);
    } catch (err) {
      console.error(errMsg(err));
      toast('Errore aggiornamento socio: ' + errMsg(err), 'warn');
      return;
    }
    Object.assign(m, f);
    renderAll();
    closeModal('modal-socio');
    toast(`Dati aggiornati · ${m.nome}`);
    openScheda(m.sid);
    return;
  }

  const { plan, start, end, metodo } = formPlan();
  const member = { ...f, id: nextTessera() };
  try {
    const row = await insertSocio(supa, f, member.id);
    await insertAbbonamento(supa, row.id, plan, start, end, metodo);
    member.sid = row.id;
    member.id = row.tessera || member.id;
    payCache = null;
    DATA = await loadData();
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore inserimento socio: ' + errMsg(err), 'warn');
    return;
  }
  renderAll();
  closeModal('modal-socio');
  toast(`Socio ${member.nome} aggiunto · ${plan.name}`);
  if (member.consenso && member.email) {
    const { subject, html } = templates.benvenuto(member);
    const mail = await sendMail({ tipo: 'benvenuto', tipoLabel: 'Benvenuto', member, subject, html });
    toast(mail.channel === 'mailpit'
      ? `Mail di benvenuto inviata a Mailpit · ${member.email}`
      : `Mail di benvenuto generata (anteprima) · apri la sezione Posta`, 'mail');
  }
  resetMemberList();
  go('anagrafiche');
  openAssociaTessera(member.sid, true);
}

// "Sì, usa questo": il socio esistente resta com'è, riceve solo il nuovo abbonamento.
async function useExistingSocio(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }
  const { plan, start, end, metodo } = formPlan();
  try {
    await insertAbbonamento(supa, m.sid, plan, start, end, metodo);
    payCache = null;
    DATA = await loadData();
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore creazione abbonamento: ' + errMsg(err), 'warn');
    $('#modal-dup').querySelectorAll('button').forEach((b) => { b.disabled = false; });
    return;
  }
  closeDupModal();
  closeModal('modal-socio');
  renderAll();
  toast(`Usato il socio esistente ${m.nome} · nuovo abbonamento ${plan.name}`);
  resetMemberList();
  go('anagrafiche');
  openScheda(m.sid);
}

// ---------- ricerca socio: campo di testo libero con i risultati sotto (al posto del menu a tendina) ----------
function socioPicker(key, onPick = () => {}) {
  const hid = $(`#${key}`), q = $(`#${key}-q`), res = $(`#${key}-res`);
  let hits = [], cur = 0;
  const draw = () => {
    res.innerHTML = hits.map((m, i) => `<button type="button" class="${i === cur ? 'on' : ''}" data-i="${i}"><b>${esc(m.nome)}${upBadge(m)}</b><span>${esc(m.id)} · ${esc(m.stato)}</span></button>`).join('')
      || (q.value.trim() && !hid.value ? '<div class="none">Nessun socio trovato</div>' : '');
  };
  const pick = (m) => { hid.value = m ? m.sid : ''; q.value = m ? `${m.nome} — ${m.id}` : ''; hits = []; draw(); onPick(m); };
  q.addEventListener('input', () => {
    const had = hid.value; hid.value = '';
    const t = normName(q.value), d = q.value.replace(/\D/g, '');
    hits = !t ? [] : DATA.members.filter((m) => normName(`${m.nome} ${m.id} ${m.email || ''}`).includes(t)
      || (d.length >= 3 && normTel(m.telefono).includes(d))).slice(0, 8);
    cur = 0; draw();
    if (had) onPick(null);
  });
  q.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; draw(); }
    else if (e.key === 'Enter' && hits.length) { e.preventDefault(); pick(hits[cur]); }
  });
  res.addEventListener('mousedown', (e) => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); pick(hits[+b.dataset.i]); } });
  return { set: (sid) => pick(DATA.members.find((m) => m.sid === sid) || null), focus: () => q.focus() };
}
let payPicker;

// ingresso manuale per i soci con carnet: stesse regole del terminale, scala un'entrata
async function registraIngresso(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }
  const { data, error } = await supa.rpc('staff_registra_ingresso', { p_socio: m.sid });
  if (error) { console.error(errMsg(error)); toast('Errore ingresso: ' + errMsg(error), 'warn'); return; }
  const ok = data.esito === 'ok';
  const extra = data.residuo_dopo != null ? ` · ${data.residuo_dopo} ${data.residuo_dopo === 1 ? 'entrata rimasta' : 'entrate rimaste'}` : '';
  toast(ok ? `Ingresso registrato · ${m.nome}${extra}` : `Ingresso NEGATO · ${m.nome} (${data.motivo || 'non valido'})`, ok ? 'ok' : 'warn');
  DATA = await loadData();
  renderAll();
  if (!$('#modal-scheda').hidden && schedaSid === m.sid) openScheda(m.sid);
}

// ---------- rinnovo abbonamento ----------
let renewSid = null;
const ymd = (d) => new Date(d).toLocaleDateString('sv');   // YYYY-MM-DD in ora locale
// scadenza scelta a mano nel rinnovo (letta come le date del DB, così resta lo stesso giorno); null se non valida o passata
function forcedEnd(sel) {
  const v = $(sel).value; if (!v) return null;
  const d = new Date(v), t = new Date(); t.setHours(0, 0, 0, 0);
  return isNaN(d) || d < t ? null : d;
}
// abbonamenti a tempo: la nuova scadenza deve superare quella attuale, altrimenti si crea un abbonamento vuoto e un doppio incasso
function endNotAfterCurrent(m, end) {
  if (!m.end || m.plan.entrate || end > new Date(m.end)) return false;   // i carnet si possono ricaricare prima
  toast(`La nuova scadenza deve essere successiva a quella attuale (${fmtDate(m.end)})`, 'warn');
  return true;
}
// i carnet importati senza scadenza (31/12/2999) si rinnovano da oggi
function renewBase(m) { const t = new Date(); t.setHours(0, 0, 0, 0); return new Date(m.end) >= t && new Date(m.end).getFullYear() < 2900 ? new Date(m.end) : t; }
function openRinnovoModal(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  renewSid = sid;
  closeModal('modal-scheda');
  $('#r-socio').textContent = `${m.nome} · ${m.id}`;
  $('#r-piano').innerHTML = activePlans().map((p) => `<option value="${esc(p.name)}"${p.name === m.plan.name ? ' selected' : ''}>${esc(p.name)} — ${euro(p.price)} · ${p.dur} mese/i</option>`).join('');
  $('#r-old').textContent = fmtDate(m.end);
  $('#r-metodo').value = 'contanti';
  updateRinnovoPreview();
  openModal('modal-rinnovo');
}
function updateRinnovoPreview() {
  const m = DATA.members.find((x) => x.sid === renewSid); if (!m) return;
  const plan = DATA.plans.find((p) => p.name === $('#r-piano').value);
  $('#r-new').value = ymd(addMonths(renewBase(m), plan.dur));
}
async function applyRenewal(m, plan, sendRicevuta, metodo = 'contanti', importo = plan.price, end = null) {
  const newEnd = end || addMonths(renewBase(m), plan.dur);
  const start = renewBase(m) > newEnd ? new Date() : renewBase(m);   // scadenza forzata prima della vecchia: parte da oggi
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return false; }
  try {
    await insertAbbonamento(supa, m.sid, plan, start, newEnd, metodo, importo);
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore rinnovo: ' + errMsg(err), 'warn');
    return false;
  }
  payCache = null;
  m.plan = { name: plan.name, price: plan.price, mcost: plan.mcost, dur: plan.dur, color: plan.color, entrate: plan.entrate };
  m.end = newEnd; m.dleft = giorniTo(newEnd);
  m.entrateResidue = plan.entrate ? plan.entrate : undefined;  // il carnet riparte pieno
  m.stato = computeStato(m);
  reminded.delete(m.sid);                       // riabilita eventuali futuri promemoria
  DATA.revenue.at(-1).value += Number(importo || 0);   // incassa la quota nel mese corrente
  recomputePlans();
  renderAll();
  toast(`Abbonamento rinnovato · ${m.nome} → scad. ${fmtDate(newEnd)} · ${metodoLabel(metodo)}`);
  if (sendRicevuta && m.email) {
    const { subject, html } = templates.ricevuta(m, { importo });
    const mail = await sendMail({ tipo: 'ricevuta', tipoLabel: 'Ricevuta', member: m, subject, html });
    toast(mail.channel === 'mailpit' ? `Ricevuta inviata a Mailpit · ${m.email}` : `Ricevuta generata (anteprima) · apri Posta`, 'mail');
  }
}
async function doRenew(e) {
  e.preventDefault();
  const m = DATA.members.find((x) => x.sid === renewSid); if (!m) return;
  const plan = DATA.plans.find((p) => p.name === $('#r-piano').value);
  const ricevuta = $('#r-ricevuta').checked;
  const end = forcedEnd('#r-new');
  if (!end) { toast('Scegli una data di scadenza valida (da oggi in poi)', 'warn'); return; }
  if (endNotAfterCurrent(m, end)) return;
  closeModal('modal-rinnovo');
  await applyRenewal(m, plan, ricevuta, $('#r-metodo').value, plan.price, end);
}
// rinnovo rapido: stesso piano, con ricevuta; chiede solo il tipo di pagamento
let quickSid = null, quickFromScheda = false;
function quickRenew(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  const plan = DATA.plans.find((p) => p.name === m.plan.name) || m.plan;
  if (!plan || plan.name === '—' || plan.attivo === false) { openRinnovoModal(sid); return; }   // senza piano o piano disattivato: serve il rinnovo completo
  quickSid = sid;
  quickFromScheda = !$('#modal-scheda').hidden;
  closeModal('modal-scheda');
  $('#q-socio').textContent = `${m.nome} · ${m.id}`;
  $('#q-piano').textContent = `${plan.name} — ${euro(plan.price)}`;
  $('#q-new').value = ymd(addMonths(renewBase(m), plan.dur));
  $('#q-metodo').value = 'contanti';
  openModal('modal-quick');
}
async function doQuickRenew(e) {
  e.preventDefault();
  const m = DATA.members.find((x) => x.sid === quickSid); if (!m) return;
  const plan = DATA.plans.find((p) => p.name === m.plan.name) || m.plan;
  const end = forcedEnd('#q-new');
  if (!end) { toast('Scegli una data di scadenza valida (da oggi in poi)', 'warn'); return; }
  if (endNotAfterCurrent(m, end)) return;
  closeModal('modal-quick');
  await applyRenewal(m, plan, true, $('#q-metodo').value, plan.price, end);
  if (quickFromScheda) openScheda(m.sid);        // torna alla scheda aggiornata
}

// ---------- scheda socio ----------
let schedaSid = null;
function openScheda(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  schedaSid = sid;
  const row = (label, val) => `<div><span>${label}</span><b>${esc(val || '—')}</b></div>`;
  const indirizzo = [m.indirizzo, [m.cap, m.citta].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  $('#modal-scheda .modal').innerHTML = `
    <div class="mhead"><div style="display:flex;align-items:center;gap:12px">
      <div class="av" style="width:46px;height:46px;background:${m.av};border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:700;font-size:15px">${esc(initials(m.nome))}</div>
      <div><h3>${esc(m.nome)}${upBadge(m)}</h3><div class="msub">${esc(m.id)} · ${esc(m.plan.name)}</div></div></div>
      <button type="button" class="xbtn" data-close="modal-scheda">×</button></div>
    <div class="mbody">
      <div class="scheda-cols"><div>
      <div style="margin-bottom:14px">${tagFor(m.stato)}</div>
      <div class="scheda-grid">
        ${row('Email', m.email)}
        ${row('Telefono', m.telefono)}
        ${row('Data di nascita', m.dataNascita ? fmtDate(m.dataNascita) : '')}
        ${row('Sesso', m.sesso)}
        ${row('Codice fiscale', m.cf)}
        ${row('Indirizzo', indirizzo)}
        ${row('Abbonamento', m.stato === 'Senza abbonamento' ? 'Nessun abbonamento' : `${m.plan.name} · ${euro(m.plan.price)}`)}
        ${row('Iscritto il', m.start ? fmtDate(m.start) : '')}
        ${m.stato === 'Senza abbonamento'
      ? row('Scadenza', '—')
      : m.plan.entrate
        ? row('Entrate residue', `${m.entrateResidue} / ${m.plan.entrate}`)
        : row('Scadenza', `${fmtDate(m.end)} · ${m.dleft >= 0 ? m.dleft + 'gg' : 'scaduto'}`)}
      </div>
      ${m.note ? `<div class="scheda-grid" style="grid-template-columns:1fr;margin-top:12px"><div><span>Note</span><b style="font-weight:500">${esc(m.note)}</b></div></div>` : ''}
      </div>
      <div id="scheda-privacy">${schedaPrivacyHtml(m, null)}</div></div>
    </div>
    <div class="mfoot" style="justify-content:space-between;align-items:center">
      <div style="display:flex;gap:8px"><button type="button" class="btn-ghost" data-close="modal-scheda">Chiudi</button><button type="button" class="btn-ghost" data-tessera="${m.sid}">Associa tessera</button>${invioQrVisibile() ? `<button type="button" class="btn-ghost" data-qr="${m.sid}" title="Invia via email il QR personale da mostrare alla fotocamera del terminale">Invia QR d'ingresso</button>` : ''}</div>
      <div class="actions-cell">${actionIcons(m)}</div>
    </div>`;
  openModal('modal-scheda');
  hydratePrivacy(m);
}

// ---------- privacy socio ----------
async function hydratePrivacy(m) {
  const supa = await getSupa(); if (!supa) return;
  try {
    const [inf, eventi] = await Promise.all([loadInformative(supa), loadEventi(supa, m.sid)]);
    const box = $('#scheda-privacy'); if (!box || schedaSid !== m.sid) return;
    box.innerHTML = schedaPrivacyHtml(m, informativaAttiva(inf)?.versione);
    box.querySelector('.pv-histbody').innerHTML = storicoHtml(eventi);
  } catch (err) {
    console.error(errMsg(err));
    const h = $('#scheda-privacy .pv-histbody'); if (h) h.textContent = 'Storico non disponibile.';
  }
}
async function reloadSocioPrivacy(sid) {
  const supa = await getSupa();
  const { data, error } = await supa.from('soci').select('privacy_acknowledged,privacy_acknowledged_at,privacy_policy_version,marketing_email_consent,marketing_email_consent_at,marketing_email_revoked_at').eq('id', sid).single();
  if (error) throw error;
  const m = DATA.members.find((x) => x.sid === sid);
  if (m) Object.assign(m, privacyFromRow(data));
}
async function openInformativa(versione = null) {
  const supa = await getSupa(); if (!supa) return;
  try {
    const list = await loadInformative(supa);
    const body = $('#informativa-body');
    body.innerHTML = informativaHtml(list, versione);
    $('#inf-ver')?.addEventListener('change', (e) => openInformativa(e.target.value));
    openModal('modal-informativa');
  } catch (err) { console.error(errMsg(err)); toast('Informativa non disponibile: ' + errMsg(err), 'warn'); }
}
let privacySid = null, privacyVer = null;
async function openPrivacySocio(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  const supa = await getSupa(); if (!supa) return;
  try {
    const inf = informativaAttiva(await loadInformative(supa));
    if (!inf) { toast('Nessuna informativa pubblicata', 'warn'); return; }
    privacySid = sid; privacyVer = inf.versione;
    $('#privacy-socio-body').innerHTML = moduloSocioHtml(m, inf);
    openModal('modal-privacy-socio');
  } catch (err) { console.error(errMsg(err)); toast('Informativa non disponibile: ' + errMsg(err), 'warn'); }
}
async function submitPrivacySocio(e) {
  e.preventDefault();
  const m = DATA.members.find((x) => x.sid === privacySid); if (!m) return;
  const ack = $('#ps-ack'), mkt = $('#ps-mkt');
  const eventi = eventiDaModulo(m, privacyVer, { ack: ack.checked && !ack.disabled, marketing: mkt.checked && !mkt.disabled });
  if (!eventi.length) { toast('Nessuna nuova scelta da registrare', 'warn'); return; }
  try {
    const supa = await getSupa();
    await registraEventi(supa, m.sid, eventi);
    await reloadSocioPrivacy(m.sid);
  } catch (err) { console.error(errMsg(err)); toast('Errore registrazione privacy: ' + errMsg(err), 'warn'); return; }
  closeModal('modal-privacy-socio');
  toast('Scelte privacy registrate');
  openScheda(m.sid);
}
async function revocaMarketing(sid) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m || !m.marketing?.consent) return;
  if (!(await askConfirm(`Registrare la revoca del consenso marketing email di <b>${esc(m.nome)}</b>?`, 'Revoca', ic.alert))) return;
  try {
    const supa = await getSupa();
    await registraEventi(supa, sid, [eventoRevoca()]);
    await reloadSocioPrivacy(sid);
  } catch (err) { console.error(errMsg(err)); toast('Errore revoca consenso: ' + errMsg(err), 'warn'); return; }
  toast('Consenso marketing revocato');
  openScheda(sid);
}

// ---------- pagamenti ----------
const METODI = { contanti: 'Contanti', bancomat: 'Bancomat', carta: 'Carta di credito', bonifico: 'Bonifico', satispay: 'Satispay', altro: 'Altro' };
const metodoLabel = (k) => METODI[k] || (k ? k[0].toUpperCase() + k.slice(1) : '—');
const payState = { period: 'mese', query: '', sid: null };
let payCache = null;   // { key, rows } — svuotata dopo ogni nuovo pagamento

function periodStart(period) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (period === 'oggi') return d;
  if (period === 'mese') return new Date(d.getFullYear(), d.getMonth(), 1);
  if (period === 'anno') return new Date(d.getFullYear(), 0, 1);
  return null;
}

async function loadPayments() {
  const key = `${payState.period}|${payState.sid || ''}`;
  if (!payCache || payCache.key !== key) {
    $('#paytable tbody').innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--ink-3);padding:28px">Caricamento…</td></tr>';
    try {
      const supa = await getSupa();
      if (!supa) throw new Error('Connessione Supabase non disponibile.');
      const from = periodStart(payState.period);
      const rows = await fetchAll(supa, 'pagamenti', 'id,importo,metodo,data,socio_id,descrizione,abbonamento_id,abbonamento:abbonamenti(socio_id,data_scadenza,piano:piani(nome))', (q) => {
        if (from) q = q.gte('data', from.toISOString());
        if (payState.sid) q = q.eq('socio_id', payState.sid);
        return q.order('data', { ascending: false });
      });
      if (key !== `${payState.period}|${payState.sid || ''}`) return;   // filtro cambiato nel frattempo
      payCache = { key, rows };
    } catch (err) {
      console.error(errMsg(err));
      $('#paytable tbody').innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--bad);padding:28px">Errore caricamento pagamenti: ${esc(errMsg(err))}</td></tr>`;
      return;
    }
  }
  renderPayments();
}

function renderPayments() {
  const bySid = Object.fromEntries(DATA.members.map((m) => [m.sid, m]));
  const q = normName(payState.query);
  const list = (payCache?.rows || []).map((p) => {
    const m = bySid[p.socio_id || p.abbonamento?.socio_id];
    return { ...p, m, nome: m ? m.nome : '—', tessera: m ? String(m.id) : '', piano: p.descrizione || p.abbonamento?.piano?.nome || '—' };
  }).filter((p) => !q || normName(`${p.nome} ${p.tessera} ${p.piano} ${metodoLabel(p.metodo)}`).includes(q));

  const tot = list.reduce((sum, p) => sum + Number(p.importo || 0), 0);
  const perMetodo = {};
  for (const p of list) perMetodo[p.metodo] = (perMetodo[p.metodo] || 0) + Number(p.importo || 0);
  const eur2 = (n) => '€ ' + Number(n).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  $('#paysum').innerHTML = `<div class="pbox"><span>Totale incassato</span><b>${eur2(tot)}</b></div><div class="pbox"><span>Pagamenti</span><b>${list.length}</b></div>`
    + Object.entries(perMetodo).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="pbox"><span>${esc(metodoLabel(k))}</span><b>${eur2(v)}</b></div>`).join('');

  const fmtDT = (d) => new Date(d).toLocaleString('it-IT', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('#paytable tbody').innerHTML = list.map((p) => `<tr><td class="mono">${fmtDT(p.data)}</td><td>${p.m ? `<a role="button" style="cursor:pointer;font-weight:600" data-member="${esc(p.m.sid)}">${esc(p.nome)}</a>` : '—'}</td><td class="mono">${esc(p.tessera)}</td><td><span class="plan-pill">${esc(p.piano)}</span></td><td>${esc(metodoLabel(p.metodo))}</td><td class="mono" style="text-align:right">${eur2(p.importo)}</td><td><div class="actions-cell"><button class="ibtn edit" data-payedit="${esc(p.id)}" data-tip="Modifica pagamento" aria-label="Modifica pagamento">${editSvg}</button><button class="ibtn del" data-paydel="${esc(p.id)}" data-tip="Annulla pagamento" aria-label="Annulla pagamento">${trashSvg}</button></div></td></tr>`).join('')
    || '<tr><td colspan="7" style="text-align:center;color:var(--ink-3);padding:28px">Nessun pagamento nel periodo selezionato</td></tr>';
  $('#paycount').textContent = `${list.length} ${list.length === 1 ? 'pagamento' : 'pagamenti'}`;

  const m = payState.sid && bySid[payState.sid];
  $('#payfor').hidden = !payState.sid;
  $('#payfor').innerHTML = m ? `Socio: ${esc(m.nome)} ✕` : '';
  document.querySelectorAll('#payfilters .chip').forEach((c) => c.classList.toggle('active', c.dataset.p === payState.period));
}

// "Visualizza pagamenti" dalla lista soci: apre la sezione filtrata su quel socio (tutto lo storico).
function openPayments(sid) {
  closeModal('modal-scheda');
  payState.sid = sid; payState.period = 'tutti'; payState.query = '';
  $('#paysearch').value = '';
  go('pagamenti');
}

// ---------- modifica / annulla pagamento ----------
let payEditId = null;
const payById = (id) => (payCache?.rows || []).find((p) => p.id === id);
const payLabel = (p) => {
  const m = DATA.members.find((x) => x.sid === (p.socio_id || p.abbonamento?.socio_id));
  return `${m ? m.nome : 'Senza socio'} · ${p.descrizione || p.abbonamento?.piano?.nome || '—'}`;
};
// dopo una modifica: ricarica dati (incassi dashboard, scadenze) e lista pagamenti
async function refreshAfterPayChange() {
  payCache = null;
  try { DATA = await loadData(); renderAll(); } catch (err) { console.error(errMsg(err)); }
  loadPayments();
}
function openPayEdit(id) {
  const p = payById(id); if (!p) return;
  payEditId = id;
  $('#pe-sub').textContent = payLabel(p);
  $('#pe-importo').value = Number(p.importo || 0).toFixed(2);
  $('#pe-metodo').value = METODI[p.metodo] ? p.metodo : 'altro';
  $('#pe-data').value = new Date(p.data).toLocaleDateString('sv');
  $('#pe-descr').value = p.descrizione || '';
  openModal('modal-payedit');
}
async function submitPayEdit(e) {
  e.preventDefault();
  const p = payById(payEditId); if (!p) return;
  const importo = Number(String($('#pe-importo').value).replace(',', '.'));
  const giorno = $('#pe-data').value;
  if (!(importo > 0)) { toast('Inserisci un importo valido', 'warn'); return; }
  if (!giorno) { toast('Inserisci la data del pagamento', 'warn'); return; }
  const patch = { importo, metodo: $('#pe-metodo').value, descrizione: $('#pe-descr').value.trim() || null };
  // la data cambia solo se è stato scelto un altro giorno (così resta l'orario originale)
  if (giorno !== new Date(p.data).toLocaleDateString('sv')) patch.data = new Date(giorno + 'T12:00:00').toISOString();
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }
  const { error } = await supa.from('pagamenti').update(patch).eq('id', p.id);
  if (error) { console.error(errMsg(error)); toast('Errore modifica pagamento: ' + errMsg(error), 'warn'); return; }
  closeModal('modal-payedit');
  toast(`Pagamento modificato · ${euro(importo)} · ${metodoLabel(patch.metodo)}`);
  await refreshAfterPayChange();
}
function openPayDel(id) {
  const p = payById(id); if (!p) return;
  payEditId = id;
  const eur2 = (n) => '€ ' + Number(n).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  $('#pd-info').innerHTML = `<div class="renew-info"><div><span>Pagamento</span><b>${esc(payLabel(p))}</b></div><div><span>Importo</span><b>${eur2(p.importo)} · ${esc(metodoLabel(p.metodo))}</b></div></div>`;
  // pagamento di un rinnovo: si può annullare anche l'abbonamento creato (es. rinnovo fatto per errore)
  $('#pd-abb-box').hidden = !p.abbonamento_id;
  $('#pd-abb').checked = false;
  if (p.abbonamento_id) $('#pd-abb-label').textContent = `Annulla anche l’abbonamento collegato (${p.abbonamento?.piano?.nome || 'piano'}${p.abbonamento?.data_scadenza ? ' · scad. ' + fmtDate(p.abbonamento.data_scadenza) : ''})`;
  openModal('modal-paydel');
}
async function submitPayDel(e) {
  e.preventDefault();
  const p = payById(payEditId); if (!p) return;
  const conAbb = !!p.abbonamento_id && $('#pd-abb').checked;
  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }
  // eliminando l'abbonamento si eliminano anche i suoi pagamenti (on delete cascade)
  const { error } = conAbb
    ? await supa.from('abbonamenti').delete().eq('id', p.abbonamento_id)
    : await supa.from('pagamenti').delete().eq('id', p.id);
  if (error) { console.error(errMsg(error)); toast('Errore annullamento: ' + errMsg(error), 'warn'); return; }
  closeModal('modal-paydel');
  toast(conAbb ? 'Pagamento e abbonamento annullati' : 'Pagamento annullato', 'warn');
  await refreshAfterPayChange();
}

// ---------- registra pagamento diretto ----------
// Abbonamento: se "Già utilizzato" registra solo l'incasso (socio che si era dimenticato di pagare),
// altrimenti attiva/rinnova l'abbonamento come il rinnovo. Prezzo libero: solo incasso (es. entrata libera).
function openPagamentoModal() {
  $('#p-piano').innerHTML = activePlans().map((p) => `<option value="${esc(p.name)}">${esc(p.name)} — ${euro(p.price)}</option>`).join('');
  $('#p-tipo').value = 'abbonamento';
  $('#p-usato').checked = true;
  $('#p-descr').value = 'Entrata libera';
  $('#p-metodo').value = 'contanti';
  $('#p-data').value = new Date().toLocaleDateString('sv');
  $('#p-ricevuta').checked = true;
  payPicker.set(payState.sid);                 // richiama onPagamentoSocio
  openModal('modal-pagamento');
  if (!payState.sid) payPicker.focus();
}
// socio scelto: preseleziona il suo piano attuale
function onPagamentoSocio() {
  const m = DATA.members.find((x) => x.sid === $('#p-socio').value);
  if (m && DATA.plans.some((p) => p.name === m.plan.name)) $('#p-piano').value = m.plan.name;
  onPagamentoPiano();
}
function onPagamentoPiano() {
  const plan = DATA.plans.find((p) => p.name === $('#p-piano').value);
  if (plan && $('#p-tipo').value === 'abbonamento') $('#p-importo').value = Number(plan.price || 0).toFixed(2);
  updatePagamentoForm();
}
function updatePagamentoForm() {
  const abb = $('#p-tipo').value === 'abbonamento';
  const attiva = abb && !$('#p-usato').checked;
  $('#p-abb-box').hidden = !abb;
  $('#p-libero-box').hidden = abb;
  $('#p-data-box').hidden = attiva;             // il rinnovo incassa sempre alla data odierna
  const m = DATA.members.find((x) => x.sid === $('#p-socio').value);
  $('#p-ricevuta-box').hidden = !m?.email;      // ricevuta solo a un socio con email
  const plan = DATA.plans.find((p) => p.name === $('#p-piano').value);
  $('#p-hint').innerHTML = !abb ? 'Registra solo l’incasso, senza abbonamento.'
    : !attiva ? 'Registra solo l’incasso: <b>nessun abbonamento viene attivato</b>.'
      : m && plan ? `Attiva l’abbonamento: nuova scadenza <b>${fmtDate(addMonths(renewBase(m), plan.dur))}</b>.`
        : 'Per attivare un abbonamento seleziona un socio.';
}
async function submitPagamento(e) {
  e.preventDefault();
  const abb = $('#p-tipo').value === 'abbonamento';
  const m = DATA.members.find((x) => x.sid === $('#p-socio').value) || null;
  const plan = abb ? DATA.plans.find((p) => p.name === $('#p-piano').value) : null;
  const importo = Number(String($('#p-importo').value).replace(',', '.'));
  const metodo = $('#p-metodo').value;
  const ricevuta = !!m?.email && $('#p-ricevuta').checked;
  if (!m && $('#p-socio-q').value.trim()) { toast('Seleziona il socio dalla ricerca, oppure svuota il campo per un’entrata libera', 'warn'); return; }
  if (!(importo > 0)) { toast('Inserisci un importo valido', 'warn'); return; }
  if (abb && !plan) { toast('Seleziona un abbonamento', 'warn'); return; }

  if (abb && !$('#p-usato').checked) {
    if (!m) { toast('Seleziona il socio a cui attivare l’abbonamento', 'warn'); return; }
    closeModal('modal-pagamento');
    await applyRenewal(m, plan, ricevuta, metodo, importo);
    loadPayments();
    return;
  }

  const supa = await getSupa();
  if (!supa) { toast('Connessione Supabase non disponibile. Verifica la configurazione del database.', 'warn'); return; }
  const giorno = $('#p-data').value;
  const today = new Date().toLocaleDateString('sv');
  const data = !giorno || giorno === today ? new Date() : new Date(giorno + 'T12:00:00');
  const descrizione = abb ? `${plan.name} · già utilizzato` : ($('#p-descr').value.trim() || 'Entrata libera');
  const { error } = await supa.from('pagamenti').insert({
    abbonamento_id: null, socio_id: m ? m.sid : null, importo, metodo, descrizione, data: data.toISOString(),
  });
  if (error) { console.error(errMsg(error)); toast('Errore registrazione pagamento: ' + errMsg(error), 'warn'); return; }
  closeModal('modal-pagamento');
  const now = new Date();
  if (data.getFullYear() === now.getFullYear() && data.getMonth() === now.getMonth()) { DATA.revenue.at(-1).value += importo; renderAll(); }
  payCache = null;
  loadPayments();
  toast(`Pagamento registrato · ${m ? m.nome : descrizione} · ${euro(importo)} · ${metodoLabel(metodo)}`);
  if (ricevuta) {
    const { subject, html } = templates.ricevuta(m, { voce: descrizione, importo, scadenza: null });
    const mail = await sendMail({ tipo: 'ricevuta', tipoLabel: 'Ricevuta', member: m, subject, html });
    toast(mail.channel === 'mailpit' ? `Ricevuta inviata a Mailpit · ${m.email}` : `Ricevuta generata (anteprima) · apri Posta`, 'mail');
  }
}

// ---------- log attività (tabella audit_log, scritta dai trigger del database) ----------
const LOG_TAB = { soci: 'Soci', abbonamenti: 'Abbonamenti', pagamenti: 'Pagamenti', piani: 'Piani', accessi: 'Accessi', mail_log: 'Posta', informative_privacy: 'Informative privacy', consensi_eventi: 'Privacy soci', login: 'Accessi al gestionale', errori: 'Errori' };
const LOG_OP = { INSERT: ['Nuovo', 'g'], UPDATE: ['Modifica', 'w'], DELETE: ['Eliminato', 'b'], LOGIN: ['Accesso', 'g'], ERRORE: ['Errore', 'b'] };
const LOG_MAX = 500;
const logState = { period: '7', tab: '', query: '', arch: false };   // arch: true = sezione Archivio
let logCache = null;   // { key, rows }
let logArchOk = true;  // false se manca la colonna archiviato_il
const LOG_COLS = 'id,creato_il,utente,tabella,operazione,record_id,prima,dopo';
const logMsg = (html, color = 'var(--ink-3)') => `<tr><td colspan="5" style="text-align:center;color:${color};padding:28px">${html}</td></tr>`;

async function loadLog() {
  if (logState.arch && !logArchOk) { $('#logtable tbody').innerHTML = logMsg('Archivio non disponibile: esegui la migration "audit_log_archivio".'); return; }
  const key = `${logState.period}|${logState.tab}|${logState.arch}`;
  if (!logCache || logCache.key !== key) {
    $('#logtable tbody').innerHTML = logMsg('Caricamento…');
    try {
      const supa = await getSupa();
      if (!supa) throw new Error('Connessione Supabase non disponibile.');
      const from = logState.period === 'tutti' ? null : logState.period === 'oggi' ? periodStart('oggi') : new Date(Date.now() - Number(logState.period) * 86400000);
      const query = (cols) => {
        let q = supa.from('audit_log').select(cols).order('creato_il', { ascending: false }).limit(LOG_MAX);
        if (from) q = q.gte('creato_il', from.toISOString());
        if (logState.tab) q = q.eq('tabella', logState.tab);
        if (logArchOk) q = logState.arch ? q.not('archiviato_il', 'is', null) : q.is('archiviato_il', null);
        return q;
      };
      let { data, error } = await query(LOG_COLS + ',azione,sql,origine,transazione');
      // colonne di dettaglio non ancora create (SQL "audit_log_dettagli" non eseguito): usa quelle base
      // colonna archiviato_il non ancora creata (SQL "audit_log_archivio" non eseguito): niente archivio
      if (error && /archiviato_il/.test(errMsg(error))) { logArchOk = false; ({ data, error } = await query(LOG_COLS + ',azione,sql,origine,transazione')); }
      if (error && /azione|sql|origine|transazione/.test(errMsg(error))) ({ data, error } = await query(LOG_COLS));
      if (error) throw error;
      if (key !== `${logState.period}|${logState.tab}|${logState.arch}`) return;   // filtro cambiato nel frattempo
      logCache = { key, rows: data || [] };
    } catch (err) {
      console.error(errMsg(err));
      $('#logtable tbody').innerHTML = logMsg(`Errore caricamento log: ${esc(errMsg(err))}`, 'var(--bad)');
      return;
    }
  }
  renderLog();
}

// a chi/cosa si riferisce la riga: nome del socio quando si riesce a risalire, altrimenti nome/descrizione/id breve
function logRef(r) {
  const d = { ...(r.prima || {}), ...(r.dopo || {}) };
  const sid = r.tabella === 'soci' ? r.record_id : d.socio_id;
  const m = sid && DATA.members.find((x) => x.sid === sid);
  if (m) return m.nome;
  if (r.tabella === 'soci' && (d.nome || d.cognome)) return `${d.nome || ''} ${d.cognome || ''}`.trim();
  return d.nome || d.descrizione || d.oggetto || d.versione || (r.record_id ? String(r.record_id).slice(0, 8) : '—');
}
const logVal = (v) => { const s = v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 60 ? s.slice(0, 57) + '…' : s; };
function logDetail(r) {
  if (r.operazione === 'UPDATE') return Object.keys(r.dopo || {}).map((k) => `<div><b>${esc(k)}</b>: ${esc(logVal(r.prima?.[k]))} → ${esc(logVal(r.dopo[k]))}</div>`).join('');
  return Object.entries(r.dopo || r.prima || {})
    .filter(([k, v]) => k !== 'id' && k !== 'creato_il' && !k.endsWith('_id') && v !== null && v !== '')
    .slice(0, 5).map(([k, v]) => `<b>${esc(k)}</b>: ${esc(logVal(v))}`).join(' · ');
}

const logTabName = (t) => LOG_TAB[t] || t;
const logFmtDT = (d) => new Date(d).toLocaleString('it-IT', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
// tabelle toccate nella stessa transazione (es. annullo abbonamento → eliminati anche i pagamenti)
function logTabelle(r) {
  if (r.transazione == null) return [r.tabella];
  return [...new Set((logCache?.rows || []).filter((x) => x.transazione === r.transazione).map((x) => x.tabella))];
}
const logAzione = (r) => r.azione || `${LOG_OP[r.operazione]?.[0] || r.operazione} · ${logTabName(r.tabella)} · ${r.ref || logRef(r)}`;

function renderLog() {
  const q = normName(logState.query);
  const list = (logCache?.rows || []).map((r) => ({ ...r, ref: logRef(r) }))
    .filter((r) => !q || normName(`${r.utente} ${r.ref} ${r.azione || ''} ${logTabName(r.tabella)} ${r.sql || ''} ${JSON.stringify(r.prima)} ${JSON.stringify(r.dopo)}`).includes(q));
  $('#logtable tbody').innerHTML = list.map((r) => {
    const [op, cls] = LOG_OP[r.operazione] || [r.operazione, 'n'];
    const tabs = logTabelle(r);
    return `<tr data-log="${r.id}" title="Clicca per il dettaglio completo (SQL e dati)"><td class="mono">${logFmtDT(r.creato_il)}</td><td>${esc(r.utente || '—')}</td><td><span class="tag ${cls}">${op}</span><span class="logsub">${esc(logTabName(r.tabella))}</span></td><td>${esc(logAzione(r))}${tabs.length > 1 ? `<span class="logsub">Tabelle coinvolte: ${esc(tabs.map(logTabName).join(', '))}</span>` : ''}</td><td class="logdet">${logDetail(r) || '—'}</td></tr>`;
  }).join('') || logMsg('Nessuna attività nel periodo selezionato');
  const n = logCache?.rows.length || 0;
  $('#logcount').textContent = `${list.length} ${list.length === 1 ? 'operazione' : 'operazioni'}${n >= LOG_MAX ? ` · mostrate le ultime ${LOG_MAX}: restringi periodo o sezione per vedere le precedenti` : ''}`;
  document.querySelectorAll('#logfilters .chip').forEach((c) => c.classList.toggle('active', c.dataset.p === logState.period));
  document.querySelectorAll('#logarch .chip').forEach((c) => c.classList.toggle('active', (c.dataset.a === '1') === logState.arch));
  const b = $('#btn-log-arch');
  b.textContent = logState.arch ? 'Ripristina visibili' : 'Archivia visibili';
  b.disabled = !logArchOk || !list.length;
  logVisibleIds = list.map((r) => r.id);
}

// sposta le righe visibili (filtri + ricerca) nell'archivio, o le ripristina se si è nella sezione Archivio
let logVisibleIds = [];
async function toggleLogArchive() {
  const ids = logVisibleIds; if (!ids.length) return;
  const arch = logState.arch;
  const msg = arch ? `Ripristinare <b>${ids.length}</b> ${ids.length === 1 ? 'operazione' : 'operazioni'} nel log principale?`
    : `Spostare <b>${ids.length}</b> ${ids.length === 1 ? 'operazione' : 'operazioni'} nell'archivio?`;
  if (!(await askConfirm(msg, arch ? 'Ripristina' : 'Archivia', ic.alert))) return;
  try {
    const supa = await getSupa();
    const { data, error } = await supa.rpc(arch ? 'ripristina_log' : 'archivia_log', { p_ids: ids });
    if (error) throw error;
    toast(`${data ?? ids.length} ${arch ? 'operazioni ripristinate' : 'operazioni archiviate'}`);
  } catch (err) {
    toast(`Errore: ${errMsg(err)}`, 'warn');
  }
  logCache = null; loadLog();
}

function openLogDetail(id) {
  const r = (logCache?.rows || []).find((x) => String(x.id) === String(id)); if (!r) return;
  const json = (v) => (v ? JSON.stringify(v, null, 2) : '—');
  const riga = (label, val) => `<div><span>${label}</span><b>${esc(val || '—')}</b></div>`;
  const tabs = logTabelle(r);
  $('#ld-sub').textContent = `${logFmtDT(r.creato_il)} · ${r.utente || '—'}`;
  $('#ld-body').innerHTML = `
    <div class="scheda-grid" style="margin-bottom:14px">
      ${riga('Cosa è stato fatto', logAzione(r))}
      ${riga('Operazione', `${LOG_OP[r.operazione]?.[0] || r.operazione} (${r.operazione}) su ${r.tabella}`)}
      ${riga('Tabelle coinvolte', tabs.join(', '))}
      ${riga('Origine', r.origine)}
      ${riga('Utente', r.utente)}
      ${riga('Id record', r.record_id)}
    </div>
    <div class="loghead">Istruzione SQL eseguita</div>
    <pre class="logpre">${esc(r.sql || 'Non disponibile (operazione registrata prima dell’aggiornamento del log)')}</pre>
    ${r.origine?.startsWith('App') ? '<div class="msub" style="margin:-8px 0 12px">Dall’app la query è generata dall’API di Supabase: i valori inviati sono qui sotto in “Dati”.</div>' : ''}
    <div class="loghead">Dati prima</div><pre class="logpre">${esc(json(r.prima))}</pre>
    <div class="loghead">Dati dopo</div><pre class="logpre">${esc(json(r.dopo))}</pre>`;
  openModal('modal-logdet');
}

// ---------- navigazione ----------
const titles = {
  dashboard: ['Dashboard', 'Panoramica attività'], anagrafiche: ['Anagrafiche soci', 'Gestione iscritti e tesseramenti'],
  abbonamenti: ['Abbonamenti', 'Listino piani e incasso ricorrente'],
  posta: ['Posta', 'Comunicazioni automatiche agli iscritti'],
  pagamenti: ['Pagamenti', 'Riepilogo incassi'], report: ['Report', 'Riepilogo serale delle modifiche'], log: ['Log attività', 'Tutte le modifiche al database, con utente e dettagli'],
  importa: ['Import abbonamenti', 'Dal vecchio gestionale: solo abbonamenti, le anagrafiche non vengono toccate'],
  tessere: ['Tessere', 'Tessere RFID, terminale ingresso e storico accessi'],
};
function go(view) {
  if (!view) return;                                // es. #btn-settings: ha classe .nav ma apre una modale
  if (sezioneNascosta(view)) view = 'dashboard';   // sezione nascosta dall'amministratore
  document.querySelectorAll('.view').forEach((v) => (v.hidden = true));
  $('#view-' + view).hidden = false;
  document.querySelectorAll('.nav').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $('#pg-title').textContent = titles[view][0];
  $('#pg-sub').textContent = titles[view][1];
  $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show');
  window.scrollTo(0, 0);
  if (view === 'pagamenti') loadPayments();
  if (view === 'report') loadReport();
  if (view === 'log') { logCache = null; loadLog(); }   // ogni apertura rilegge il log aggiornato
  if (view === 'importa') renderImporta();
  // sezione Tessere: la pagina di gestione di accessi/ incorporata (caricata alla prima apertura)
  if (view === 'tessere' && !$('#frame-tessere').src) $('#frame-tessere').src = 'accessi/gestione/?embed=1';
}

// contatore "accessi offline da verificare" sulla voce Tessere
function mostraContaTessere(n) {
  const c = $('#c-tessere');
  c.hidden = !n;
  c.textContent = n || '';
}
window.addEventListener('message', (e) => {
  if (e.origin === location.origin && e.data?.tipo === 'gymin-tessere') mostraContaTessere(e.data.daVerificare);
});
// contatore rosso "soci da verificare" sulla voce Import abbonamenti (import automatico di ogni mattina)
function mostraContaImport(n) {
  const c = $('#c-importa');
  c.hidden = !n;
  c.textContent = n || '';
}
async function caricaContaImport() { mostraContaImport(await contaDaVerificare()); }
async function caricaContaTessere() {
  const supa = await getSupa();
  const { count, error } = await supa.from('accessi_log').select('id', { count: 'exact', head: true })
    .eq('da_verificare', true).is('verificato_il', null);
  if (!error) mostraContaTessere(count);   // tabella assente (migrazione non applicata): nessun contatore
}

// ---------- lettore tessere USB: ricerca in Anagrafiche e associazione al socio ----------
// Il lettore (emulazione tastiera) "digita" il codice in pochi ms e chiude con Invio/Tab:
// lo si distingue dalla digitazione a mano per la velocità (stessa soglia del terminale accessi/).
// Con la finestra "Associa tessera" aperta il codice va all'associazione; altrimenti, in
// Anagrafiche senza finestre aperte, apre la scheda del socio.
const LETTORE_MAX_GAP_MS = 100;
const lettoreAnag = { buf: '', ultimo: -Infinity };
function onTastoAnagrafica(e) {
  const associa = !$('#modal-tessera').hidden;
  if (!associa && ($('#view-anagrafiche').hidden || document.querySelector('.overlay:not([hidden])'))) return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const t = e.timeStamp || performance.now();
  const veloce = t - lettoreAnag.ultimo <= LETTORE_MAX_GAP_MS;
  lettoreAnag.ultimo = t;
  if (e.key === 'Enter' || e.key === 'Tab') {
    const codice = veloce ? lettoreAnag.buf.replace(/\s+/g, '').toUpperCase() : '';
    lettoreAnag.buf = '';
    if (codice.length < 6) return;
    e.preventDefault();
    if (associa) { associaTessera(codice); return; }
    const q = $('#memsearch');                        // toglie dal campo di ricerca i caratteri "digitati" dal lettore
    if (q.value.includes(codice)) { q.value = q.value.replace(codice, '').trim(); memState.query = q.value; memState.page = 1; renderMembers(); }
    cercaPerTessera(codice);
    return;
  }
  if (e.key.length === 1) lettoreAnag.buf = veloce && lettoreAnag.buf ? lettoreAnag.buf + e.key : e.key;
}

let tesseraSid = null;
function openAssociaTessera(sid, nuovo = false) {
  const m = DATA.members.find((x) => x.sid === sid); if (!m) return;
  tesseraSid = sid;
  closeModal('modal-scheda');
  $('#modal-tessera .modal').innerHTML = `
    <div class="mhead"><div><h3>Associa tessera</h3><div class="msub">${esc(m.nome)} · ${esc(m.id)}</div></div>
      <button type="button" class="xbtn" data-close="modal-tessera">×</button></div>
    <div class="mbody" id="tessera-body">
      ${nuovo ? `<p style="margin:0 0 12px;color:var(--ink-2)">Socio aggiunto. Vuoi associargli subito una tessera?</p>` : ''}
      <div class="tessera-attesa"><b>Passa la tessera sul lettore…</b><span>Il codice viene letto e associato automaticamente.</span></div>
    </div>
    <div class="mfoot"><button type="button" class="btn-ghost" data-close="modal-tessera">${nuovo ? 'Salta' : 'Chiudi'}</button></div>`;
  lettoreAnag.buf = '';
  openModal('modal-tessera');
}
async function associaTessera(codice, conferma = false) {
  const m = DATA.members.find((x) => x.sid === tesseraSid); if (!m) return;
  const supa = await getSupa();
  const { data, error } = await supa.rpc('staff_assegna_tessera', { p_socio_id: m.sid, p_codice: codice, p_modo: 'aggiungi', p_conferma: conferma });
  if (error) { toast('Associazione tessera non riuscita: ' + error.message, 'warn'); return; }
  if (data.stato === 'conferma') {
    const a = data.altro_socio || {};
    $('#tessera-body').innerHTML = `<div class="tessera-attesa warn"><b>La tessera ${esc(data.codice)} è già di ${esc(`${a.nome || ''} ${a.cognome || ''}`.trim())}</b>
      <span>Associandola a ${esc(m.nome)} verrà disattivata per l’altro socio.</span>
      <div style="display:flex;gap:10px;justify-content:center;margin-top:10px"><button type="button" class="btn-ghost" id="tessera-annulla">Annulla</button><button type="button" class="btn-primary" id="tessera-conferma">Riassegna a ${esc(m.nome)}</button></div></div>`;
    $('#tessera-conferma').onclick = () => associaTessera(data.codice, true);
    $('#tessera-annulla').onclick = () => openAssociaTessera(m.sid);
    return;
  }
  closeModal('modal-tessera');
  toast(data.stato === 'gia_associata' ? `La tessera ${data.codice} è già di ${m.nome}` : `Tessera ${data.codice} associata a ${m.nome}`);
}

async function cercaPerTessera(codice) {
  const supa = await getSupa();
  const { data, error } = await supa.from('tessere').select('socio_id').eq('codice', codice).eq('attiva', true).maybeSingle();
  if (error) { toast('Ricerca tessera non riuscita: ' + error.message, 'warn'); return; }
  const m = data && DATA.members.find((x) => x.sid === data.socio_id);
  if (!m) { toast(data ? `Tessera ${codice}: socio non trovato` : `Tessera ${codice} non associata a nessun socio`, 'warn'); return; }
  openScheda(m.sid);
}

// ---------- aggiornamento automatico dopo gli ingressi dal terminale e gli import ----------
// Ogni 20 s (e quando la scheda del browser torna in primo piano) controlla l'ultimo id di
// accessi_log e di import_log: se è cambiato ricarica i dati, così residui e scadenze restano
// allineati anche dopo l'import automatico del mattino.
const AGGIORNA_MS = 20000;
let ultimoLogId = null;
let aggiornando = false;
let timerAggiorna = null;
let ultimoAccId = null;

// ---------- pop-up "Ingresso rifiutato" ----------
// Quando dal controllo periodico arrivano nuove righe negate in accessi_log, mostra a chi è
// collegato nome del socio, ora e motivo (già salvati dal terminale in motivo_codice/motivo).
const MOTIVI_RIFIUTO = {
  ingressi_esauriti: 'Ingressi finiti',
  scaduto: 'Abbonamento scaduto',
  nessun_abbonamento: 'Nessun abbonamento attivo',
  non_ancora_attivo: 'Abbonamento non ancora attivo',
  tessera_sconosciuta: 'Tessera non riconosciuta',
  qr_gia_usato: 'QR già usato',
};
const RIFIUTO_MAX_MIN = 15;   // righe offline sincronizzate dopo: niente pop-up per rifiuti vecchi
async function mostraIngressiRifiutati(supa, dopoId) {
  const { data, error } = await supa.from('accessi_log')
    .select('id, codice, motivo_codice, motivo, ts_terminale, ts_server, soci(nome, cognome)')
    .gt('id', dopoId).eq('esito', 'negato').order('id', { ascending: true }).limit(10);
  if (error || !data?.length) return;
  const limite = Date.now() - RIFIUTO_MAX_MIN * 60000;
  const righe = data.filter((r) => new Date(r.ts_terminale || r.ts_server).getTime() >= limite);
  if (!righe.length) return;
  const corpo = $('#rifiuto-body');
  const html = righe.map((r) => {
    const titolo = MOTIVI_RIFIUTO[r.motivo_codice] || r.motivo || 'Motivo non indicato';
    const dettaglio = r.motivo && r.motivo !== titolo ? r.motivo : '';
    const chi = r.soci ? `${r.soci.nome || ''} ${r.soci.cognome || ''}`.trim() : `Tessera ${r.codice}`;
    const ora = new Date(r.ts_terminale || r.ts_server).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    return `<div class="rifiuto-item"><div class="motivo">${esc(titolo)}</div><div class="chi">${esc(chi)}</div>
      <span>Ore ${esc(ora)}${dettaglio ? ' · ' + esc(dettaglio) : ''}</span></div>`;
  }).join('');
  if (corpo && !$('#modal-rifiuto').hidden) { corpo.insertAdjacentHTML('afterbegin', html); return; }   // pop-up già aperto: aggiunge in cima
  $('#modal-rifiuto .modal').innerHTML = `
    <div class="mhead"><div><h3>Ingresso rifiutato</h3><div class="msub">Il terminale non ha aperto il tornello</div></div>
      <button type="button" class="xbtn" data-close="modal-rifiuto">×</button></div>
    <div class="mbody" id="rifiuto-body">${html}</div>
    <div class="mfoot"><button type="button" class="btn-primary" data-close="modal-rifiuto">Ok, ho visto</button></div>`;
  openModal('modal-rifiuto');
}
function avviaAggiornamentoAutomatico() {
  controllaNuoviIngressi();
  if (timerAggiorna) return;                           // un solo timer anche se l'avvio si ripete (nuovo login)
  timerAggiorna = setInterval(controllaNuoviIngressi, AGGIORNA_MS);
  document.addEventListener('visibilitychange', controllaNuoviIngressi);
  segnalaPresenza();
  setInterval(segnalaPresenza, 60000);
  document.addEventListener('visibilitychange', segnalaPresenza);
}
// Utenti online in IPA Monitor: un segnale al minuto finché la scheda è visibile (errori ignorati).
async function segnalaPresenza() {
  if (document.hidden) return;
  try { const supa = await getSupa(); await supa?.schema('public').rpc('monitor_segnale'); } catch { /* */ }
}
async function controllaNuoviIngressi() {
  if (document.hidden || aggiornando || !DATA) return;
  aggiornando = true;
  try {
    const supa = await getSupa(); if (!supa) return;
    const ultimoId = async (tab) => {                    // tabella assente o non leggibile: 0, nessun aggiornamento
      const { data, error } = await supa.from(tab).select('id').order('id', { ascending: false }).limit(1);
      return error ? 0 : (data[0]?.id ?? 0);
    };
    const [acc, imp] = await Promise.all([ultimoId('accessi_log'), ultimoId('import_log')]);
    if (ultimoAccId !== null && acc > ultimoAccId) mostraIngressiRifiutati(supa, ultimoAccId).catch((e) => console.error(errMsg(e)));
    ultimoAccId = acc;
    const id = `${acc}|${imp}`;
    const cambiato = ultimoLogId !== null && id !== ultimoLogId;
    ultimoLogId = id;
    if (!cambiato) return;
    DATA = await loadData();
    renderAll();
    caricaContaTessere().catch(() => {});
    caricaContaImport().catch(() => {});
    caricaSezioni().catch(() => {});
    if (!$('#modal-scheda').hidden && schedaSid) openScheda(schedaSid);   // scheda aperta: mostra i dati nuovi
  } catch (err) {
    console.error(errMsg(err));
  } finally {
    aggiornando = false;
  }
}

// ---------- login ----------
async function ensureAuth() {
  const supa = await getSupa();
  if (!supa) {
    $('#loginerr').textContent = 'Configurazione Supabase mancante. Verifica il file di configurazione del deploy.';
    $('#login').hidden = false;
    return false;
  }

  const { data: { session }, error } = await supa.auth.getSession();
  if (error) {
    $('#loginerr').textContent = error.message || 'Sessione non disponibile.';
    $('#login').hidden = false;
    return false;
  }

  if (session) return true;
  $('#login').hidden = false;
  return false;
}

function wireEvents() {
  document.querySelectorAll('.nav').forEach((n) => n.addEventListener('click', () => go(n.dataset.view)));
  $('#th-scad').addEventListener('click', () => {
    memState.sort = memState.sort === null ? 'asc' : memState.sort === 'asc' ? 'desc' : null;
    memState.page = 1; renderMembers();
  });
  $('#memsearch').addEventListener('input', (e) => { memState.query = e.target.value; memState.page = 1; renderMembers(); });
  $('#memfilters').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    document.querySelectorAll('#memfilters .chip').forEach((c) => c.classList.remove('active'));
    b.classList.add('active'); memState.filter = b.dataset.f; memState.page = 1;
    $('#mem-expfilters').hidden = memState.filter !== 'In scadenza';
    renderMembers();
  });
  $('#mem-expfilters').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    document.querySelectorAll('#mem-expfilters .chip').forEach((c) => c.classList.toggle('active', c === b));
    memState.expWindow = +b.dataset.w; memState.page = 1; renderMembers();
  });
  $('#planfilters').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    document.querySelectorAll('#planfilters .chip').forEach((c) => c.classList.remove('active'));
    b.classList.add('active');
    planFilter = b.dataset.planState || 'attivo';
    renderPlans();
  });
  $('#mempager').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-p]'); if (!b) return;
    const p = b.dataset.p; if (p === 'prev') memState.page--; else if (p === 'next') memState.page++; else memState.page = +p;
    renderMembers();
  });
  $('#burger').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#scrim').classList.add('show'); });
  try { const s = localStorage.getItem('gymin-collapsed'); document.querySelector('.app').classList.toggle('collapsed', s === null ? true : s === '1'); } catch { document.querySelector('.app').classList.add('collapsed'); }
  $('#collapse').addEventListener('click', () => {
    const on = document.querySelector('.app').classList.toggle('collapsed');
    try { localStorage.setItem('gymin-collapsed', on ? '1' : '0'); } catch {}
    hideTip();
  });
  $('#scrim').addEventListener('click', () => { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show'); });
  $('#theme').addEventListener('click', () => {
    const r = document.documentElement;
    const cur = r.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light');
    r.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
  });

  $('#btn-nuovo').addEventListener('click', () => openSocioModal('new'));
  $('#socioform').addEventListener('submit', submitSocio);
  // controllo duplicati mentre si digita nome / cognome / email / telefono
  let dupTimer;
  ['#f-nome', '#f-cognome', '#f-email', '#f-tel'].forEach((id) => $(id).addEventListener('input', () => {
    $(id).classList.remove('invalid');
    clearTimeout(dupTimer);
    dupTimer = setTimeout(renderDuplicates, 250);
  }));
  $('#modal-dup').addEventListener('click', async (e) => {
    if (e.target.closest('[data-dup-back]')) return closeDupModal();
    const open = e.target.closest('[data-dup-open]');
    if (open) { closeDupModal(); closeModal('modal-socio'); return openScheda(open.dataset.dupOpen); }
    const use = e.target.closest('[data-dup-use]');
    const force = e.target.closest('[data-dup-force]');
    if (!use && !force) return;
    const f = pendingSocio;
    e.target.closest('.modal').querySelectorAll('button').forEach((b) => { b.disabled = true; });
    if (use) return useExistingSocio(use.dataset.dupUse);
    closeDupModal();
    await saveSocio(f);
  });
  $('#privacyform').addEventListener('submit', submitPrivacySocio);
  $('#btn-reminders').addEventListener('click', sendReminders);
  $('#exp-filters').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; expWindow = +b.dataset.w; renderDashboard(); });
  $('#btn-send-real-mail').addEventListener('click', sendRealMail);
  $('#btn-clear-posta').addEventListener('click', clearPosta);
  $('#btn-settings').addEventListener('click', openSettingsModal);
  $('#settingsform').addEventListener('submit', saveSettingsFromModal);
  $('#settings-reset').addEventListener('click', resetSettingsToDefault);
  $('#btn-gestisci-piani').addEventListener('click', openPlanManager);
  $('#planform').addEventListener('submit', submitPlanForm);
  $('#plan-reset').addEventListener('click', resetPlanForm);
  $('#r-piano').addEventListener('change', updateRinnovoPreview);
  $('#rinnovoform').addEventListener('submit', doRenew);
  $('#quickform').addEventListener('submit', doQuickRenew);
  $('#payfilters').addEventListener('click', (e) => {
    const c = e.target.closest('[data-p]'); if (!c) return;
    payState.period = c.dataset.p;
    loadPayments();
  });
  $('#payfor').addEventListener('click', () => { payState.sid = null; loadPayments(); });
  $('#btn-pagamento').addEventListener('click', openPagamentoModal);
  $('#payeditform').addEventListener('submit', submitPayEdit);
  $('#paydelform').addEventListener('submit', submitPayDel);
  $('#logtab').innerHTML += Object.entries(LOG_TAB).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('#logfilters').addEventListener('click', (e) => { const c = e.target.closest('[data-p]'); if (!c) return; logState.period = c.dataset.p; loadLog(); });
  $('#logtable tbody').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-log]'); if (tr) openLogDetail(tr.dataset.log); });
  $('#logtab').addEventListener('change', (e) => { logState.tab = e.target.value; loadLog(); });
  $('#logarch').addEventListener('click', (e) => { const c = e.target.closest('[data-a]'); if (!c) return; logState.arch = c.dataset.a === '1'; document.querySelectorAll('#logarch .chip').forEach((x) => x.classList.toggle('active', x === c)); loadLog(); });
  $('#btn-log-arch').addEventListener('click', toggleLogArchive);
  $('#btn-report-ora').addEventListener('click', aggiornaReportOggi);
  let logTimer;
  $('#logsearch').addEventListener('input', (e) => { clearTimeout(logTimer); logTimer = setTimeout(() => { logState.query = e.target.value; renderLog(); }, 150); });
  $('#pagamentoform').addEventListener('submit', submitPagamento);
  payPicker = socioPicker('p-socio', onPagamentoSocio);
  $('#p-piano').addEventListener('change', onPagamentoPiano);
  $('#p-tipo').addEventListener('change', onPagamentoPiano);
  $('#p-usato').addEventListener('change', updatePagamentoForm);
  let payTimer;
  $('#paysearch').addEventListener('input', (e) => {
    clearTimeout(payTimer);
    payTimer = setTimeout(() => { payState.query = e.target.value; renderPayments(); }, 150);
  });
  $('#posta tbody').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr) openMailPreview(+tr.dataset.i); });
  // delega globale: chiusura modali, rinnovo rapido, rinnovo con opzioni, apri scheda
  document.addEventListener('click', (e) => {
    const c = e.target.closest('[data-close]'); if (c) return closeModal(c.dataset.close);
    const ts = e.target.closest('[data-tessera]'); if (ts) return openAssociaTessera(ts.dataset.tessera);
    const qr = e.target.closest('[data-qr]'); if (qr) return inviaQrIngresso(qr.dataset.qr);
    const planEdit = e.target.closest('[data-plan-edit]'); if (planEdit) return editPlan(planEdit.dataset.planEdit);
    const planDel = e.target.closest('[data-plan-delete]'); if (planDel) return deletePlan(planDel.dataset.planDelete);
    const ed = e.target.closest('[data-edit]'); if (ed) return openSocioModal('edit', ed.dataset.edit);
    const rd = e.target.closest('[data-remind]'); if (rd) return sendReminderTo(rd.dataset.remind);
    const q = e.target.closest('[data-quickrenew]'); if (q) return quickRenew(q.dataset.quickrenew);
    const r = e.target.closest('[data-renew]'); if (r) return openRinnovoModal(r.dataset.renew);
    const en = e.target.closest('[data-entry]'); if (en) return registraIngresso(en.dataset.entry);
    const pay = e.target.closest('[data-payments]'); if (pay) return openPayments(pay.dataset.payments);
    const pe = e.target.closest('[data-payedit]'); if (pe) return openPayEdit(pe.dataset.payedit);
    const pd = e.target.closest('[data-paydel]'); if (pd) return openPayDel(pd.dataset.paydel);
    if (e.target.closest('[data-informativa]')) return openInformativa();
    const ps = e.target.closest('[data-privacy-socio]'); if (ps) return openPrivacySocio(ps.dataset.privacySocio);
    const rv = e.target.closest('[data-revoca]'); if (rv) return revocaMarketing(rv.dataset.revoca);
    const mm = e.target.closest('[data-member]'); if (mm) return openScheda(mm.dataset.member);
  });
  document.querySelectorAll('.overlay').forEach((o) => o.addEventListener('click', (e) => { if (e.target === o) closeModal(o.id); }));
  document.addEventListener('keydown', onTastoAnagrafica, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('.overlay:not([hidden])').forEach((o) => closeModal(o.id));
    if (e.key === 'Enter') { const mm = e.target.closest && e.target.closest('[data-member]'); if (mm) { e.preventDefault(); openScheda(mm.dataset.member); } }
  });

  $('#btn-logout').addEventListener('click', async () => {
    if (!confirm('Vuoi disconnetterti dal gestionale?')) return;
    const supa = await getSupa();
    if (supa) await supa.auth.signOut();
    location.reload();                           // riparte dalla schermata di login
  });
  $('#loginform')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const supa = await getSupa();
    const err = $('#loginerr'); err.textContent = '';
    if (!supa) {
      err.textContent = 'Configurazione Supabase mancante. Verifica il file config.js e le variabili del deploy.';
      return;
    }
    const { error } = await supa.auth.signInWithPassword({ email: $('#email').value, password: $('#pwd').value });
    if (error) { err.textContent = 'Accesso non riuscito: ' + error.message; return; }
    $('#login').hidden = true; boot();
  });
}

async function savePlanToSupabase(plan) {
  const supa = await getSupa();
  if (!supa) {
    throw new Error('Connessione Supabase non disponibile. Verifica la configurazione del database.');
  }

  if (!(await canManagePlans())) {
    throw new Error('Solo gli admin possono modificare i piani');
  }

  const payload = {
    nome: plan.name,
    prezzo: Number(plan.price || 0),
    durata_mesi: Number(plan.dur || 1),
    entrate: Number(plan.entrate || 0),
    descrizione: plan.descrizione || null,
    attivo: plan.attivo !== false,
  };

  if (plan.id) {
    const { error } = await supa.from('piani').update(payload).eq('id', plan.id);
    if (error) throw error;
  } else {
    const { data, error } = await supa.from('piani').insert(payload).select('id').single();
    if (error) throw error;
    plan.id = data.id;
  }
  DATA = await loadData();
  renderAll();
  return true;
}

async function deletePlanFromSupabase(id) {
  const supa = await getSupa();
  if (!supa) {
    throw new Error('Connessione Supabase non disponibile. Verifica la configurazione del database.');
  }
  if (!(await canManagePlans())) {
    throw new Error('Solo gli admin possono eliminare i piani');
  }
  const { error } = await supa.from('piani').delete().eq('id', id);
  if (error) throw error;
  DATA = await loadData();
  renderAll();
  return true;
}

function resetPlanForm() {
  $('#plan-name').value = '';
  $('#plan-price').value = '0';
  $('#plan-durata').value = '1';
  $('#plan-entrate').value = '0';
  $('#plan-descrizione').value = '';
  $('#plan-attivo').checked = true;
  $('#plan-save').textContent = 'Salva piano';
  $('#planform').dataset.planId = '';
}

async function openPlanManager() {
  if (!(await canManagePlans())) {
    toast('Solo gli admin possono gestire i piani', 'warn');
    return;
  }
  resetPlanForm();
  openModal('modal-plan-manager');
}

async function submitPlanForm(e) {
  e.preventDefault();
  const name = $('#plan-name').value.trim();
  const price = Number($('#plan-price').value || 0);
  const dur = Number($('#plan-durata').value || 1);
  const entrate = Number($('#plan-entrate').value || 0);
  const descrizione = $('#plan-descrizione').value.trim();
  const attivo = $('#plan-attivo').checked;
  if (!name) { toast('Inserisci un nome per il piano', 'warn'); return; }

  const plan = {
    id: $('#planform').dataset.planId || null,
    name,
    price,
    dur,
    entrate,
    descrizione,
    attivo,
    color: PLAN_COLORS[name] || 'var(--slate)',
    mcost: price / (dur || 1),
  };

  try {
    await savePlanToSupabase(plan);
    toast(plan.id ? `Piano aggiornato · ${name}` : `Piano creato · ${name}`);
    closeModal('modal-plan-manager');
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore salvataggio piano: ' + errMsg(err), 'warn');
  }
}

async function editPlan(id) {
  if (!(await canManagePlans())) {
    toast('Solo gli admin possono modificare i piani', 'warn');
    return;
  }
  const plan = DATA.plans.find((p) => (p.id || p.name) === id) || DATA.plans.find((p) => p.name === id);
  if (!plan) return;
  $('#planform').dataset.planId = plan.id || plan.name;
  $('#plan-name').value = plan.name;
  $('#plan-price').value = String(plan.price || 0);
  $('#plan-durata').value = String(plan.dur || 1);
  $('#plan-entrate').value = String(plan.entrate || 0);
  $('#plan-descrizione').value = plan.descrizione || '';
  $('#plan-attivo').checked = plan.attivo !== false;
  $('#plan-save').textContent = 'Aggiorna piano';
  openModal('modal-plan-manager');
}

async function deletePlan(id) {
  if (!(await canManagePlans())) {
    toast('Solo gli admin possono eliminare i piani', 'warn');
    return;
  }
  const plan = DATA.plans.find((p) => (p.id || p.name) === id) || DATA.plans.find((p) => p.name === id);
  if (!plan) return;
  const ok = await askConfirm(`Eliminare il piano <b>${esc(plan.name)}</b>?`, 'Elimina', ic.alert);
  if (!ok) return;
  try {
    await deletePlanFromSupabase(plan.id || plan.name);
    toast(`Piano eliminato · ${plan.name}`);
    closeModal('modal-plan-manager');
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore eliminazione piano: ' + errMsg(err), 'warn');
  }
}

// ---------- report serale (solo amministratore) ----------
// Lo genera pg_cron all'orario scelto in Impostazioni (migrations report_serale, report_orario); qui si leggono e si segnano come letti.
const repMsg = (html, color = 'var(--ink-3)') => `<tr><td colspan="6" style="text-align:center;color:${color};padding:28px">${html}</td></tr>`;
async function contaReportNonLetti() {
  const supa = await getSupa();
  const { count, error } = await supa.from('report_serali').select('giorno', { count: 'exact', head: true }).is('letto_il', null);
  $('#c-report').hidden = error || !count;   // tabella assente: niente badge
  $('#c-report').textContent = count || '';
}
async function loadReport() {
  $('#reptable tbody').innerHTML = repMsg('Caricamento…');
  try {
    const supa = await getSupa();
    const { data, error } = await supa.from('report_serali').select('giorno,riepilogo,letto_il,email_inviata_il').order('giorno', { ascending: false }).limit(60);
    if (error) throw error;
    $('#repcount').textContent = `${data.length} report`;
    $('#reptable tbody').innerHTML = data.length ? data.map(renderReportRow).join('') : repMsg(`Ancora nessun report: il primo arriva alle ${reportOra}.`);
    if (data.some((r) => !r.letto_il)) { await supa.rpc('segna_report_letti'); contaReportNonLetti(); }
  } catch (err) {
    console.error(errMsg(err));
    const msg = /report_serali/.test(errMsg(err)) ? 'Report non ancora attivi: esegui la migration "report_serale".' : `Errore caricamento report: ${esc(errMsg(err))}`;
    $('#reptable tbody').innerHTML = repMsg(msg, 'var(--bad)');
  }
}
function renderReportRow(r) {
  const x = r.riepilogo || {};
  const giorno = new Date(r.giorno + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
  const abb = (x.elenco_abbonamenti || []).map((a) => `<div>${esc(a.socio || '—')} · ${esc(a.piano || '—')}</div>`).join('');
  const pag = (x.elenco_pagamenti || []).map((p) => `<div>${esc(p.socio || '—')} · ${euro(Number(p.importo))} · ${esc(p.metodo || '')}</div>`).join('');
  const altro = [x.soci_modificati && `${x.soci_modificati} soci modificati`, x.abbonamenti_modificati && `${x.abbonamenti_modificati} abbonamenti modificati`,
    x.ingressi && `${x.ingressi} ingressi`, x.eliminazioni && `${x.eliminazioni} eliminazioni`].filter(Boolean).join(' · ');
  return `<tr${r.letto_il ? '' : ' style="font-weight:600"'}><td>${esc(giorno)}${r.email_inviata_il ? ' <span class="tag b" title="Inviato per email">email</span>' : ''}</td>
    <td>${x.nuovi_soci ?? 0}</td><td>${x.nuovi_abbonamenti ?? 0}</td><td>${x.pagamenti ?? 0} · ${euro(x.incassato || 0)}</td><td>${x.totale_modifiche ?? 0}</td>
    <td style="font-size:12.5px">${abb}${pag}${altro ? `<div style="color:var(--ink-3)">${esc(altro)}</div>` : ''}</td></tr>`;
}
async function aggiornaReportOggi() {
  try {
    const supa = await getSupa();
    const { error } = await supa.rpc('genera_report_serale');
    if (error) throw error;
    toast('Report di oggi aggiornato');
    loadReport();
  } catch (err) {
    console.error(errMsg(err));
    toast('Errore aggiornamento report: ' + errMsg(err), 'warn');
  }
}

// il Log attività è visibile solo all'amministratore (la stessa regola è applicata dal database)
const LOG_ADMIN = 'loriscuba@gmail.com';

// ---------- sezioni visibili agli altri utenti ----------
// Le sceglie l'amministratore da Impostazioni; condivise da tutti i PC (tabella app_impostazioni,
// chiave sezioni_staff). L'amministratore vede sempre tutto. Nasconde solo l'interfaccia.
const SEZIONI = [
  ['anagrafiche', 'Anagrafiche'], ['abbonamenti', 'Abbonamenti'], ['pagamenti', 'Pagamenti'], ['tessere', 'Tessere'],
  ['posta', 'Posta'], ['importa', 'Import abbonamenti'], ['ingressi', 'Dashboard · Ultimi 10 ingressi'],
];
const sezioneNascosta = (k) => !isAdmin && sezioniNascoste.includes(k);
async function caricaSezioni() {
  const supa = await getSupa();
  const { data, error } = await supa.from('app_impostazioni').select('valore').eq('chiave', 'sezioni_staff').maybeSingle();
  sezioniNascoste = !error && Array.isArray(data?.valore?.nascoste) ? data.valore.nascoste : [];   // tabella assente: tutto visibile
  applicaSezioni();
}
function applicaSezioni() {
  SEZIONI.forEach(([k]) => { const n = document.querySelector(`.nav[data-view="${k}"]`); if (n) n.hidden = sezioneNascosta(k); });
  $('#panel-ingressi').hidden = sezioneNascosta('ingressi');
  controllaTornello().catch(() => {});
  const attiva = document.querySelector('.nav.active')?.dataset.view;
  if (attiva && sezioneNascosta(attiva)) go('dashboard');
}
async function salvaSezioni() {
  const nascoste = [...document.querySelectorAll('#s-sezioni input[data-sez]')].filter((c) => !c.checked).map((c) => c.dataset.sez);
  const supa = await getSupa();
  const { error } = await supa.from('app_impostazioni')
    .upsert({ chiave: 'sezioni_staff', valore: { nascoste }, aggiornato_il: new Date().toISOString() });
  if (error) { toast(`Sezioni visibili non salvate: ${error.message}`, 'warn'); return false; }
  sezioniNascoste = nascoste;
  applicaSezioni();
  return true;
}
// ---------- orario del report serale ----------
// app_impostazioni, chiave report_ora: lo legge report_serale_cron (migration report_orario).
let reportOra = '20:00';
async function caricaReportOra() {
  const supa = await getSupa();
  const { data, error } = await supa.from('app_impostazioni').select('valore').eq('chiave', 'report_ora').maybeSingle();
  if (!error && /^\d{2}:\d{2}$/.test(data?.valore?.ora || '')) reportOra = data.valore.ora;
}
async function salvaReportOra() {
  const ora = $('#s-report-ora').value.slice(0, 5);
  if (ora === reportOra) return true;
  const supa = await getSupa();
  const { error } = await supa.from('app_impostazioni')
    .upsert({ chiave: 'report_ora', valore: { ora }, aggiornato_il: new Date().toISOString() });
  if (error) { toast(`Orario del report non salvato: ${error.message}`, 'warn'); return false; }
  reportOra = ora;
  return true;
}
// ---------- QR d'ingresso acceso/spento ----------
// app_impostazioni, chiave qr_ingresso: la leggono accessi_esegui, terminale_snapshot e terminale_ping
// (migration qr_interruttore). Spento: nella scheda socio sparisce "Invia QR d'ingresso".
let qrAttivo = true;
// "Invia QR d'ingresso" solo se il QR è attivo e la fotocamera del terminale non è Spenta.
const invioQrVisibile = () => qrAttivo && termImp.fotocamera !== 'off';
async function caricaQrAttivo() {
  const supa = await getSupa();
  const { data, error } = await supa.from('app_impostazioni').select('valore').eq('chiave', 'qr_ingresso').maybeSingle();
  if (!error && typeof data?.valore?.attivo === 'boolean') qrAttivo = data.valore.attivo;
}
async function salvaQrAttivo() {
  const attivo = $('#s-qr-attivo').checked;
  if (attivo === qrAttivo) return true;
  const supa = await getSupa();
  const { error } = await supa.from('app_impostazioni')
    .upsert({ chiave: 'qr_ingresso', valore: { attivo }, aggiornato_il: new Date().toISOString() });
  if (error) { toast(`QR d'ingresso non salvato: ${error.message}`, 'warn'); return false; }
  qrAttivo = attivo;
  return true;
}
// ---------- terminale d'ingresso: Shelly e fotocamera ----------
// app_impostazioni, chiave terminale_ingresso: la legge terminale_ping (migration terminale_impostazioni).
let termImp = { shelly_url: '', fotocamera: '' };
async function caricaTerminale() {
  const supa = await getSupa();
  const { data, error } = await supa.from('app_impostazioni').select('valore').eq('chiave', 'terminale_ingresso').maybeSingle();
  if (!error && data?.valore) termImp = { shelly_url: data.valore.shelly_url || '', fotocamera: data.valore.fotocamera || '' };
}
async function salvaTerminale() {
  const valore = { shelly_url: $('#s-term-shelly').value.trim().replace(/\/+$/, ''), fotocamera: $('#s-term-cam').value };
  if (valore.shelly_url && valore.shelly_url !== 'off' && !/^https?:\/\/.+/i.test(valore.shelly_url)) {
    toast('Indirizzo Shelly non valido: scrivi ad esempio http://192.168.1.50', 'warn'); return false;
  }
  if (valore.shelly_url === termImp.shelly_url && valore.fotocamera === termImp.fotocamera) return true;
  const supa = await getSupa();
  const { error } = await supa.from('app_impostazioni')
    .upsert({ chiave: 'terminale_ingresso', valore, aggiornato_il: new Date().toISOString() });
  if (error) { toast(`Impostazioni del terminale non salvate: ${error.message}`, 'warn'); return false; }
  termImp = valore;
  return true;
}
// ---------- scadenza licenza ----------
// L'amministratore imposta data/ora da Impostazioni (app_impostazioni, chiave licenza);
// il blocco vero e proprio è in licenza.js e vale solo per l'utente indicato lì.
const IS_TEST = (window.GYMIN_CONFIG || {}).ENV === 'test';
let licenzaScadenza = null;   // ISO, null = nessun blocco
let utenteEmail = '';
const pad2 = (n) => String(n).padStart(2, '0');
function isoToLocalInput(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
async function caricaLicenza() {
  const supa = await getSupa();
  const { data, error } = await supa.from('app_impostazioni').select('valore').eq('chiave', 'licenza').maybeSingle();
  if (error) return;
  licenzaScadenza = data?.valore?.scadenza || null;
  window.gyminLicenza?.(utenteEmail, licenzaScadenza, avvisaSblocco);
}
// email a LOG_ADMIN quando viene inserita la chiave. In test MAILER_API_URL è vuoto
// (niente email ai soci), quindi si chiama direttamente la funzione send-mail del progetto.
async function avvisaSblocco(email, scadenza) {
  const cfg = window.GYMIN_CONFIG || {};
  const url = cfg.MAILER_API_URL || (cfg.SUPABASE_URL ? cfg.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/send-mail' : '');
  try {
    const supa = await getSupa();
    const { data: { session } = {} } = await supa.auth.getSession();
    if (!url || !session?.access_token) throw new Error('sessione o indirizzo della funzione mancanti');
    const quando = new Date().toLocaleString('it-IT');
    const scad = scadenza ? new Date(scadenza).toLocaleString('it-IT') : '—';
    const html = `<p>La chiave di licenza è stata inserita.</p><ul><li>Utente: <b>${esc(email)}</b></li>`
      + `<li>Data e ora: ${quando}</li><li>Scadenza impostata: ${scad}</li><li>Ambiente: ${IS_TEST ? 'test' : 'produzione'}</li></ul>`;
    const r = await fetch(url, {
      method: 'POST', headers: buildMailerHeaders(cfg, session.access_token),
      body: JSON.stringify({ to: LOG_ADMIN, subject: `GymIN · licenza attivata da ${email}`, html, tipo: 'licenza', rif: `licenza:${Date.now()}` }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  } catch (err) {
    console.error('Avviso licenza non inviato:', errMsg(err));
  }
}
async function salvaLicenza() {
  const v = $('#s-licenza').value;
  const scadenza = v ? new Date(v).toISOString() : null;
  const supa = await getSupa();
  const { error } = await supa.from('app_impostazioni')
    .upsert({ chiave: 'licenza', valore: { scadenza }, aggiornato_il: new Date().toISOString() });
  if (error) { toast(`Scadenza licenza non salvata: ${error.message}`, 'warn'); return false; }
  licenzaScadenza = scadenza;
  return true;
}
async function setupUser() {
  const supa = await getSupa();
  const { data: { user } } = await supa.auth.getUser();
  const email = (user?.email || '').toLowerCase();
  const admin = email === LOG_ADMIN;
  isAdmin = admin;
  utenteEmail = email;
  $('.nav[data-view="log"]').hidden = !admin;
  $('.nav[data-view="report"]').hidden = !admin;
  if (admin) { contaReportNonLetti(); caricaReportOra().catch(() => {}); }
  caricaTerminale().catch(() => {});
  caricaQrAttivo().catch(() => {});
  $('#u-name').textContent = admin ? 'Admin' : (email.split('@')[0] || 'Utente');
  $('#u-role').textContent = admin ? 'Amministratore' : 'Staff';
  $('#u-avatar').textContent = admin ? 'AD' : (email.slice(0, 2).toUpperCase() || '—');
}

// Stato del tornello (Shelly) riportato dal terminale d'ingresso: pallino nella barra in alto e
// avviso "Tornello offline" che il coach può nascondere (ricompare al guasto successivo).
const TORN_CONTROLLO_MS = 30000;
const TORN_SILENZIO_MS = 5 * 60000;            // terminale muto da 5 minuti: stato del tornello sconosciuto → offline
const TORN_NASCOSTO = 'gymin.tornelloNascosto';
const tornStore = {
  get: () => { try { return localStorage.getItem(TORN_NASCOSTO); } catch { return null; } },
  set: (v) => { try { v ? localStorage.setItem(TORN_NASCOSTO, v) : localStorage.removeItem(TORN_NASCOSTO); } catch { /* niente storage */ } },
};
async function controllaTornello() {
  // modulo Tessere spento per lo staff (Impostazioni → sezioni visibili): niente pallino né avviso
  if (sezioneNascosta('tessere')) { $('#torn-stato').hidden = true; $('#torn-avviso').hidden = true; return; }
  const supa = await getSupa();
  const { data, error } = await supa.from('terminali').select('nome, tornello_ok, tornello_errore, tornello_controllo')
    .eq('attivo', true).not('tornello_controllo', 'is', null);
  if (error) return;                             // colonne non ancora create: nessun indicatore
  const pill = $('#torn-stato');
  const box = $('#torn-avviso');
  if (!data?.length) { pill.hidden = true; box.hidden = true; return; }
  const guasti = data.map((t) => {
    const muto = Date.now() - new Date(t.tornello_controllo).getTime() > TORN_SILENZIO_MS;
    if (muto) return `${t.nome}: App Ingresso spenta o senza rete dalle ${new Date(t.tornello_controllo).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
    return t.tornello_ok ? null : `${t.nome}: ${t.tornello_errore || 'lo Shelly non risponde'}`;
  }).filter(Boolean);
  const ok = !guasti.length;
  if (ok) tornStore.set(null);                   // tornato online: il prossimo guasto mostra di nuovo l'avviso
  pill.hidden = false;
  pill.classList.toggle('off', !ok);
  pill.querySelector('.torn-lbl').textContent = ok ? 'Tornello' : 'Tornello offline';
  pill.title = ok ? 'Tornello raggiungibile' : guasti.join('\n');
  box.hidden = ok || tornStore.get() === '1';
  $('#torn-avviso-motivo').textContent = guasti.join(' · ');
}

async function boot() {
  const ok = await ensureAuth();
  if (!ok) return;
  try { await setupUser(); } catch (err) { console.error(errMsg(err)); }
  caricaSezioni().catch((err) => console.error(errMsg(err)));
  caricaLicenza().catch((err) => console.error(errMsg(err)));
  setInterval(() => caricaLicenza().catch(() => {}), 60000);   // nuova scadenza senza ricaricare
  $('#torn-avviso-nascondi').addEventListener('click', () => { tornStore.set('1'); $('#torn-avviso').hidden = true; });
  controllaTornello().catch(() => {});
  setInterval(() => controllaTornello().catch(() => {}), TORN_CONTROLLO_MS);
  caricaContaTessere().catch(() => {});
  caricaContaImport().catch(() => {});

  try {
    DATA = await loadData();
    renderAll();
    avviaAggiornamentoAutomatico();
  } catch (err) {
    console.error(errMsg(err));
    $('#loginerr').textContent = errMsg(err) || 'Impossibile connettersi al database Supabase.';
    $('#login').hidden = false;
  }
}

wireEvents();
initImporta({
  toast, askConfirm: (m, ok) => askConfirm(m, ok, ic.alert), onConta: mostraContaImport,
  onDone: async () => { try { DATA = await loadData(); renderAll(); } catch (err) { console.error(errMsg(err)); } },
});
boot();
