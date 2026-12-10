// Champs géographiques partagés par l'inscription et « Modifier mon profil » : pays d'origine et province en
// listes déroulantes, ville avec suggestions de la province choisie. Rien n'est jamais effacé : une ancienne
// valeur non reconnue reste affichée et signalée.
import React, { useState } from "react";
import { COUNTRIES, PROVINCES, IDLE, findCountry, findProvince, matchPlace, suggestPlaces } from "../../lib/validation/geo";
import FieldStatus, { statusProps } from "./FieldStatus";

export function CountrySelect({ id, value, onChange, check, hintId }) {
  const known = findCountry(value);
  return (
    <select id={id} value={known ? known.name : value || ""} onChange={(e) => onChange(e.target.value)}
      className="bb-input w-full text-sm" {...statusProps(check, hintId)}>
      <option value="">Choisis ton pays d'origine</option>
      {value && !known && <option value={value}>{value} (à corriger)</option>}
      {COUNTRIES.map((c) => <option key={c.code} value={c.name}>{c.name}</option>)}
    </select>
  );
}

export function ProvinceSelect({ id, value, onChange, check, hintId }) {
  const known = findProvince(value);
  const options = (type) => PROVINCES.filter((p) => p.type === type).map((p) => <option key={p.code} value={p.name}>{p.name}</option>);
  return (
    <select id={id} value={known ? known.name : value || ""} onChange={(e) => onChange(e.target.value)}
      className="bb-input w-full text-sm" {...statusProps(check, hintId)}>
      <option value="">Choisis ta province ou ton territoire</option>
      {value && !known && <option value={value}>{value} (à corriger)</option>}
      <optgroup label="Provinces">{options("province")}</optgroup>
      <optgroup label="Territoires">{options("territoire")}</optgroup>
    </select>
  );
}

// `index` : liste de la province (useProvincePlaces), ou null. `check` : résultat qui bloque ou non le formulaire.
// Tant que la personne tape un début de nom connu, le champ reste neutre au lieu de virer au rouge.
export function CityField({ id, value, onChange, check, hintId, index, placeholder = "Ex : Montréal" }) {
  const [focused, setFocused] = useState(false);
  const suggestions = focused ? suggestPlaces(index, value).filter((name) => name !== value) : [];
  const shown = suggestions.length > 0 && check?.status === "invalid" ? IDLE : check;

  function leave(e) {
    if (e.currentTarget.contains(e.relatedTarget)) return; // on passe à une suggestion : rester ouvert
    setFocused(false);
    const official = matchPlace(index, value);
    if (official && official !== value) onChange(official);
  }

  return (
    <div onFocus={() => setFocused(true)} onBlur={leave} className="flex flex-col gap-3">
      <input id={id} value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        maxLength={80} autoComplete="off" className="bb-input w-full text-sm" {...statusProps(shown, hintId)} />
      {suggestions.length > 0 && (
        <ul aria-label="Suggestions de villes" className="flex flex-wrap gap-2">
          {suggestions.map((name) => (
            <li key={name}>
              {/* onMouseDown : empêche le champ de perdre le focus avant le clic */}
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(name)}
                className="bb-pill text-xs font-semibold px-3.5 py-2.5 rounded-full">
                {name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <FieldStatus check={shown} id={hintId} />
    </div>
  );
}
