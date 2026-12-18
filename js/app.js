import { h, clear } from './dom.js';
import * as R from './rules.js';
import { openDatabase, Repo, chargerExemple, demoMigration, getVersion, migrate, CONFLICT_SQL } from './db.js';
import { idbGet, idbSet } from './storage.js';

const HOUR_PX = 44;
const S = { SQL: null, repo: null, user: null, tab: 'calendrier', salle: null, lundi: null, form: null, libres: null, selected: null, flash: null, installEvt: null, update: null };
const TABS = [['calendrier', 'Calendrier'], ['reserver', 'Réserver'], ['libres', 'Salles libres'], ['validation', 'Validation'], ['stats', 'Statistiques'], ['donnees', 'Données']];
const $root = document.getElementById('app');

// ---------- utilitaires ----------
function friendly(e) {
  const m = String(e?.message || e).replace(/^Error:\s*/, '');
  if (/CHECK constraint failed/i.test(m)) return 'Valeurs refusées par la base (contrainte CHECK) : vérifiez date (lundi–vendredi), horaires 07:00–19:00 et fin après début.';
  if (/FOREIGN KEY/i.test(m)) return 'Référence inconnue (salle, utilisateur ou équipement).';
  if (/UNIQUE/i.test(m)) return 'Cette valeur existe déjà.';
  return m;
}
const flash = (kind, text) => { S.flash = { kind, text }; };
const timeOptions = (sel) => {
  const out = [];
  for (let m = R.toMinutes(R.OUVERTURE); m <= R.toMinutes(R.FERMETURE); m += 30) out.push(h('option', { value: R.toTime(m), selected: R.toTime(m) === sel }, R.toTime(m)));
  return out;
};
const download = (name, data, type) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const statutBadge = (s) => h('span', { class: `badge ${s === 'validé' ? 'ok' : s === 'refusé' ? 'ko' : 'wait'}` }, s);
const nextWorkday = (iso) => { const wd = R.jourSemaine(iso); return wd === 6 ? R.addDays(iso, 2) : wd === 0 ? R.addDays(iso, 1) : iso; };

// ---------- persistance ----------
let saveTimer;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { const bytes = S.repo.db.export(); S.repo.db.run('PRAGMA foreign_keys = ON'); await idbSet('sqlite', bytes); }
    catch (e) { console.error('Sauvegarde impossible', e); }
  }, 150);
}

async function boot() {
  S.SQL = await window.initSqlJs({ locateFile: (f) => `vendor/${f}` });
  let bytes = null;
  try { bytes = await idbGet('sqlite'); } catch { /* stockage indisponible : base en mémoire */ }
  const db = openDatabase(S.SQL, bytes || undefined);
  S.repo = new Repo(db, persist);
  if (!bytes) {
    const d = await (await fetch('donnees.json')).json();
    chargerExemple(S.repo, d);
  }
  S.user = S.repo.utilisateurs().find((u) => u.id === Number(safeGet('user'))) || S.repo.utilisateurs()[0];
  S.salle = S.repo.salles()[0].code;
  const t = R.aujourdhui();
  S.lundi = R.lundiDe(S.repo.premiereDate(t) || nextWorkday(t));
  render();
}
const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignoré */ } };

// ---------- rendu général ----------
function render() {
  clear($root);
  const pending = S.repo.enAttente().length;
  $root.append(...[
    h('header', { class: 'top' },
      h('h1', {}, 'Réservation de salles'),
      h('label', { class: 'who' }, 'Connecté : ',
        h('select', { onchange: (e) => { S.user = S.repo.utilisateurs().find((u) => u.id === Number(e.target.value)); safeSet('user', S.user.id); S.form = null; render(); } },
          S.repo.utilisateurs().map((u) => h('option', { value: u.id, selected: u.id === S.user.id }, `${u.nom} (${u.role})`)))),
      h('span', { class: `net ${navigator.onLine ? 'on' : 'off'}`, id: 'net' }, navigator.onLine ? 'en ligne' : 'hors ligne'),
      S.installEvt && h('button', { class: 'ghost', onclick: async () => { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; render(); } }, 'Installer')),
    S.update && h('div', { class: 'banner' }, 'Une nouvelle version est disponible. ',
      h('button', { onclick: () => S.update.postMessage('SKIP_WAITING') }, 'Mettre à jour')),
    h('nav', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) =>
      h('button', { role: 'tab', 'aria-selected': String(S.tab === id), class: S.tab === id ? 'active' : '', onclick: () => { S.tab = id; S.flash = null; render(); } },
        label, id === 'validation' && pending ? h('span', { class: 'count' }, pending) : null))),
    S.flash && h('div', { class: `flash ${S.flash.kind}`, role: 'status' }, S.flash.text),
    h('main', {}, { calendrier: vueCalendrier, reserver: vueReserver, libres: vueLibres, validation: vueValidation, stats: vueStats, donnees: vueDonnees }[S.tab]()),
  ].filter(Boolean));
}

// ---------- Calendrier hebdomadaire ----------
function vueCalendrier() {
  const salles = S.repo.salles();
  const jours = R.joursSemaine(S.lundi);
  const res = S.repo.reservationsSemaine(S.salle, S.lundi);
  const salle = salles.find((s) => s.code === S.salle);
  const hours = Array.from({ length: 12 }, (_, i) => 7 + i);

  const gutter = h('div', { class: 'gutter' }, h('div', { class: 'dayhead' }, ''), h('div', { class: 'gbody', style: { height: `${12 * HOUR_PX}px` } },
    hours.map((hr) => h('div', { class: 'glabel', style: { top: `${(hr - 7) * HOUR_PX}px` } }, `${String(hr).padStart(2, '0')}h`))));

  const cols = jours.map((j) => {
    const body = h('div', { class: 'daybody', style: { height: `${12 * HOUR_PX}px` }, title: 'Cliquer sur un créneau libre pour réserver',
      onclick: (e) => {
        if (e.target !== body) return;
        const min = R.toMinutes(R.OUVERTURE) + Math.floor((e.offsetY / HOUR_PX) * 2) * 30;
        S.form = { ...defaultForm(), salle: S.salle, date: j, debut: R.toTime(min), fin: R.toTime(Math.min(min + 60, R.toMinutes(R.FERMETURE))) };
        S.tab = 'reserver'; render();
      } });
    for (const r of res.filter((x) => x.date === j)) {
      const top = ((R.toMinutes(r.heure_debut) - 420) / 60) * HOUR_PX, height = (R.duree(r.heure_debut, r.heure_fin) / 60) * HOUR_PX;
      body.append(h('button', { class: `block ${r.statut === 'validé' ? 'ok' : 'wait'} ${S.selected === r.id ? 'sel' : ''}`, style: { top: `${top}px`, height: `${height - 2}px` },
        onclick: (e) => { e.stopPropagation(); S.selected = r.id; render(); } },
        h('b', {}, `${r.heure_debut}–${r.heure_fin}`), h('span', {}, r.motif || r.utilisateur_nom)));
    }
    return h('div', { class: `daycol ${j === R.aujourdhui() ? 'today' : ''}` }, h('div', { class: 'dayhead' }, R.libelleJour(j)), body);
  });

  const controls = h('div', { class: 'bar' },
    h('label', {}, 'Salle ', h('select', { onchange: (e) => { S.salle = e.target.value; S.selected = null; render(); } },
      salles.map((s) => h('option', { value: s.code, selected: s.code === S.salle }, `${s.code} – ${s.nom}`)))),
    h('div', { class: 'weeknav' },
      h('button', { onclick: () => { S.lundi = R.addDays(S.lundi, -7); render(); }, 'aria-label': 'Semaine précédente' }, '‹'),
      h('button', { onclick: () => { S.lundi = R.lundiDe(nextWorkday(R.aujourdhui())); render(); } }, 'Aujourd’hui'),
      h('button', { onclick: () => { S.lundi = R.addDays(S.lundi, 7); render(); }, 'aria-label': 'Semaine suivante' }, '›')),
    h('span', { class: 'muted' }, `Semaine du ${R.libelleJour(S.lundi, { day: '2-digit', month: 'long', year: 'numeric' })}`));

  const info = h('p', { class: 'muted' }, `${salle.nom} · ${salle.capacite} places · ${salle.type}${salle.projecteur ? ' · projecteur' : ''}`);
  return h('section', {}, controls, info, h('div', { class: 'cal' }, gutter, cols), S.selected ? detail(S.selected) : h('p', { class: 'muted' }, 'Touchez une réservation pour voir le détail.'));
}

function detail(id) {
  const r = S.repo.reservation(id);
  if (!r) return null;
  const peutGerer = S.user.role === 'responsable';
  const act = (fn, msg) => () => { try { fn(); flash('ok', msg); } catch (e) { flash('err', friendly(e)); } render(); };
  return h('article', { class: 'card' },
    h('h3', {}, `${r.salle_nom} — ${R.libelleJour(r.date, { weekday: 'long', day: 'numeric', month: 'long' })}`),
    h('p', {}, `${r.heure_debut} – ${r.heure_fin} · `, statutBadge(r.statut)),
    h('p', {}, `Motif : ${r.motif || '—'}`), h('p', {}, `Réservé par ${r.utilisateur_nom} (${r.utilisateur_role}) · ${r.participants} participant(s)`),
    h('p', {}, `Équipements : ${r.equipements || 'aucun'}`),
    h('div', { class: 'row' },
      peutGerer && r.statut === 'demandé' && h('button', { onclick: act(() => S.repo.changerStatut(id, 'validé'), 'Réservation validée') }, 'Valider'),
      peutGerer && r.statut === 'demandé' && h('button', { class: 'danger', onclick: act(() => S.repo.changerStatut(id, 'refusé'), 'Réservation refusée') }, 'Refuser'),
      (peutGerer || r.utilisateur === S.user.id) && h('button', { class: 'ghost', onclick: () => { if (confirm('Annuler définitivement cette réservation ?')) act(() => { S.repo.annuler(id); S.selected = null; }, 'Réservation annulée')(); } }, 'Annuler la réservation')));
}

// ---------- Réserver ----------
function defaultForm() {
  const d = nextWorkday(R.aujourdhui());
  return { salle: S.repo.salles()[0].code, date: d, debut: '08:00', fin: '10:00', participants: 20, motif: '', equipements: new Set() };
}
function vueReserver() {
  const f = (S.form ||= defaultForm());
  if (!(f.equipements instanceof Set)) f.equipements = new Set();
  const salles = S.repo.salles();
  const apercu = h('div', { class: 'preview', 'aria-live': 'polite' });
  const equipBox = h('div', { class: 'equips' });
  const result = h('div', { role: 'alert' });

  const refresh = () => {
    clear(apercu); clear(equipBox);
    const salle = salles.find((s) => s.code === f.salle);
    if (f.debut >= f.fin) { apercu.append(h('span', { class: 'badge ko' }, 'La fin doit être après le début')); }
    else {
      const c = S.repo.conflits(f.salle, f.date, f.debut, f.fin);
      apercu.append(h('span', { class: `badge ${c ? 'ko' : 'ok'}` }, c ? `⛔ ${c} conflit(s) sur ce créneau` : '✅ Créneau libre'));
      if (f.participants > salle.capacite) apercu.append(h('span', { class: 'badge ko' }, `Capacité ${salle.capacite} dépassée`));
      if (S.user.role === 'délégué' && salle.type !== 'TP') apercu.append(h('span', { class: 'badge ko' }, 'Délégué : salles de TP uniquement'));
    }
    const libres = f.debut < f.fin ? new Set(S.repo.equipementsLibres(f.date, f.debut, f.fin).map((e) => e.code)) : new Set();
    for (const code of [...f.equipements]) if (!libres.has(code)) f.equipements.delete(code);
    for (const e of S.repo.equipements()) {
      const ok = libres.has(e.code);
      equipBox.append(h('label', { class: ok ? '' : 'disabled' },
        h('input', { type: 'checkbox', checked: f.equipements.has(e.code), disabled: !ok, onchange: (ev) => { ev.target.checked ? f.equipements.add(e.code) : f.equipements.delete(e.code); } }),
        ` ${e.designation}`, !ok ? h('small', {}, e.etat === 'hors service' ? ' (hors service)' : ' (occupé)') : null));
    }
  };
  const bind = (key, conv = (v) => v) => (e) => { f[key] = conv(e.target.value); refresh(); };

  const form = h('form', { class: 'card form', onsubmit: (e) => {
    e.preventDefault(); clear(result);
    try {
      const id = S.repo.creerReservation({ salle: f.salle, utilisateur: S.user.id, date: f.date, debut: f.debut, fin: f.fin, motif: f.motif, participants: f.participants, equipements: [...f.equipements] });
      S.selected = id; S.salle = f.salle; S.lundi = R.lundiDe(f.date); S.tab = 'calendrier'; S.form = null;
      flash('ok', S.user.role === 'responsable' ? 'Réservation enregistrée (statut « demandé » : à valider).' : 'Demande enregistrée, en attente de validation.');
      render();
    } catch (err) { result.append(h('div', { class: 'flash err' }, friendly(err))); }
  } },
    h('h2', {}, 'Nouvelle réservation'),
    h('label', {}, 'Salle', h('select', { onchange: bind('salle') }, salles.map((s) => h('option', { value: s.code, selected: s.code === f.salle }, `${s.code} – ${s.nom} (${s.capacite} places)`)))),
    h('label', {}, 'Date (lundi–vendredi)', h('input', { type: 'date', required: true, value: f.date, onchange: bind('date') })),
    h('div', { class: 'two' },
      h('label', {}, 'Début', h('select', { onchange: bind('debut') }, timeOptions(f.debut))),
      h('label', {}, 'Fin', h('select', { onchange: bind('fin') }, timeOptions(f.fin)))),
    h('label', {}, 'Participants', h('input', { type: 'number', min: 1, required: true, value: f.participants, oninput: bind('participants', Number) })),
    h('label', {}, 'Motif', h('input', { type: 'text', maxlength: 120, value: f.motif, oninput: (e) => { f.motif = e.target.value; } })),
    h('fieldset', {}, h('legend', {}, 'Équipements'), equipBox),
    apercu,
    h('button', { type: 'submit' }, 'Envoyer la demande'), result);
  refresh();
  return form;
}

// ---------- Recherche de salles libres ----------
function vueLibres() {
  const q = (S.libres ||= { capacite: 40, date: R.prochainJour(R.aujourdhui(), 2), debut: '10:00', fin: '12:00', type: '', projecteur: false });
  const out = h('div', { class: 'results' });
  const run = () => {
    clear(out);
    if (q.debut >= q.fin) { out.append(h('p', { class: 'flash err' }, 'La fin doit être après le début.')); return; }
    const rows = S.repo.sallesLibres(q);
    out.append(h('p', { class: 'muted' }, `${rows.length} salle(s) libre(s) — ${R.libelleJour(q.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${q.debut}–${q.fin}, au moins ${q.capacite} places`));
    for (const s of rows) out.append(h('div', { class: 'card item' },
      h('div', {}, h('b', {}, `${s.code} – ${s.nom}`), h('div', { class: 'muted' }, `${s.capacite} places · ${s.type}${s.projecteur ? ' · projecteur' : ''}`)),
      h('button', { onclick: () => { S.form = { ...defaultForm(), salle: s.code, date: q.date, debut: q.debut, fin: q.fin, participants: Math.min(q.capacite, s.capacite) }; S.tab = 'reserver'; render(); } }, 'Réserver')));
    if (!rows.length) out.append(h('p', {}, 'Aucune salle disponible sur ce créneau.'));
  };
  const on = (key, conv = (v) => v) => (e) => { q[key] = conv(e.target.value); run(); };
  const el = h('section', {},
    h('form', { class: 'card form', onsubmit: (e) => e.preventDefault() },
      h('h2', {}, 'Trouver une salle libre'),
      h('label', {}, 'Capacité minimale', h('input', { type: 'number', min: 1, value: q.capacite, oninput: on('capacite', (v) => Math.max(1, Number(v) || 1)) })),
      h('label', {}, 'Date', h('input', { type: 'date', value: q.date, onchange: on('date') })),
      h('div', { class: 'two' },
        h('label', {}, 'De', h('select', { onchange: on('debut') }, timeOptions(q.debut))),
        h('label', {}, 'À', h('select', { onchange: on('fin') }, timeOptions(q.fin)))),
      h('label', {}, 'Type', h('select', { onchange: on('type') }, [['', 'Tous'], ['amphi', 'Amphithéâtre'], ['TP', 'Salle de TP'], ['réunion', 'Réunion']].map(([v, l]) => h('option', { value: v, selected: v === q.type }, l)))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: q.projecteur, onchange: (e) => { q.projecteur = e.target.checked; run(); } }), ' Avec projecteur')),
    out);
  run();
  return el;
}

// ---------- Validation (responsable) ----------
function vueValidation() {
  const rows = S.repo.enAttente();
  const resp = S.user.role === 'responsable';
  return h('section', {},
    h('h2', {}, 'Demandes en attente'),
    !resp && h('p', { class: 'flash warn' }, 'Seul le responsable peut valider ou refuser. Changez d’utilisateur en haut de l’écran.'),
    !rows.length && h('p', { class: 'muted' }, 'Aucune demande en attente.'),
    rows.map((r) => h('div', { class: 'card item' },
      h('div', {}, h('b', {}, `${r.salle_nom} · ${R.libelleJour(r.date)} ${r.heure_debut}–${r.heure_fin}`),
        h('div', { class: 'muted' }, `${r.utilisateur_nom} · ${r.participants} part. · ${r.motif || 'sans motif'}`)),
      resp && h('div', { class: 'row' },
        h('button', { onclick: () => { try { S.repo.changerStatut(r.id, 'validé'); flash('ok', 'Réservation validée'); } catch (e) { flash('err', friendly(e)); } render(); } }, 'Valider'),
        h('button', { class: 'danger', onclick: () => { S.repo.changerStatut(r.id, 'refusé'); flash('ok', 'Réservation refusée'); render(); } }, 'Refuser')))));
}

// ---------- Statistiques ----------
function vueStats() {
  const rows = S.repo.occupation(S.lundi);
  const parStatut = S.repo.all(`SELECT statut, COUNT(*) AS n FROM reservations WHERE date BETWEEN :du AND :au GROUP BY statut`, { du: S.lundi, au: R.addDays(S.lundi, 4) });
  return h('section', {},
    h('div', { class: 'bar' }, h('h2', {}, 'Taux d’occupation'),
      h('div', { class: 'weeknav' },
        h('button', { onclick: () => { S.lundi = R.addDays(S.lundi, -7); render(); } }, '‹'),
        h('button', { onclick: () => { S.lundi = R.lundiDe(nextWorkday(R.aujourdhui())); render(); } }, 'Aujourd’hui'),
        h('button', { onclick: () => { S.lundi = R.addDays(S.lundi, 7); render(); } }, '›'))),
    h('p', { class: 'muted' }, `Semaine du ${R.libelleJour(S.lundi, { day: '2-digit', month: 'long', year: 'numeric' })} · ${R.minutesOuvertes() / 60} h ouvertes par salle (5 j × 12 h) · réservations refusées exclues`),
    rows.map((r) => { const t = R.tauxOccupation(r.minutes); return h('div', { class: 'card stat' },
      h('div', { class: 'row between' }, h('b', {}, `${r.code} – ${r.nom}`), h('b', {}, `${t} %`)),
      h('div', { class: 'meter', role: 'img', 'aria-label': `${t} % d’occupation` }, h('div', { style: { width: `${Math.min(t, 100)}%` } })),
      h('small', { class: 'muted' }, `${r.minutes / 60} h réservées · ${r.nb} réservation(s)`)); }),
    h('p', { class: 'muted' }, parStatut.length ? `Statuts de la semaine : ${parStatut.map((s) => `${s.n} ${s.statut}`).join(', ')}` : 'Aucune réservation cette semaine.'));
}

// ---------- Données : export, import, migration ----------
function vueDonnees() {
  const log = h('pre', { class: 'log', 'aria-live': 'polite' });
  const say = (lines) => { log.textContent = [].concat(lines).join('\n'); };
  const stamp = new Date().toISOString().slice(0, 10);
  const fileInput = h('input', { type: 'file', accept: '.json,.sqlite,.db', hidden: true, onchange: async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (/\.json$/i.test(file.name)) { S.repo.importJSON(JSON.parse(await file.text())); say(`Import JSON réussi : ${file.name}`); }
      else {
        const db = new S.SQL.Database(new Uint8Array(await file.arrayBuffer()));
        if (getVersion(db) > 2) throw new Error('Version de base plus récente que l’application');
        db.run('PRAGMA foreign_keys = ON'); const l = migrate(db);
        S.repo.db.close(); S.repo.db = db; S.repo.onChange(); say([`Import SQLite réussi : ${file.name}`, ...l]);
      }
      S.selected = null; S.user = S.repo.utilisateurs().find((u) => u.id === S.user.id) || S.repo.utilisateurs()[0];
      flash('ok', 'Données importées'); render();
    } catch (err) { say(`Import refusé, base inchangée : ${friendly(err)}`); }
    e.target.value = '';
  } });
  return h('section', {},
    h('h2', {}, 'Sauvegarde et données'),
    h('div', { class: 'card' },
      h('p', {}, `Base SQLite locale (IndexedDB) · schéma v${getVersion(S.repo.db)} · ${S.repo.one('SELECT COUNT(*) AS n FROM reservations').n} réservation(s)`),
      h('div', { class: 'row wrap' },
        h('button', { onclick: () => download(`reservations-${stamp}.json`, JSON.stringify(S.repo.exportJSON(), null, 2), 'application/json') }, 'Exporter JSON'),
        h('button', { onclick: () => download(`reservations-${stamp}.csv`, '\ufeff' + S.repo.exportCSV(), 'text/csv;charset=utf-8') }, 'Exporter CSV'),
        h('button', { onclick: () => { const b = S.repo.db.export(); S.repo.db.run('PRAGMA foreign_keys = ON'); download(`reservations-${stamp}.sqlite`, b, 'application/x-sqlite3'); } }, 'Exporter .sqlite'),
        h('button', { class: 'ghost', onclick: () => fileInput.click() }, 'Importer (.json / .sqlite)'), fileInput)),
    h('div', { class: 'card' },
      h('h3', {}, 'Démonstration de migration v1 → v2'),
      h('p', { class: 'muted' }, 'Crée une base v1 temporaire avec une réservation, applique la migration et montre que les données sont conservées. N’affecte pas vos données.'),
      h('button', { onclick: () => { try { say(demoMigration(S.SQL)); } catch (e) { say(friendly(e)); } } }, 'Lancer la démonstration')),
    h('div', { class: 'card' },
      h('h3', {}, 'Requête de détection des conflits'), h('pre', { class: 'log' }, CONFLICT_SQL)),
    h('div', { class: 'card' },
      h('h3', {}, 'Réinitialiser'),
      h('button', { class: 'danger', onclick: async () => {
        if (!confirm('Effacer toutes les données et recharger les données d’exemple ?')) return;
        chargerExemple(S.repo, await (await fetch('donnees.json')).json()); S.selected = null; S.form = null;
        flash('ok', 'Données d’exemple rechargées'); render(); } }, 'Recharger les données d’exemple')),
    log);
}

// ---------- PWA : service worker, installation, réseau ----------
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; if (S.repo) render(); });
for (const ev of ['online', 'offline']) window.addEventListener(ev, () => {
  const n = document.getElementById('net'); if (n) { n.textContent = navigator.onLine ? 'en ligne' : 'hors ligne'; n.className = `net ${navigator.onLine ? 'on' : 'off'}`; }
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const watch = (sw) => sw.addEventListener('statechange', () => { if (sw.state === 'installed' && navigator.serviceWorker.controller) { S.update = sw; if (S.repo) render(); } });
    if (reg.waiting && navigator.serviceWorker.controller) { S.update = reg.waiting; }
    reg.addEventListener('updatefound', () => reg.installing && watch(reg.installing));
  }).catch((e) => console.warn('Service worker non enregistré', e));
  let reloaded = false; const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
}

boot().catch((e) => { $root.textContent = `Erreur de démarrage : ${e.message}`; console.error(e); });
