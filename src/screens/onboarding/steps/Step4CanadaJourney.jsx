import React from "react";
import { C, IMMIGRATION_STATUS_OPTIONS, EDUCATION_LEVELS } from "../../../constants";
import ChipSelect from "../../../components/ChipSelect";
import { CityField } from "../../../components/validation/LocationFields";
import { PLACES_LOAD_ERROR, useAllPlaces } from "../../../hooks/usePlaces";
import { getLoadedPlaces, mergePlaces, PROVINCES, validateArrivalCity } from "../../../lib/validation/geo";

const loadedPlaces = () => {
  const indexes = PROVINCES.map((p) => getLoadedPlaces(p.code));
  return indexes.every(Boolean) ? indexes : null;
};

// La ville d'arrivée est facultative, mais doit exister si elle est remplie.
export function isStep4Valid(draft, indexes = loadedPlaces()) {
  const arrival = validateArrivalCity(draft.arrivalCity, indexes).status;
  return Boolean(
    draft.arrivedSince?.trim() && draft.immigrationStatus?.trim() &&
    draft.occupation?.trim() && draft.educationLevel?.trim()
  ) && (arrival === "idle" || arrival === "valid");
}

// "Depuis combien de temps au Canada" attendait auparavant un texte libre
// (ex. "6 à 12 mois") — remplacé par un champ numérique + un sélecteur
// d'unité (Mois/Années) sur demande explicite : l'utilisateur ne saisit
// que le chiffre. La valeur stockée (draft.arrivedSince) reste une simple
// chaîne texte, inchangée pour le reste de l'app (affichage profil, etc.).
export function parseArrivedSince(str) {
  const m = String(str || "").trim().match(/^(\d+)\s*(mois|ans?|ann[ée]es?)$/i);
  if (!m) return { amount: "", unit: "mois" };
  return { amount: m[1], unit: /an/i.test(m[2]) ? "annees" : "mois" };
}

export function formatArrivedSince(amount, unit) {
  const n = Number(amount);
  // n === 0 est une valeur légitime ("arrivé au Canada il y a moins d'un
  // mois") — le champ number a min={0} précisément pour l'autoriser. Un
  // ancien `n <= 0` rejetait ce cas comme vide : formatArrivedSince("0", …)
  // renvoyait "" et le prochain rendu re-parsait "" en {amount:"", unit:
  // "mois"}, effaçant silencieusement le 0 tapé (et l'unité Années si elle
  // était sélectionnée) et laissant "Continuer" bloqué sans raison visible.
  if (!amount || !Number.isFinite(n) || n < 0) return "";
  if (unit === "annees") return `${n} ${n > 1 ? "ans" : "an"}`;
  return `${n} mois`;
}

export default function Step4CanadaJourney({ draft, update }) {
  const { amount, unit } = parseArrivedSince(draft.arrivedSince);
  const { indexes, failed, retry } = useAllPlaces(Boolean(draft.arrivalCity?.trim()));
  const arrivalCheck = validateArrivalCity(draft.arrivalCity, indexes);

  function setAmount(value) {
    update({ arrivedSince: formatArrivedSince(value, unit) });
  }

  function setUnit(nextUnit) {
    update({ arrivedSince: formatArrivedSince(amount, nextUnit) });
  }

  return (
    <div className="flex flex-col gap-3">
      <h2 style={{ fontFamily: "var(--bb-font-title)", fontWeight: 800, fontSize: 22, color: C.primary }}>
        🇨🇦 Ton parcours au Canada
      </h2>

      <label className="text-xs font-semibold" style={{ color: "var(--bb-text-faint)" }}>Depuis combien de temps vis-tu au Canada ?</label>
      <div className="flex gap-2">
        <input
          type="number"
          inputMode="numeric"
          min={0}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Ex. 6"
          className="bb-input text-sm"
          style={{ width: 100 }}
          aria-label="Nombre"
        />
        <div className="flex gap-2 flex-1">
          <button type="button" onClick={() => setUnit("mois")} aria-pressed={unit === "mois"}
            className={`bb-pill flex-1 text-xs font-semibold px-3.5 py-2.5 rounded-full ${unit === "mois" ? "bb-pill-active" : ""}`}>
            Mois
          </button>
          <button type="button" onClick={() => setUnit("annees")} aria-pressed={unit === "annees"}
            className={`bb-pill flex-1 text-xs font-semibold px-3.5 py-2.5 rounded-full ${unit === "annees" ? "bb-pill-active" : ""}`}>
            Années
          </button>
        </div>
      </div>

      <label className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Situation actuelle</label>
      <ChipSelect options={IMMIGRATION_STATUS_OPTIONS} value={draft.immigrationStatus} onChange={(v) => update({ immigrationStatus: v })} />

      <label className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Profession</label>
      <input value={draft.occupation} onChange={(e) => update({ occupation: e.target.value })} placeholder="Ton métier" maxLength={120} className="bb-input w-full text-sm" />

      <label className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Études</label>
      <ChipSelect options={EDUCATION_LEVELS} value={draft.educationLevel} onChange={(v) => update({ educationLevel: v })} />

      <label htmlFor="onb-arrival-city" className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Ville d'arrivée au Canada (facultatif)</label>
      <CityField id="onb-arrival-city" value={draft.arrivalCity} onChange={(v) => update({ arrivalCity: v })} check={failed ? undefined : arrivalCheck} hintId="onb-arrival-city-hint" index={mergePlaces(indexes)} placeholder="Si différente de ta ville actuelle" />
      {failed && (
        <p role="alert" className="text-xs -mt-1.5" style={{ color: C.coralTextStatic }}>
          {PLACES_LOAD_ERROR}{" "}
          <button type="button" onClick={retry} className="underline font-semibold">Réessayer</button>
        </p>
      )}
    </div>
  );
}
