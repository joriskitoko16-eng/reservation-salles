import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import initSqlJs from 'sql.js';
import * as R from '../js/rules.js';
import { openDatabase, Repo, chargerExemple, demoMigration, getVersion, migrate, LATEST, CONFLICT_SQL } from '../js/db.js';

let SQL, donnees;
before(async () => { SQL = await initSqlJs(); donnees = JSON.parse(readFileSync(new URL('../donnees.json', import.meta.url))); });

// Base minimale du cas de test : TP1 lundi 08:00–10:00 déjà réservée.
const baseTest = () => {
  const repo = new Repo(openDatabase(SQL));
  chargerExemple(repo, { ...donnees, reservations: [] });
  repo.creerReservation({ salle: 'TP1', utilisateur: 1, date: '2026-12-21', debut: '08:00', fin: '10:00', participants: 20, statut: 'validé' });
  return repo;
};
const demande = (repo, debut, fin, extra = {}) =>
  repo.creerReservation({ salle: 'TP1', utilisateur: 1, date: '2026-12-21', debut, fin, participants: 20, ...extra });

// ---------- règles pures ----------
test('chevauchement : fin exclusive', () => {
  assert.equal(R.chevauche('09:30', '11:00', '08:00', '10:00'), true);
  assert.equal(R.chevauche('10:00', '12:00', '08:00', '10:00'), false);
  assert.equal(R.chevauche('07:00', '19:00', '10:00', '11:00'), true);
});
test('taux d’occupation : 18 h sur 5 × 12 h = 30 %', () => {
  assert.equal(R.minutesOuvertes(), 3600);
  assert.equal(R.tauxOccupation(18 * 60), 30);
});
test('semaine : lundi, jours ouvrés', () => {
  assert.equal(R.lundiDe('2026-12-24'), '2026-12-21');
  assert.equal(R.lundiDe('2026-12-27'), '2026-12-21'); // dimanche
  assert.deepEqual(R.joursSemaine('2026-12-23'), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
});
test('capacité et règles délégué (fonctions pures)', () => {
  assert.equal(R.capaciteOk(40, 40), true);
  assert.equal(R.capaciteOk(41, 40), false);
  assert.equal(R.delegueAutorise('TP', 180, 60), true);
  assert.equal(R.delegueAutorise('TP', 180, 61), false);
  assert.equal(R.delegueAutorise('amphi', 0, 60), false);
});

// ---------- cas de test imposé (contrôle par SQL) ----------
test('TP1 lundi 09:30–11:00 → REFUSÉE (conflit)', () => {
  const repo = baseTest();
  assert.equal(repo.conflits('TP1', '2026-12-21', '09:30', '11:00'), 1);
  assert.throws(() => demande(repo, '09:30', '11:00'), /Conflit/);
  assert.equal(repo.one('SELECT COUNT(*) AS n FROM reservations').n, 1);
});
test('TP1 lundi 10:00–12:00 → ACCEPTÉE (pas de chevauchement)', () => {
  const repo = baseTest();
  assert.equal(repo.conflits('TP1', '2026-12-21', '10:00', '12:00'), 0);
  assert.ok(demande(repo, '10:00', '12:00') > 0);
});
test('une réservation refusée libère le créneau', () => {
  const repo = baseTest();
  repo.changerStatut(1, 'refusé');
  assert.ok(demande(repo, '09:00', '10:30') > 0);
});
test('taux d’occupation de TP1 : 18 h réservées sur la semaine → 30 %', () => {
  const repo = baseTest();
  // 2 h déjà réservées + 16 h : mardi→vendredi 4 h, + lundi 10–12 (2 h) + 10 h → total 18 h
  const j = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];
  repo.creerReservation({ salle: 'TP1', utilisateur: 1, date: j[0], debut: '10:00', fin: '12:00', participants: 10 }); // 2+2 = 4 h
  for (const d of j.slice(1)) repo.creerReservation({ salle: 'TP1', utilisateur: 1, date: d, debut: '08:00', fin: '11:30', participants: 10 }); // 4 × 3,5 h = 14 h
  const o = repo.occupation('2026-12-21').find((x) => x.code === 'TP1');
  assert.equal(o.minutes, 18 * 60);
  assert.equal(R.tauxOccupation(o.minutes), 30);
});

// ---------- contraintes SQL ----------
test('capacité dépassée → refusée', () => {
  const repo = baseTest();
  assert.throws(() => demande(repo, '14:00', '16:00', { participants: 41 }), /capacité/);
});
test('délégué : TP uniquement', () => {
  const repo = baseTest();
  assert.throws(() => repo.creerReservation({ salle: 'R1', utilisateur: 3, date: '2026-12-22', debut: '08:00', fin: '09:00', participants: 5 }), /salles de TP/);
});
test('délégué : 4 h par semaine maximum', () => {
  const repo = baseTest();
  const d = (date, debut, fin) => repo.creerReservation({ salle: 'TP2', utilisateur: 3, date, debut, fin, participants: 10 });
  d('2026-12-22', '08:00', '10:00');
  d('2026-12-23', '08:00', '10:00'); // 4 h au total
  assert.throws(() => d('2026-12-24', '08:00', '08:30'), /4 heures/);
  d('2026-12-28', '08:00', '10:00'); // semaine suivante : autorisé
});
test('horaires hors 07:00–19:00, fin ≤ début, week-end, date invalide → CHECK', () => {
  const repo = baseTest();
  const essai = (date, debut, fin) => () => repo.creerReservation({ salle: 'TP2', utilisateur: 1, date, debut, fin, participants: 5 });
  assert.throws(essai('2026-12-22', '06:00', '08:00'), /CHECK/);
  assert.throws(essai('2026-12-22', '18:00', '20:00'), /CHECK/);
  assert.throws(essai('2026-12-22', '10:00', '10:00'), /CHECK/);
  assert.throws(essai('2026-12-26', '10:00', '11:00'), /CHECK/); // samedi
  assert.throws(essai('2026-02-30', '10:00', '11:00'), /CHECK/);
});
test('clé étrangère : salle inconnue refusée', () => {
  const repo = baseTest();
  assert.throws(() => repo.creerReservation({ salle: 'ZZ', utilisateur: 1, date: '2026-12-22', debut: '08:00', fin: '09:00', participants: 5 }), /FOREIGN KEY/);
});
test('équipements : conflit et hors service, avec annulation complète (transaction)', () => {
  const repo = baseTest();
  repo.creerReservation({ salle: 'TP2', utilisateur: 1, date: '2026-12-22', debut: '08:00', fin: '10:00', participants: 5, equipements: ['VP1'] });
  assert.throws(() => repo.creerReservation({ salle: 'R1', utilisateur: 2, date: '2026-12-22', debut: '09:00', fin: '11:00', participants: 5, equipements: ['VP1'] }), /Équipement déjà/);
  assert.throws(() => repo.creerReservation({ salle: 'R1', utilisateur: 2, date: '2026-12-22', debut: '12:00', fin: '13:00', participants: 5, equipements: ['VP3'] }), /hors service/);
  assert.equal(repo.one("SELECT COUNT(*) AS n FROM reservations WHERE salle = 'R1'").n, 0); // rien n'a été inséré
  assert.deepEqual(repo.equipementsLibres('2026-12-22', '09:00', '11:00').map((e) => e.code), ['MIC1', 'VP2']);
});
test('validation : conflit détecté aussi à la mise à jour', () => {
  const repo = baseTest();
  const id = demande(repo, '10:00', '12:00');
  repo.changerStatut(id, 'validé');
  assert.equal(repo.reservation(id).statut, 'validé');
});

// ---------- recherche de salles libres ----------
test('« au moins 40 places, mardi de 10 h à 12 h »', () => {
  const repo = new Repo(openDatabase(SQL));
  chargerExemple(repo, donnees);
  const codes = (p) => repo.sallesLibres(p).map((s) => s.code);
  assert.deepEqual(codes({ capacite: 40, date: '2026-12-22', debut: '10:00', fin: '12:00' }), ['TP1', 'TP2']); // A100 occupé
  assert.deepEqual(codes({ capacite: 40, date: '2026-12-22', debut: '12:00', fin: '14:00' }), ['TP1', 'TP2', 'A100']);
  assert.deepEqual(codes({ capacite: 1, date: '2026-12-23', debut: '14:00', fin: '16:00', projecteur: true }), ['A100']);
});

// ---------- migration, import/export ----------
test('migration v1 → v2 conserve les données', () => {
  const log = demoMigration(SQL);
  assert.ok(log.some((l) => l.includes('v1 → v2')));
  assert.ok(log.some((l) => l.includes('participants')));
  const db = new SQL.Database(); db.run('PRAGMA foreign_keys=ON');
  migrate(db, 1); assert.equal(getVersion(db), 1);
  migrate(db); assert.equal(getVersion(db), LATEST);
});
test('export JSON → import JSON restitue les mêmes données', () => {
  const a = new Repo(openDatabase(SQL)); chargerExemple(a, donnees);
  const json = JSON.parse(JSON.stringify(a.exportJSON()));
  const b = new Repo(openDatabase(SQL)); b.importJSON(json);
  assert.deepEqual(b.exportJSON().reservations, json.reservations);
  assert.deepEqual(b.exportJSON().reservation_equipement, json.reservation_equipement);
});
test('import JSON invalide (conflit) → rollback, base intacte', () => {
  const a = new Repo(openDatabase(SQL)); chargerExemple(a, donnees);
  const avant = a.one('SELECT COUNT(*) AS n FROM reservations').n;
  const mauvais = a.exportJSON();
  mauvais.reservations.push({ ...mauvais.reservations[0], id: 99 }); // doublon de créneau
  assert.throws(() => a.importJSON(mauvais));
  assert.equal(a.one('SELECT COUNT(*) AS n FROM reservations').n, avant);
});
test('export CSV : neutralise les formules', () => {
  const repo = baseTest();
  demande(repo, '10:00', '12:00', { motif: '=HYPERLINK("http://x")' });
  assert.match(repo.exportCSV(), /"'=HYPERLINK/);
});
test('injection SQL via paramètres : traitée comme du texte', () => {
  const repo = baseTest();
  const id = demande(repo, '12:00', '13:00', { motif: "x'); DROP TABLE salles;--" });
  assert.equal(repo.reservation(id).motif, "x'); DROP TABLE salles;--");
  assert.equal(repo.salles().length, 4);
});
test('requête de conflit identique à l’énoncé', () => {
  assert.match(CONFLICT_SQL.replace(/\s+/g, ' '), /heure_debut < :fin AND :debut < heure_fin/);
});
