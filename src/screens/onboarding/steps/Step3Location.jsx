import React from "react";
import { C } from "../../../constants";
import FieldStatus from "../../../components/validation/FieldStatus";
import { CityField, CountrySelect, ProvinceSelect } from "../../../components/validation/LocationFields";
import { PLACES_LOAD_ERROR, useProvincePlaces } from "../../../hooks/usePlaces";
import { findProvince, getLoadedPlaces, validateCity, validateCountry, validateProvince } from "../../../lib/validation/geo";

// `index` : liste des villes de la province (déjà chargée par défaut). Sans liste, la ville n'est pas encore
// vérifiée et l'étape reste bloquée.
export function isStep3Valid(draft, index = getLoadedPlaces(findProvince(draft.province)?.code)) {
  return [validateCountry(draft.country), validateProvince(draft.province), validateCity(draft.city, draft.province, index)]
    .every((check) => check.status === "valid");
}

export default function Step3Location({ draft, update }) {
  const { index, failed, retry } = useProvincePlaces(draft.province);
  const country = validateCountry(draft.country);
  const province = validateProvince(draft.province);
  const city = validateCity(draft.city, draft.province, index);

  return (
    <div className="flex flex-col gap-3">
      <h2 style={{ fontFamily: "var(--bb-font-title)", fontWeight: 800, fontSize: 22, color: C.primary }}>
        Où es-tu ?
      </h2>
      <p className="text-sm" style={{ color: "var(--bb-text-faint)" }}>
        Seule ta ville sera visible publiquement — jamais une adresse exacte.
      </p>

      <label htmlFor="onb-country" className="text-xs font-semibold" style={{ color: "var(--bb-text-faint)" }}>Pays d'origine</label>
      <CountrySelect id="onb-country" value={draft.country} onChange={(v) => update({ country: v })} check={country} hintId="onb-country-hint" />
      <FieldStatus check={country} id="onb-country-hint" />

      <label htmlFor="onb-province" className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Province ou territoire</label>
      <ProvinceSelect id="onb-province" value={draft.province} onChange={(v) => update({ province: v })} check={province} hintId="onb-province-hint" />
      <FieldStatus check={province} id="onb-province-hint" />

      <label htmlFor="onb-city" className="text-xs font-semibold mt-1" style={{ color: "var(--bb-text-faint)" }}>Ville (Canada)</label>
      <CityField id="onb-city" value={draft.city} onChange={(v) => update({ city: v })} check={failed ? undefined : city} hintId="onb-city-hint" index={index} />
      {failed && (
        <p role="alert" className="text-xs -mt-1.5" style={{ color: C.coralTextStatic }}>
          {PLACES_LOAD_ERROR}{" "}
          <button type="button" onClick={retry} className="underline font-semibold">Réessayer</button>
        </p>
      )}
      {!findProvince(draft.province) && (
        <p className="text-xs -mt-1.5" style={{ color: "var(--bb-text-faint)" }}>Choisis d'abord ta province.</p>
      )}
    </div>
  );
}
