// Contrôles des champs d'identité (prénom, nom, date de naissance, courriel). Même format de réponse que geo.js.
import { computeAge } from "../computeAge";
import { IDLE, VALID, invalid } from "./geo";

export const NAME_MAX = 80;
// Lettres de toutes les écritures (avec leurs signes), séparées par une espace, une apostrophe, un trait d'union
// ou « . » (initiales). La base applique une règle plus large (liste de caractères interdits) : voir le SQL.
const WORD = "\\p{L}[\\p{L}\\p{M}\\u200c\\u200d]*";
const NAME_RE = new RegExp(`^${WORD}(?:(?:[ '’\\-]|\\. ?)${WORD})*\\.?$`, "u");

export function cleanName(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function validatePersonName(value, label = "Le prénom") {
  const text = cleanName(value);
  if (!text) return IDLE;
  if (text.length > NAME_MAX) return invalid(`${label} est trop long (${NAME_MAX} caractères maximum).`);
  if (/\p{N}/u.test(text)) return invalid(`${label} ne doit pas contenir de chiffres.`);
  if (!NAME_RE.test(text)) return invalid(`${label} contient des caractères non autorisés.`);
  return VALID;
}

export function validateBirthDate(value) {
  if (!value) return IDLE;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  const date = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (!m || date.getUTCMonth() !== Number(m[2]) - 1 || date.getUTCDate() !== Number(m[3])) {
    return invalid("Cette date de naissance n'existe pas.");
  }
  const age = computeAge(value);
  if (age < 18) return invalid("Tu dois avoir au moins 18 ans pour utiliser Baobab.");
  if (age > 100) return invalid("Vérifie ta date de naissance.");
  return VALID;
}

const EMAIL_LOCAL = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const EMAIL_LABEL = "[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?";
const EMAIL_RE = new RegExp(`^${EMAIL_LOCAL}(?:\\.${EMAIL_LOCAL})*@(?:${EMAIL_LABEL}\\.)+\\p{L}{2,}$`, "u");

export function validateEmail(value) {
  const text = String(value ?? "").trim();
  if (!text) return IDLE;
  return text.length <= 254 && EMAIL_RE.test(text) ? VALID : invalid("Entre une adresse email valide.");
}
