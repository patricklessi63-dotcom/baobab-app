import { useEffect, useState } from "react";
import { findProvince, getLoadedPlaces, loadAllPlaces, loadPlaces, PROVINCES } from "../lib/validation/geo";

export const PLACES_LOAD_ERROR = "Impossible de charger la liste des villes. Vérifie ta connexion, puis réessaie.";

// Liste des villes de la province choisie : { index, failed, retry }. index = null tant qu'elle n'est pas là.
export function useProvincePlaces(province) {
  const code = findProvince(province)?.code || null;
  const [, setLoaded] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFailed(false);
    if (!code || getLoadedPlaces(code)) return undefined;
    let alive = true;
    loadPlaces(code).then(() => { if (alive) setLoaded((n) => n + 1); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [code, attempt]);

  return { index: code ? getLoadedPlaces(code) : null, failed, retry: () => setAttempt((n) => n + 1) };
}

const allLoaded = () => {
  const indexes = PROVINCES.map((p) => getLoadedPlaces(p.code));
  return indexes.every(Boolean) ? indexes : null;
};

// Toutes les listes (ville d'arrivée, sans province) : chargées seulement si `enabled`.
export function useAllPlaces(enabled) {
  const [, setLoaded] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFailed(false);
    if (!enabled || allLoaded()) return undefined;
    let alive = true;
    loadAllPlaces().then(() => { if (alive) setLoaded((n) => n + 1); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [enabled, attempt]);

  return { indexes: enabled ? allLoaded() : null, failed, retry: () => setAttempt((n) => n + 1) };
}
