// Couche SQLite (sql.js) : schéma, migrations, contraintes, requêtes paramétrées.
// Les règles de gestion sont imposées par SQL (CHECK, clés étrangères, UNIQUE, triggers).
import { lundiDe, addDays } from './rules.js';

export const LATEST = 2;

// Requête de détection des conflits (celle de l'énoncé). Fin exclusive.
export const CONFLICT_SQL = `SELECT COUNT(*) AS conflits FROM reservations
WHERE salle = :salle AND date = :date AND statut <> 'refusé'
AND heure_debut < :fin AND :debut < heure_fin`;

const MIN_SQL = (d, f) => `(strftime('%s','2000-01-01 '||${f}) - strftime('%s','2000-01-01 '||${d})) / 60`;

// ---- Version 1 : schéma initial -------------------------------------------------
const V1 = `
CREATE TABLE salles (
  code        TEXT PRIMARY KEY,
  nom         TEXT NOT NULL UNIQUE,
  capacite    INTEGER NOT NULL CHECK (capacite > 0),
  type        TEXT NOT NULL CHECK (type IN ('amphi','TP','réunion')),
  projecteur  INTEGER NOT NULL DEFAULT 0 CHECK (projecteur IN (0,1))
);
CREATE TABLE equipements (
  code        TEXT PRIMARY KEY,
  designation TEXT NOT NULL,
  etat        TEXT NOT NULL DEFAULT 'bon' CHECK (etat IN ('bon','usagé','hors service'))
);
CREATE TABLE utilisateurs (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  nom   TEXT NOT NULL UNIQUE,
  role  TEXT NOT NULL CHECK (role IN ('enseignant','délégué','responsable'))
);
CREATE TABLE reservations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  salle        TEXT NOT NULL REFERENCES salles(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  utilisateur  INTEGER NOT NULL REFERENCES utilisateurs(id) ON DELETE RESTRICT,
  date         TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                    AND date(date) = date
                                    AND strftime('%w', date) BETWEEN '1' AND '5'),
  heure_debut  TEXT NOT NULL CHECK (heure_debut GLOB '[0-2][0-9]:[0-5][0-9]' AND heure_debut >= '07:00'),
  heure_fin    TEXT NOT NULL CHECK (heure_fin   GLOB '[0-2][0-9]:[0-5][0-9]' AND heure_fin   <= '19:00'),
  motif        TEXT NOT NULL DEFAULT '',
  statut       TEXT NOT NULL DEFAULT 'demandé' CHECK (statut IN ('demandé','validé','refusé')),
  CHECK (heure_debut < heure_fin)
);
CREATE INDEX idx_res_salle_date ON reservations(salle, date);
CREATE INDEX idx_res_user_date  ON reservations(utilisateur, date);
CREATE TABLE reservation_equipement (
  reservation INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  equipement  TEXT    NOT NULL REFERENCES equipements(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  PRIMARY KEY (reservation, equipement)
) WITHOUT ROWID;
`;

// ---- Version 2 : nombre de participants + triggers de règles de gestion ----------
const V2 = `
ALTER TABLE reservations ADD COLUMN participants INTEGER NOT NULL DEFAULT 1 CHECK (participants > 0);

CREATE TRIGGER trg_salle_conflit BEFORE INSERT ON reservations
WHEN NEW.statut <> 'refusé' AND EXISTS (
  SELECT 1 FROM reservations r WHERE r.salle = NEW.salle AND r.date = NEW.date AND r.statut <> 'refusé'
  AND r.heure_debut < NEW.heure_fin AND NEW.heure_debut < r.heure_fin)
BEGIN SELECT RAISE(ABORT, 'Conflit : la salle est déjà réservée sur ce créneau'); END;

CREATE TRIGGER trg_salle_conflit_maj BEFORE UPDATE OF statut, salle, date, heure_debut, heure_fin ON reservations
WHEN NEW.statut <> 'refusé' AND EXISTS (
  SELECT 1 FROM reservations r WHERE r.id <> NEW.id AND r.salle = NEW.salle AND r.date = NEW.date AND r.statut <> 'refusé'
  AND r.heure_debut < NEW.heure_fin AND NEW.heure_debut < r.heure_fin)
BEGIN SELECT RAISE(ABORT, 'Conflit : la salle est déjà réservée sur ce créneau'); END;

CREATE TRIGGER trg_capacite BEFORE INSERT ON reservations
WHEN NEW.participants > (SELECT capacite FROM salles WHERE code = NEW.salle)
BEGIN SELECT RAISE(ABORT, 'Le nombre de participants dépasse la capacité de la salle'); END;

CREATE TRIGGER trg_delegue_tp BEFORE INSERT ON reservations
WHEN (SELECT role FROM utilisateurs WHERE id = NEW.utilisateur) = 'délégué'
 AND (SELECT type FROM salles WHERE code = NEW.salle) <> 'TP'
BEGIN SELECT RAISE(ABORT, 'Un délégué ne peut réserver que les salles de TP'); END;

CREATE TRIGGER trg_delegue_quota BEFORE INSERT ON reservations
WHEN NEW.statut <> 'refusé' AND (SELECT role FROM utilisateurs WHERE id = NEW.utilisateur) = 'délégué'
 AND (SELECT COALESCE(SUM(${MIN_SQL('heure_debut', 'heure_fin')}), 0) FROM reservations
      WHERE utilisateur = NEW.utilisateur AND statut <> 'refusé'
        AND date(date, '-6 days', 'weekday 1') = date(NEW.date, '-6 days', 'weekday 1'))
     + ${MIN_SQL('NEW.heure_debut', 'NEW.heure_fin')} > 240
BEGIN SELECT RAISE(ABORT, 'Un délégué ne peut pas réserver plus de 4 heures par semaine'); END;

CREATE TRIGGER trg_equip_hs BEFORE INSERT ON reservation_equipement
WHEN (SELECT etat FROM equipements WHERE code = NEW.equipement) = 'hors service'
BEGIN SELECT RAISE(ABORT, 'Équipement hors service'); END;

CREATE TRIGGER trg_equip_conflit BEFORE INSERT ON reservation_equipement
WHEN EXISTS (
  SELECT 1 FROM reservations n
  JOIN reservations r ON r.id <> n.id AND r.date = n.date AND r.statut <> 'refusé'
                     AND r.heure_debut < n.heure_fin AND n.heure_debut < r.heure_fin
  JOIN reservation_equipement re ON re.reservation = r.id
  WHERE n.id = NEW.reservation AND n.statut <> 'refusé' AND re.equipement = NEW.equipement)
BEGIN SELECT RAISE(ABORT, 'Équipement déjà réservé sur ce créneau'); END;
`;

const MIGRATIONS = { 1: V1, 2: V2 };

export const getVersion = (db) => db.exec('PRAGMA user_version')[0].values[0][0];

// Applique les migrations manquantes, chacune dans sa transaction. Renvoie le journal.
export function migrate(db, to = LATEST) {
  const log = [];
  let v = getVersion(db);
  while (v < to) {
    const next = v + 1;
    db.run('BEGIN');
    try {
      db.exec(MIGRATIONS[next]);
      db.run(`PRAGMA user_version = ${next}`);
      db.run('COMMIT');
    } catch (e) { db.run('ROLLBACK'); throw e; }
    log.push(`Migration v${v} → v${next} appliquée`);
    v = next;
  }
  if (!log.length) log.push(`Schéma déjà en version ${v}`);
  return log;
}

export function openDatabase(SQL, bytes) {
  const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

const TABLES = ['salles', 'equipements', 'utilisateurs', 'reservations', 'reservation_equipement'];
const named = (p = {}) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k.startsWith(':') ? k : ':' + k, v]));

export class Repo {
  constructor(db, onChange = () => {}) { this.db = db; this.onChange = onChange; this.db.run('PRAGMA foreign_keys = ON'); }

  all(sql, params = {}) {
    const st = this.db.prepare(sql);
    try { st.bind(named(params)); const rows = []; while (st.step()) rows.push(st.getAsObject()); return rows; }
    finally { st.free(); }
  }
  one(sql, params = {}) { return this.all(sql, params)[0]; }
  run(sql, params = {}) { this.db.run(sql, named(params)); }

  tx(fn) {
    this.db.run('BEGIN');
    try { const r = fn(); this.db.run('COMMIT'); this.onChange(); return r; }
    catch (e) { try { this.db.run('ROLLBACK'); } catch { /* déjà annulée */ } throw e; }
  }

  // ---- lectures ----
  salles() { return this.all('SELECT * FROM salles ORDER BY capacite DESC, code'); }
  equipements() { return this.all('SELECT * FROM equipements ORDER BY code'); }
  utilisateurs() { return this.all('SELECT * FROM utilisateurs ORDER BY id'); }

  reservation(id) {
    return this.one(`SELECT r.*, u.nom AS utilisateur_nom, u.role AS utilisateur_role, s.nom AS salle_nom,
      (SELECT group_concat(e.designation, ', ') FROM reservation_equipement re JOIN equipements e ON e.code = re.equipement
        WHERE re.reservation = r.id) AS equipements
      FROM reservations r JOIN utilisateurs u ON u.id = r.utilisateur JOIN salles s ON s.code = r.salle WHERE r.id = :id`, { id });
  }

  reservationsSemaine(salle, lundi) {
    return this.all(`SELECT r.*, u.nom AS utilisateur_nom FROM reservations r JOIN utilisateurs u ON u.id = r.utilisateur
      WHERE r.salle = :salle AND r.date BETWEEN :du AND :au AND r.statut <> 'refusé' ORDER BY r.date, r.heure_debut`,
      { salle, du: lundi, au: addDays(lundi, 4) });
  }

  enAttente() {
    return this.all(`SELECT r.*, u.nom AS utilisateur_nom, s.nom AS salle_nom FROM reservations r
      JOIN utilisateurs u ON u.id = r.utilisateur JOIN salles s ON s.code = r.salle
      WHERE r.statut = 'demandé' ORDER BY r.date, r.heure_debut`);
  }

  conflits(salle, date, debut, fin) { return this.one(CONFLICT_SQL, { salle, date, debut, fin }).conflits; }

  sallesLibres({ capacite = 1, date, debut, fin, type = '', projecteur = false }) {
    return this.all(`SELECT s.* FROM salles s
      WHERE s.capacite >= :capacite AND (:type = '' OR s.type = :type) AND (:proj = 0 OR s.projecteur = 1)
      AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.salle = s.code AND r.date = :date AND r.statut <> 'refusé'
                      AND r.heure_debut < :fin AND :debut < r.heure_fin)
      ORDER BY s.capacite, s.code`, { capacite, date, debut, fin, type, proj: projecteur ? 1 : 0 });
  }

  equipementsLibres(date, debut, fin) {
    return this.all(`SELECT e.* FROM equipements e WHERE e.etat <> 'hors service' AND NOT EXISTS (
      SELECT 1 FROM reservation_equipement re JOIN reservations r ON r.id = re.reservation
      WHERE re.equipement = e.code AND r.date = :date AND r.statut <> 'refusé'
      AND r.heure_debut < :fin AND :debut < r.heure_fin) ORDER BY e.code`, { date, debut, fin });
  }

  // Minutes réservées (hors refusées) par salle sur la semaine du lundi donné.
  occupation(lundi) {
    return this.all(`SELECT s.code, s.nom, s.capacite,
      COALESCE(SUM(${MIN_SQL('r.heure_debut', 'r.heure_fin')}), 0) AS minutes, COUNT(r.id) AS nb
      FROM salles s LEFT JOIN reservations r ON r.salle = s.code AND r.statut <> 'refusé' AND r.date BETWEEN :du AND :au
      GROUP BY s.code ORDER BY s.code`, { du: lundi, au: addDays(lundi, 4) });
  }

  premiereDate(aPartirDe) {
    return this.one(`SELECT MIN(date) AS d FROM reservations WHERE date >= :d AND statut <> 'refusé'`, { d: aPartirDe })?.d || null;
  }

  // ---- écritures (transactionnelles : réservation + équipements ensemble) ----
  creerReservation({ salle, utilisateur, date, debut, fin, motif = '', participants = 1, equipements = [], statut = 'demandé' }) {
    return this.tx(() => {
      this.run(`INSERT INTO reservations (salle, utilisateur, date, heure_debut, heure_fin, motif, participants, statut)
                VALUES (:salle, :utilisateur, :date, :debut, :fin, :motif, :participants, :statut)`,
        { salle, utilisateur, date, debut, fin, motif: motif.trim(), participants, statut });
      const id = this.one('SELECT last_insert_rowid() AS id').id;
      for (const e of equipements) this.run('INSERT INTO reservation_equipement (reservation, equipement) VALUES (:id, :e)', { id, e });
      return id;
    });
  }
  changerStatut(id, statut) { this.tx(() => this.run('UPDATE reservations SET statut = :statut WHERE id = :id', { id, statut })); }
  annuler(id) { this.tx(() => this.run('DELETE FROM reservations WHERE id = :id', { id })); }

  // ---- import / export ----
  exportJSON() {
    const out = { version: getVersion(this.db), exporte_le: new Date().toISOString() };
    for (const t of TABLES) out[t] = this.all(`SELECT * FROM ${t}`);
    return out;
  }

  // Remplace toutes les données ; les noms de colonnes sont filtrés sur le schéma réel.
  importJSON(data) {
    if (!data || typeof data !== 'object') throw new Error('Fichier JSON invalide');
    this.tx(() => {
      for (const t of [...TABLES].reverse()) this.run(`DELETE FROM ${t}`);
      for (const t of TABLES) {
        const cols = this.all(`PRAGMA table_info(${t})`).map((c) => c.name);
        for (const row of data[t] || []) {
          const keys = Object.keys(row).filter((k) => cols.includes(k));
          if (!keys.length) continue;
          this.run(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map((k) => ':' + k).join(',')})`,
            Object.fromEntries(keys.map((k) => [k, row[k]])));
        }
      }
    });
  }

  exportCSV() {
    const rows = this.all(`SELECT r.id, r.date, r.heure_debut, r.heure_fin, r.salle, u.nom AS utilisateur, r.participants, r.motif, r.statut,
      (SELECT group_concat(re.equipement, ' ') FROM reservation_equipement re WHERE re.reservation = r.id) AS equipements
      FROM reservations r JOIN utilisateurs u ON u.id = r.utilisateur ORDER BY r.date, r.heure_debut`);
    const cell = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise l'injection de formules (Excel)
      return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['id', 'date', 'debut', 'fin', 'salle', 'utilisateur', 'participants', 'motif', 'statut', 'equipements'];
    return [head.join(','), ...rows.map((r) => Object.values(r).map(cell).join(','))].join('\n');
  }
}

// Données d'exemple (donnees.json). Réservations insérées dans l'ordre du fichier.
export function chargerExemple(repo, d) {
  repo.tx(() => {
    for (const t of [...TABLES].reverse()) repo.run(`DELETE FROM ${t}`);
    repo.run("DELETE FROM sqlite_sequence WHERE name IN ('utilisateurs','reservations')");
    for (const s of d.salles) repo.run('INSERT INTO salles VALUES (:code,:nom,:capacite,:type,:projecteur)', s);
    for (const e of d.equipements) repo.run('INSERT INTO equipements VALUES (:code,:designation,:etat)', e);
    for (const u of d.utilisateurs) repo.run('INSERT INTO utilisateurs (id,nom,role) VALUES (:id,:nom,:role)', u);
  });
  for (const r of d.reservations) repo.creerReservation(r);
}

// Démonstration de migration : base v1 avec une réservation existante → v2.
export function demoMigration(SQL) {
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  const log = [];
  migrate(db, 1);
  db.run("INSERT INTO salles VALUES ('TP1','Salle de TP 1',40,'TP',0)");
  db.run("INSERT INTO utilisateurs (nom, role) VALUES ('Pr. Test','enseignant')");
  db.run("INSERT INTO reservations (salle, utilisateur, date, heure_debut, heure_fin, motif) VALUES ('TP1',1,'2026-12-21','08:00','10:00','Ancienne réservation')");
  log.push(`Base créée en v${getVersion(db)} avec 1 réservation (sans colonne « participants »)`);
  log.push(...migrate(db));
  const r = db.exec('SELECT id, salle, motif, participants FROM reservations')[0];
  log.push(`Colonnes après migration : ${r.columns.join(', ')}`);
  log.push(`Réservation conservée : ${JSON.stringify(r.values[0])} (participants = valeur par défaut 1)`);
  db.close();
  return log;
}

export { lundiDe };
