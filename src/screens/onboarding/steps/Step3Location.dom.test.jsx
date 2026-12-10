import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Step3Location, { isStep3Valid } from "./Step3Location";
import { loadPlaces } from "../../../lib/validation/geo";

// Étape ville/localisation : pays d'origine (liste), province (liste), ville de CETTE province, tous requis.
// Les listes officielles sont réelles (pas de simulation).
beforeAll(async () => {
  await Promise.all([loadPlaces("QC"), loadPlaces("ON")]);
});

function Harness({ initial = {}, onUpdate }) {
  const [draft, setDraft] = React.useState({ country: "", province: "", city: "", ...initial });
  const update = (patch) => {
    onUpdate?.(patch);
    setDraft((d) => ({ ...d, ...patch }));
  };
  return <Step3Location draft={draft} update={update} />;
}

const countrySelect = () => screen.getByLabelText("Pays d'origine");
const provinceSelect = () => screen.getByLabelText("Province ou territoire");
const cityInput = () => screen.getByLabelText("Ville (Canada)");

describe("Step3Location (composant)", () => {
  it("rend les trois champs", () => {
    render(<Harness />);
    expect(countrySelect().tagName).toBe("SELECT");
    expect(provinceSelect().tagName).toBe("SELECT");
    expect(cityInput()).toHaveAttribute("maxlength", "80");
  });

  it("propose les 10 provinces et 3 territoires, jamais une ville", () => {
    render(<Harness />);
    const values = [...provinceSelect().options].map((o) => o.value).filter(Boolean);
    expect(values).toHaveLength(13);
    expect(values).not.toContain("Ottawa");
  });

  it("chaque champ remonte sa valeur via update", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} />);
    await user.selectOptions(countrySelect(), "Haïti");
    expect(onUpdate).toHaveBeenLastCalledWith({ country: "Haïti" });
    await user.selectOptions(provinceSelect(), "Québec");
    expect(onUpdate).toHaveBeenLastCalledWith({ province: "Québec" });
    await user.type(cityInput(), "Laval");
    expect(onUpdate).toHaveBeenLastCalledWith({ city: "Laval" });
  });

  it("suggère les villes de la province, et la suggestion choisie remplit le champ", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ province: "Ontario" }} />);
    await user.type(cityInput(), "Otta");
    await user.click(screen.getByRole("button", { name: "Ottawa" }));
    expect(cityInput()).toHaveValue("Ottawa");
  });

  it("une saisie sans accent reprend la graphie officielle en quittant le champ", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ province: "Québec" }} />);
    await user.type(cityInput(), "montreal");
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(cityInput()).toHaveValue("Montréal");
  });

  it("changer de province garde la ville saisie et la signale", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ country: "Haïti", province: "Québec", city: "Montréal" }} />);
    await user.selectOptions(provinceSelect(), "Ontario");
    expect(cityInput()).toHaveValue("Montréal");
    expect(countrySelect()).toHaveValue("Haïti");
    expect(await screen.findByText("Cette ville ne correspond pas à la province sélectionnée.")).toBeInTheDocument();
  });

  it("une ancienne province libre reste affichée et expliquée", () => {
    render(<Harness initial={{ province: "Ottawa", city: "Ottawa" }} />);
    expect(provinceSelect()).toHaveValue("Ottawa");
    expect(screen.getByText("« Ottawa » n'est pas une province. Sélectionne une province valide.")).toBeInTheDocument();
  });
});

describe("isStep3Valid", () => {
  it("faux si l'un des trois champs manque", () => {
    expect(isStep3Valid({ country: "Haïti", province: "Québec", city: "" })).toBe(false);
    expect(isStep3Valid({ country: "Haïti", province: "", city: "Laval" })).toBe(false);
    expect(isStep3Valid({ country: "", province: "Québec", city: "Laval" })).toBe(false);
    expect(isStep3Valid({ country: "   ", province: "Québec", city: "Laval" })).toBe(false);
  });
  it.each([["Ontario", "Ottawa"], ["Ontario", "Toronto"], ["Québec", "Montréal"]])("%s + %s : accepté", (province, city) => {
    expect(isStep3Valid({ country: "Haïti", province, city })).toBe(true);
  });
  it.each([["Ontario", "Québec"], ["Québec", "Toronto"], ["Ottawa", "Ottawa"]])("%s + %s : refusé", (province, city) => {
    expect(isStep3Valid({ country: "Haïti", province, city })).toBe(false);
  });
});
