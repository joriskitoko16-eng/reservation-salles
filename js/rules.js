// Règles de gestion pures (sans accès base) : testables avec node:test.
export const OUVERTURE = '07:00';
export const FERMETURE = '19:00';
export const JOURS_OUVRES = 5; // lundi → vendredi
export const QUOTA_DELEGUE_MIN = 4 * 60;

export const toMinutes = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const toTime = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const duree = (debut, fin) => toMinutes(fin) - toMinutes(debut);

// Conflit : debut1 < fin2 ET debut2 < fin1 (fin exclusive)
export const chevauche = (d1, f1, d2, f2) => toMinutes(d1) < toMinutes(f2) && toMinutes(d2) < toMinutes(f1);

const parse = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fmt = (dt) => dt.toISOString().slice(0, 10);
export const addDays = (iso, n) => { const dt = parse(iso); dt.setUTCDate(dt.getUTCDate() + n); return fmt(dt); };
export const jourSemaine = (iso) => parse(iso).getUTCDay(); // 0 = dimanche
export const lundiDe = (iso) => addDays(iso, -((jourSemaine(iso) + 6) % 7));
export const joursSemaine = (iso) => Array.from({ length: JOURS_OUVRES }, (_, i) => addDays(lundiDe(iso), i));
export const aujourdhui = () => { const n = new Date(); return fmt(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); };
export const prochainJour = (iso, wd) => addDays(iso, (wd - jourSemaine(iso) + 7) % 7);
export const libelleJour = (iso, opts = { weekday: 'short', day: '2-digit', month: '2-digit' }) =>
  parse(iso).toLocaleDateString('fr-FR', { ...opts, timeZone: 'UTC' });

// Taux d'occupation = minutes réservées / minutes ouvertes de la semaine (5 × 12 h = 60 h)
export const minutesOuvertes = (jours = JOURS_OUVRES) => jours * duree(OUVERTURE, FERMETURE);
export const tauxOccupation = (minutesReservees, jours = JOURS_OUVRES) =>
  Math.round((minutesReservees / minutesOuvertes(jours)) * 100);

export const capaciteOk = (participants, capacite) => participants >= 1 && participants <= capacite;
export const delegueAutorise = (typeSalle, minutesDejaReservees, minutesDemandees) =>
  typeSalle === 'TP' && minutesDejaReservees + minutesDemandees <= QUOTA_DELEGUE_MIN;
