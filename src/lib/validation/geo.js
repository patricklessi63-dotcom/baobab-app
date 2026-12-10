// Validation géographique de l'inscription et de l'édition de profil. Les listes viennent de la Base de données
// toponymiques du Canada et de la norme ISO 3166 (voir scripts/gen-signup-validation.mjs). La base applique les
// mêmes règles (supabase-signup-validation-2-rules.sql) : ici on guide la saisie, là-bas on refuse.
//
// Chaque contrôle renvoie { status: "idle" | "checking" | "valid" | "invalid", message }.
import provinces from "../../data/geo/provinces.json";
import countries from "../../data/geo/countries.json";
import { geoKey } from "./geoKey";

export const PROVINCES = provinces;
export const COUNTRIES = countries;

export const IDLE = { status: "idle", message: "" };
export const CHECKING = { status: "checking", message: "" };
export const VALID = { status: "valid", message: "" };
export const invalid = (message) => ({ status: "invalid", message });

const provinceByKey = new Map(provinces.flatMap((p) => [[geoKey(p.name), p], [p.code.toLowerCase(), p]]));
const countryByKey = new Map(countries.map((c) => [geoKey(c.name), c]));

export const findProvince = (value) => provinceByKey.get(geoKey(value)) || null;
export const findCountry = (value) => countryByKey.get(geoKey(value)) || null;

// Une liste par province, chargée seulement quand la province est choisie (le Québec pèse 120 Ko).
const loaders = import.meta.glob("../../data/geo/places/*.json");
const cache = new Map(); // code -> { names, byKey }
const pending = new Map(); // code -> Promise

export const getLoadedPlaces = (code) => cache.get(code) || null;

export function loadPlaces(code) {
  if (cache.has(code)) return Promise.resolve(cache.get(code));
  if (!pending.has(code)) {
    const load = loaders[`../../data/geo/places/${code}.json`];
    if (!load) return Promise.reject(new Error(`Province inconnue : ${code}`));
    pending.set(code, load().then((mod) => {
      const names = mod.default;
      const index = { names, byKey: new Map(names.map((n) => [geoKey(n), n])) };
      cache.set(code, index);
      pending.delete(code);
      return index;
    }, (e) => {
      pending.delete(code); // coupure réseau : un nouvel essai reste possible
      throw e;
    }));
  }
  return pending.get(code);
}

export const loadAllPlaces = () => Promise.all(provinces.map((p) => loadPlaces(p.code)));

export const matchPlace = (index, value) => index?.byKey.get(geoKey(value)) || null;

// Une seule liste pour tout le Canada (suggestions de la ville d'arrivée), construite une fois.
let everywhere = null;
export function mergePlaces(indexes) {
  if (!indexes) return null;
  if (!everywhere) everywhere = { byKey: new Map(indexes.flatMap((i) => [...i.byKey])) };
  return everywhere;
}

export function suggestPlaces(index, query, limit = 6) {
  const q = geoKey(query);
  if (!index || !q) return [];
  const starts = [];
  const words = [];
  for (const [key, name] of index.byKey) {
    if (key.startsWith(q)) starts.push(name);
    else if (words.length < limit && key.includes(` ${q}`)) words.push(name);
  }
  // Le nom le plus court d'abord : « Ottawa » avant « Ottawa South ».
  starts.sort((a, b) => a.length - b.length || a.localeCompare(b, "fr"));
  return [...starts, ...words].slice(0, limit);
}

export function validateProvince(value) {
  const text = String(value ?? "").trim();
  if (!text) return IDLE;
  return findProvince(text) ? VALID : invalid(`« ${text} » n'est pas une province. Sélectionne une province valide.`);
}

export function validateCountry(value) {
  const text = String(value ?? "").trim();
  if (!text) return IDLE;
  return findCountry(text) ? VALID : invalid("Choisis ton pays d'origine dans la liste.");
}

export const CITY_MISMATCH = "Cette ville ne correspond pas à la province sélectionnée.";

// `index` : liste de la province (getLoadedPlaces), ou null tant qu'elle n'est pas chargée.
export function validateCity(value, province, index) {
  if (!String(value ?? "").trim() || !findProvince(province)) return IDLE;
  if (!index) return CHECKING;
  return matchPlace(index, value) ? VALID : invalid(CITY_MISMATCH);
}

// Ville d'arrivée (facultative) : n'importe quelle province. `indexes` : résultat de loadAllPlaces().
export function validateArrivalCity(value, indexes) {
  if (!String(value ?? "").trim()) return IDLE;
  if (!indexes) return CHECKING;
  return indexes.some((i) => matchPlace(i, value)) ? VALID : invalid("Cette ville est introuvable au Canada. Vérifie l'orthographe.");
}
