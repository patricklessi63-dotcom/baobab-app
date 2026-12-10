// Clé de comparaison d'un nom de lieu ou de pays : sans casse, accents, traits d'union, apostrophes ni points ;
// « St » = « Saint ». La valeur enregistrée reste la graphie officielle : la clé ne sert qu'à la retrouver.
// MÊME règle que la fonction SQL public.geo_key() (supabase-signup-validation-1-reference.sql) : la parité est
// vérifiée sur tous les noms par src/native/signupValidation.test.js.
export function geoKey(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\s'’‘ʼ′´`.\-‐‑‒–—_/]+/g, " ")
    .trim()
    .replace(/(^| )st( |$)/g, "$1saint$2")
    .replace(/(^| )ste( |$)/g, "$1sainte$2");
}
