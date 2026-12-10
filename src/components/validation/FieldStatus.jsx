import React from "react";
import { C } from "../../constants";

// Repère discret d'un champ : bordure grise (défaut, pas encore vérifié), verte (valide) ou rouge (à corriger),
// avec le message sous le champ seulement quand il y a quelque chose à dire.
const VALID_BORDER = "#1F7A5A";

export function statusBorder(check) {
  if (check?.status === "valid") return { borderColor: VALID_BORDER };
  if (check?.status === "invalid") return { borderColor: C.coralTextStatic };
  return undefined;
}

// Attributs d'accessibilité du champ relié à son message.
export function statusProps(check, id) {
  return {
    style: statusBorder(check),
    "aria-invalid": check?.status === "invalid" || undefined,
    "aria-describedby": check?.message ? id : undefined,
  };
}

export default function FieldStatus({ check, id }) {
  if (check?.status === "checking") {
    return <p id={id} role="status" className="text-xs -mt-1.5" style={{ color: "var(--bb-text-faint)" }}>Vérification…</p>;
  }
  if (!check?.message) return null;
  return <p id={id} role="status" className="text-xs -mt-1.5" style={{ color: C.coralTextStatic }}>{check.message}</p>;
}
