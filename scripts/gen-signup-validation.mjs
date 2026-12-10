// Génère les données de référence de l'inscription, côté application ET côté base, à partir de sources officielles.
//
//   node scripts/gen-signup-validation.mjs <tc_canada_csv_fra.csv> <iso3166.tab>
//
// Sources :
//  - Lieux : Base de données toponymiques du Canada (Ressources naturelles Canada), « tc_canada_csv_fra.zip » sur
//    https://ftp.cartes.canada.ca/pub/nrcan_rncan/vector/geobase_cgn_toponyme/prov_csv_fra/
//    Licence du gouvernement ouvert – Canada.
//  - Pays : table iso3166.tab de la base de fuseaux horaires IANA (domaine public) ; noms français d'ICU.
//  - Choix à options (statut, études, intérêts…) : src/constants.js.
//
// Sans arguments de données (`--options-only`), seule la section des choix à options du SQL est impossible à
// refaire : relancer avec les deux fichiers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { geoKey } from "../src/lib/validation/geoKey.js";
import { ALLOWED_VALUES } from "./signup-allowed-values.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [csvPath, isoPath] = process.argv.slice(2);
if (!csvPath || !isoPath) {
  console.error("Usage : node scripts/gen-signup-validation.mjs <tc_canada_csv_fra.csv> <iso3166.tab>");
  process.exit(1);
}

// Codes postaux usuels des provinces ; les noms sont ceux de la colonne « Province - Territoire » de la base.
const PROVINCES = [
  ["AB", "Alberta", "province"],
  ["BC", "Colombie-Britannique", "province"],
  ["PE", "Île-du-Prince-Édouard", "province"],
  ["MB", "Manitoba", "province"],
  ["NB", "Nouveau-Brunswick", "province"],
  ["NS", "Nouvelle-Écosse", "province"],
  ["ON", "Ontario", "province"],
  ["QC", "Québec", "province"],
  ["SK", "Saskatchewan", "province"],
  ["NL", "Terre-Neuve-et-Labrador", "province"],
  ["NU", "Nunavut", "territoire"],
  ["NT", "Territoires du Nord-Ouest", "territoire"],
  ["YT", "Yukon", "territoire"],
];

// Lieux retenus : tous les lieux habités, et les municipalités / réserves rangées en « Région administrative ».
// Les cantons géographiques (GEOG) et les parcs sont exclus : on n'y « habite » pas au sens d'une ville.
const ADMIN_CODES = new Set(["MUN1", "MUN2", "CITY", "TOWN", "VILG", "UNP", "IR"]);
const CODE_PRIORITY = ["CITY", "TOWN", "VILG", "MUN1", "MUN2", "HAM", "UNP", "IR"];

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const rows = parseCsv(fs.readFileSync(csvPath, "utf8").replace(/^\uFEFF/, ""));
const head = rows.shift();
const col = (name) => {
  const i = head.indexOf(name);
  if (i === -1) throw new Error(`Colonne absente : ${name}`);
  return i;
};
const NAME = col("Toponyme");
const CATEGORY = col("Catégorie du terme générique");
const CODE = col("Code concis");
const PROVINCE = col("Province - Territoire");

const byProvince = new Map(PROVINCES.map(([code, name]) => [name, { code, places: new Map() }]));
for (const r of rows) {
  const target = byProvince.get(r[PROVINCE]);
  if (!target) continue;
  const inhabited = r[CATEGORY] === "Lieu habité" || (r[CATEGORY] === "Région administrative" && ADMIN_CODES.has(r[CODE]));
  if (!inhabited) continue;
  const name = r[NAME].trim();
  const key = geoKey(name);
  if (!key || name.length > 80 || name.includes("|")) continue;
  const rank = CODE_PRIORITY.indexOf(r[CODE]);
  const previous = target.places.get(key);
  if (!previous || (rank !== -1 && rank < previous.rank)) target.places.set(key, { name, rank: rank === -1 ? 99 : rank });
}

const collator = new Intl.Collator("fr");
const dataDir = path.join(ROOT, "src", "data", "geo");
fs.mkdirSync(path.join(dataDir, "places"), { recursive: true });

const places = PROVINCES.map(([code, name]) => {
  const list = [...byProvince.get(name).places.values()].map((p) => p.name).sort(collator.compare);
  if (list.length === 0) throw new Error(`Aucun lieu pour ${name}`);
  fs.writeFileSync(path.join(dataDir, "places", `${code}.json`), JSON.stringify(list) + "\n");
  return { code, list };
});

fs.writeFileSync(
  path.join(dataDir, "provinces.json"),
  JSON.stringify(PROVINCES.map(([code, name, type]) => ({ code, name, type })), null, 1) + "\n",
);

const display = new Intl.DisplayNames(["fr"], { type: "region" });
const isoCodes = fs.readFileSync(isoPath, "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t")[0]);
// XK (Kosovo) : code d'usage courant (Union européenne, Unicode) absent de la norme ISO, ajouté pour ne bloquer personne.
const countries = [...isoCodes, "XK"]
  .map((code) => ({ code, name: display.of(code) }))
  .sort((a, b) => collator.compare(a.name, b.name));
if (countries.length < 245) throw new Error(`Liste de pays incomplète : ${countries.length}`);
fs.writeFileSync(path.join(dataDir, "countries.json"), JSON.stringify(countries) + "\n");

// ---------- SQL de référence ----------
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const values = (list) => list.map((cells) => `  (${cells.join(", ")})`).join(",\n");

let sql = `-- ============================================================================
-- Validation de l'inscription — 1/2 : tables de référence (provinces, lieux, pays, choix à options).
-- FICHIER GÉNÉRÉ par scripts/gen-signup-validation.mjs : ne pas modifier à la main.
--
-- Sources : Base de données toponymiques du Canada (Ressources naturelles Canada, licence du gouvernement
-- ouvert – Canada) ; codes de pays IANA/ISO 3166-1 ; src/constants.js.
-- Additif : crée uniquement de nouveaux objets. Rejouable (le contenu des 4 tables est remplacé).
-- À exécuter AVANT supabase-signup-validation-2-rules.sql.
-- Retour arrière : supabase-signup-validation-rollback.sql.
-- ============================================================================
begin;

-- Même règle que src/lib/validation/geoKey.js.
create or replace function public.geo_key(value text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(
           regexp_replace(
             btrim(regexp_replace(
               lower(regexp_replace(normalize(coalesce(value, ''), NFD), '[\\u0300-\\u036f]', '', 'g')),
               '[\\s''\\u2019\\u2018\\u02bc\\u2032\\u00b4\`.\\-\\u2010\\u2011\\u2012\\u2013\\u2014_/]+', ' ', 'g')),
             '(^| )st( |$)', '\\1saint\\2', 'g'),
           '(^| )ste( |$)', '\\1sainte\\2', 'g')
$$;

create table if not exists public.geo_provinces (
  code text primary key,
  name text not null unique,
  name_key text not null unique
);
create table if not exists public.geo_places (
  province_code text not null references public.geo_provinces(code) on delete cascade,
  name_key text not null,
  name text not null,
  primary key (province_code, name_key)
);
create index if not exists geo_places_name_key_idx on public.geo_places (name_key);
create table if not exists public.geo_countries (
  code text primary key,
  name text not null,
  name_key text not null
);
create index if not exists geo_countries_name_key_idx on public.geo_countries (name_key);
create table if not exists public.profile_allowed_values (
  field text not null,
  value text not null,
  primary key (field, value)
);

-- Lues uniquement par le déclencheur (SECURITY DEFINER) : aucun accès direct depuis l'application.
alter table public.geo_provinces enable row level security;
alter table public.geo_places enable row level security;
alter table public.geo_countries enable row level security;
alter table public.profile_allowed_values enable row level security;
revoke all on public.geo_provinces, public.geo_places, public.geo_countries, public.profile_allowed_values from anon, authenticated;
revoke execute on function public.geo_key(text) from public, anon, authenticated;

delete from public.geo_places;
delete from public.geo_provinces;
delete from public.geo_countries;
delete from public.profile_allowed_values;

insert into public.geo_provinces (code, name, name_key)
select code, name, public.geo_key(name) from (values
${values(PROVINCES.map(([code, name]) => [q(code), q(name)]))}
) as v(code, name);

insert into public.geo_countries (code, name, name_key)
select code, name, public.geo_key(name) from (values
${values(countries.map((c) => [q(c.code), q(c.name)]))}
) as v(code, name);

insert into public.profile_allowed_values (field, value) values
${values(Object.entries(ALLOWED_VALUES).flatMap(([field, list]) => list.map((v) => [q(field), q(v)])))};
`;

for (const { code, list } of places) {
  sql += `
insert into public.geo_places (province_code, name_key, name)
select ${q(code)}, public.geo_key(n), n from unnest(string_to_array(${q(list.join("|"))}, '|')) as n
on conflict do nothing;
`;
}
sql += "\ncommit;\n";
fs.writeFileSync(path.join(ROOT, "supabase-signup-validation-1-reference.sql"), sql);

console.log("Lieux par province :", places.map((p) => `${p.code}=${p.list.length}`).join(" "));
console.log("Total :", places.reduce((n, p) => n + p.list.length, 0), "| pays :", countries.length, "| SQL :", Math.round(sql.length / 1024), "Ko");
