// Vérifie database.rules.json sur l'émulateur Firebase (Java requis) :
//   npm i --no-save firebase @firebase/rules-unit-testing firebase-tools
//   npx firebase-tools emulators:exec --only database --project d-ici-app "node tests/rules.test.mjs"
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";

const env = await initializeTestEnvironment({
  projectId: "d-ici-app",
  database: { host: "127.0.0.1", port: 9000, rules: readFileSync(new URL("../database.rules.json", import.meta.url), "utf8") },
});
const C = "stores/dici-champion", N = "stores/dici-naninne";
await env.clearDatabase();
await env.withSecurityRulesDisabled((c) =>
  c.database().ref().set({
    users: {
      admin: { role: "admin", store: "dici-champion" },
      staff: { role: "staff", store: "dici-champion", email: "staff@x.be" },
      nani: { role: "staff", store: "dici-naninne" },
      student: { role: "student", store: "dici-champion" },
      pending: { role: "pending", store: "dici-champion", email: "pending@x.be" },
      old: { username: "sans rôle" },
    },
    products: { p: { name: "Bière" } },
    stores: { "dici-champion": { reserve: { r: { name: "x" } }, teamTodos: { t: { text: "x" } } }, "dici-naninne": { reserve: { r: { name: "y" } } } },
  })
);
const as = (uid, token = { email: uid + "@x.be", email_verified: true }) => {
  const db = env.authenticatedContext(uid, token).database();
  return { get: (p) => db.ref(p).get(), set: (p, v) => db.ref(p).set(v), update: (p, v) => db.ref(p).update(v) };
};
const anon = env.unauthenticatedContext().database();
const [admin, staff, nani, student, pending, old, stranger] = ["admin", "staff", "nani", "student", "pending", "old", "stranger"].map((u) => as(u));
const owner = as("owner", { email: "oikedo@gmail.com", email_verified: true });
const fakeOwner = as("fake", { email: "oikedo@gmail.com", email_verified: false });

const refused = {
  "anonyme lit": () => anon.ref("products").get(),
  "inconnu lit le catalogue": () => stranger.get("products"),
  "inconnu lit les profils": () => stranger.get("users"),
  "inconnu écrit un produit": () => stranger.set("products/z", { name: "z" }),
  "inconnu se crée admin": () => stranger.set("users/stranger", { role: "admin" }),
  "inconnu se crée staff": () => stranger.set("users/stranger/role", "staff"),
  "inconnu usurpe un e-mail": () => stranger.set("users/stranger", { role: "pending", email: "staff@x.be" }),
  "e-mail admin non vérifié": () => fakeOwner.get("users"),
  "en attente lit": () => pending.get("products"),
  "en attente lit le magasin": () => pending.get(C),
  "en attente écrit": () => pending.set(C + "/scores/x", 1),
  "en attente se valide": () => pending.set("users/pending/role", "staff"),
  "profil sans rôle se promeut": () => old.set("users/old/role", "staff"),
  "staff se promeut admin": () => staff.update("users/staff", { role: "admin" }),
  "staff change de magasin": () => staff.set("users/staff/store", "dici-naninne"),
  "staff modifie un autre profil": () => staff.set("users/student/role", "staff"),
  "staff lit tous les profils": () => staff.get("users"),
  "staff vide le catalogue": () => staff.set("products", null),
  "staff lit un autre magasin": () => staff.get(N),
  "autre magasin modifie un produit": () => nani.update("products/p", { name: "z" }),
  "étudiant modifie un produit": () => student.update("products/p", { name: "z" }),
  "étudiant modifie la réserve": () => student.set(C + "/reserve/r", null),
  "étudiant crée une mission d'équipe": () => student.set(C + "/teamTodos/n", { text: "n" }),
};
const allowed = {
  "inconnu demande l'accès": () => stranger.set("users/stranger", { role: "pending", email: "stranger@x.be", username: "S", createdAt: 1 }),
  "profil sans rôle demande l'accès": () => old.update("users/old", { role: "pending", email: "old@x.be" }),
  "en attente lit son profil": () => pending.get("users/pending"),
  "staff lit catalogue + magasin": async () => { await staff.get("products"); await staff.get(C + "/reserve"); },
  "staff modifie un produit": () => staff.update("products/p", { emplacementStock: "A1" }),
  "staff enregistre ses données": () => staff.set("users/staff/local", { rpg: { xp: 1 } }),
  "staff choisit Champion": () => staff.set("users/staff/store", "dici-champion"),
  "staff clôture l'inventaire": () => staff.update(C, { "invArchive/1": { closedAt: 1 }, invCounts: null, invZones: null, invMeta: null }),
  "staff : réassort, roulement, rayons": () => staff.update(C, { "reassort/a": { name: "a" }, "rayonChecks/a": { rayonId: "a" }, "roulementMeta/startDate": "2026-01-01", "rayons/a": { name: "a" } }),
  "étudiant valide une mission": () => student.update(C + "/teamTodos/t", { status: "done" }),
  "étudiant publie son score": () => student.set(C + "/scores/x", { xp: 1 }),
  "admin accepte une demande": () => admin.set("users/pending/role", "staff"),
  "admin lit les profils": () => admin.get("users"),
  "admin vide le catalogue": () => admin.set("products", null),
  "propriétaire : accès total": async () => { await owner.get("users"); await owner.set("users/student/store", "dici-naninne"); },
};
let failed = 0;
for (const [group, check] of [[refused, assertFails], [allowed, assertSucceeds]])
  for (const [label, run] of Object.entries(group))
    try { await check(run()); } catch (e) { failed++; console.error("✗", check === assertFails ? "aurait dû être refusé :" : "aurait dû passer :", label); }
console.log(failed ? `${failed} échec(s)` : `OK — ${Object.keys(refused).length} accès refusés, ${Object.keys(allowed).length} autorisés`);
await env.cleanup();
process.exit(failed ? 1 : 0);
