// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { geoKey } from "../lib/validation/geoKey";
import { ALLOWED_VALUES } from "../../scripts/signup-allowed-values.mjs";

// Validation des deux fichiers SQL de l'inscription sur un SCHÉMA FACTICE (PGlite : PostgreSQL en WebAssembly).
// Honnêteté : ce n'est pas la base Supabase ; auth.role() et la table profiles sont reproduits au plus simple.

const read = (f) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const REFERENCE = read("supabase-signup-validation-1-reference.sql");
const RULES = read("supabase-signup-validation-2-rules.sql");
const ROLLBACK = read("supabase-signup-validation-rollback.sql");

const year = new Date().getFullYear();
let db;
let nextId = 100;

const asRole = (role) => db.query("select set_config('test.role', $1, false)", [role]);

async function insert(values) {
  const id = ++nextId;
  const row = { id, ...values };
  const cols = Object.keys(row);
  await db.query(
    `insert into public.profiles (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((c) => row[c]),
  );
  return id;
}
async function update(id, values) {
  const cols = Object.keys(values);
  await db.query(
    `update public.profiles set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`,
    [id, ...cols.map((c) => values[c])],
  );
}
const get = async (id) => (await db.query("select * from public.profiles where id = $1", [id])).rows[0];

const complete = {
  name: "Awa", last_name: "Diallo", birth_date: `${year - 30}-03-15`, country: "Sénégal",
  province: "Ontario", city: "Ottawa",
};
const done = () => ({ onboarding_completed_at: new Date().toISOString() });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create function auth.role() returns text language sql as $$ select nullif(current_setting('test.role', true), '') $$;
    create table public.profiles (
      id int primary key, name text, last_name text, birth_date date, age int, country text, province text, city text,
      arrival_city text, arrived_since text, occupation text, bio text, last_seen text,
      usage_goals text, looking_for text, relationship_values text, relationship_needs text, interests text,
      immigration_status text, education_level text, has_children text, wants_children text, family_importance text,
      career_goal text, geographic_openness text, personality_evening text, personality_travel text,
      languages_detail jsonb not null default '[]'::jsonb, onboarding_completed_at timestamptz
    );
    -- compte existant, créé avant les règles, avec des valeurs libres
    insert into public.profiles (id, name, province, city, country, interests, arrived_since, onboarding_completed_at)
    values (1, 'Zed99', 'Ottawa', 'Quelque part', 'Wakanda', 'Ancien intérêt', 'longtemps', now());
  `);
  await db.exec(REFERENCE);
  await db.exec(RULES);
  await asRole("authenticated");
}, 120000);
afterAll(async () => { await db.close(); });

describe("scénarios demandés (appel direct à la base)", () => {
  it.each([["Ontario", "Ottawa"], ["Ontario", "Toronto"], ["Québec", "Montréal"]])(
    "%s + %s : accepté, inscription terminée", async (province, city) => {
      const id = await insert({ ...complete, province, city, ...done() });
      expect(await get(id)).toMatchObject({ province, city });
    });

  it.each([["Ontario", "Québec"], ["Québec", "Toronto"]])("%s + %s : refusé", async (province, city) => {
    await expect(insert({ ...complete, province, city })).rejects.toThrow(/VALIDATION_CITY: Cette ville ne correspond pas/);
  });

  it.each(["Ottawa", "Californie"])("province « %s » : refusée", async (province) => {
    await expect(insert({ ...complete, province, city: "Toronto" })).rejects.toThrow(/VALIDATION_PROVINCE: .*n'est pas une province/);
  });

  it("pays d'origine inconnu : refusé", async () => {
    await expect(insert({ ...complete, country: "Ottawa" })).rejects.toThrow(/VALIDATION_COUNTRY/);
  });

  it("date de naissance impossible, trop récente ou trop ancienne : refusée", async () => {
    await expect(insert({ ...complete, birth_date: "2001-02-30" })).rejects.toThrow();
    await expect(insert({ ...complete, birth_date: `${year - 10}-01-01` })).rejects.toThrow(/VALIDATION_BIRTH_DATE: Tu dois avoir au moins 18 ans/);
    await expect(insert({ ...complete, birth_date: `${year - 130}-01-01` })).rejects.toThrow(/VALIDATION_BIRTH_DATE/);
    await expect(insert({ name: "Awa", age: 12 })).rejects.toThrow(/VALIDATION_BIRTH_DATE/);
  });

  it.each(["Awa2", "<script>", "Awa@", "😀", "-Awa"])("prénom « %s » : refusé", async (name) => {
    await expect(insert({ ...complete, name })).rejects.toThrow(/VALIDATION_NAME/);
  });

  it.each(["Marie-Ève", "N'Golo", "d’Almeida", "J. P.", "Nguyễn", "محمد", "प्रिया", "Łukasz"])("prénom « %s » : accepté", async (name) => {
    expect((await get(await insert({ name }))).name).toBe(name);
  });
});

describe("inscription incomplète", () => {
  it.each(["name", "birth_date", "country", "province", "city"])("sans %s : impossible de terminer", async (field) => {
    const values = { ...complete, ...done() };
    delete values[field];
    await expect(insert(values)).rejects.toThrow(/VALIDATION_/);
  });

  it("une inscription en cours (champs vides) reste permise, mais ne peut pas se terminer", async () => {
    const id = await insert({ usage_goals: ALLOWED_VALUES.usage_goals[0] });
    await expect(update(id, done())).rejects.toThrow(/VALIDATION_/);
    await update(id, { ...complete });
    await update(id, done());
    expect((await get(id)).onboarding_completed_at).toBeTruthy();
  });
});

describe("normalisation et cohérence", () => {
  it("enregistre la graphie officielle et recalcule l'âge", async () => {
    const id = await insert({ ...complete, province: "qc", city: "montreal", country: "haiti", name: "  Awa   Binta ", age: 99 });
    expect(await get(id)).toMatchObject({ province: "Québec", city: "Montréal", country: "Haïti", name: "Awa Binta", age: expect.any(Number) });
    expect((await get(id)).age).toBeLessThan(31);
  });

  it("changer seulement la province revérifie la ville", async () => {
    const id = await insert({ ...complete });
    await expect(update(id, { province: "Québec" })).rejects.toThrow(/VALIDATION_CITY/);
  });

  it("ville d'arrivée et durée au Canada contrôlées", async () => {
    const id = await insert({ ...complete });
    await expect(update(id, { arrival_city: "Xyzville" })).rejects.toThrow(/VALIDATION_ARRIVAL_CITY/);
    await expect(update(id, { arrived_since: "bientôt" })).rejects.toThrow(/VALIDATION_ARRIVED_SINCE/);
    await update(id, { arrival_city: "toronto", arrived_since: "2024-03" });
    expect(await get(id)).toMatchObject({ arrival_city: "Toronto", arrived_since: "2024-03" });
    await update(id, { arrived_since: "6 mois" });
  });

  it("accepte TOUS les choix proposés par l'application et refuse les autres", async () => {
    const id = await insert({ ...complete });
    for (const field of ["usage_goals", "looking_for", "relationship_values", "relationship_needs", "interests"]) {
      await update(id, { [field]: ALLOWED_VALUES[field].join(", ") });
      await expect(update(id, { [field]: "Inventé" })).rejects.toThrow(/VALIDATION_CHOICE/);
    }
    for (const field of ["immigration_status", "education_level", "has_children", "wants_children", "family_importance",
      "career_goal", "geographic_openness", "personality_evening", "personality_travel"]) {
      for (const value of ALLOWED_VALUES[field]) await update(id, { [field]: value });
      await expect(update(id, { [field]: "Inventé" })).rejects.toThrow(/VALIDATION_CHOICE/);
    }
    const all = ALLOWED_VALUES.language.map((language, i) => ({ language, level: ALLOWED_VALUES.language_level[i % 4] }));
    await update(id, { languages_detail: JSON.stringify(all) });
    await expect(update(id, { languages_detail: JSON.stringify([...all, { language: "Klingon", level: "Courant" }]) }))
      .rejects.toThrow(/VALIDATION_LANGUAGE/);
    await expect(update(id, { languages_detail: JSON.stringify({ a: 1 }) })).rejects.toThrow(/VALIDATION_LANGUAGE/);
  });
});

describe("comptes existants et rôles", () => {
  it("les anciennes valeurs non modifiées ne bloquent rien", async () => {
    await update(1, { last_seen: "maintenant" });
    await update(1, { name: "Zed99", province: "Ottawa", city: "Quelque part", country: "Wakanda", interests: "Ancien intérêt", arrived_since: "longtemps" });
    await update(1, { interests: `Ancien intérêt, ${ALLOWED_VALUES.interests[0]}` });
    await update(1, { bio: "Bonjour", onboarding_completed_at: new Date().toISOString() });
  });

  it("mais une valeur modifiée doit être valide", async () => {
    await expect(update(1, { city: "Toronto" })).rejects.toThrow(/VALIDATION_PROVINCE/);
    await expect(update(1, { name: "Zed100" })).rejects.toThrow(/VALIDATION_NAME/);
  });

  it("un prénom ou une date de naissance ne peuvent pas être vidés", async () => {
    const id = await insert({ ...complete, ...done() });
    await expect(update(id, { name: "" })).rejects.toThrow(/VALIDATION_NAME/);
    await expect(update(id, { birth_date: null })).rejects.toThrow(/VALIDATION_BIRTH_DATE/);
  });

  it("l'administration (rôle service, éditeur SQL) n'est pas bridée", async () => {
    await asRole("service_role");
    const id = await insert({ name: "Test 1", province: "Ailleurs" });
    expect((await get(id)).province).toBe("Ailleurs");
    await asRole("authenticated");
  });
});

describe("parité entre l'application et la base", () => {
  it("geo_key donne la même clé que geoKey() sur tous les lieux et pays", async () => {
    const { rows } = await db.query(
      "select name, name_key from public.geo_places union all select name, name_key from public.geo_countries");
    const different = rows.filter((r) => geoKey(r.name) !== r.name_key);
    expect(different.slice(0, 5)).toEqual([]);
    expect(rows.length).toBeGreaterThan(30000);
  });

  it("autant de lieux en base que dans les listes de l'application", async () => {
    const dir = path.join(process.cwd(), "src", "data", "geo", "places");
    const total = fs.readdirSync(dir).reduce((n, f) => n + JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).length, 0);
    const { rows } = await db.query("select count(*)::int as n from public.geo_places");
    expect(rows[0].n).toBe(total);
  });
});

describe("fichiers SQL", () => {
  it("rejouables, puis entièrement annulables", async () => {
    await db.exec(REFERENCE);
    await db.exec(RULES);
    await db.exec(ROLLBACK);
    await update(1, { name: "Zed100" });
    const { rows } = await db.query("select to_regclass('public.geo_places') as t");
    expect(rows[0].t).toBeNull();
  }, 120000);
});
