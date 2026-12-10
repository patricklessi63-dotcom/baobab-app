import { describe, it, expect, beforeAll } from "vitest";
import {
  PROVINCES, COUNTRIES, findProvince, findCountry, loadPlaces, loadAllPlaces, matchPlace, suggestPlaces,
  validateProvince, validateCountry, validateCity, validateArrivalCity,
} from "./geo";
import { validatePersonName, validateBirthDate, validateEmail } from "./identity";

// Les scénarios demandés par le propriétaire (10 décembre 2026), sur les VRAIES données officielles.
const places = {};
beforeAll(async () => {
  for (const code of ["ON", "QC", "AB", "NS"]) places[code] = await loadPlaces(code);
});

const city = (value, province) => validateCity(value, province, places[findProvince(province)?.code]);

describe("provinces et territoires", () => {
  it("10 provinces et 3 territoires", () => {
    expect(PROVINCES.filter((p) => p.type === "province")).toHaveLength(10);
    expect(PROVINCES.filter((p) => p.type === "territoire").map((p) => p.name).sort())
      .toEqual(["Nunavut", "Territoires du Nord-Ouest", "Yukon"]);
  });

  it("« Ottawa » n'est pas une province", () => {
    expect(validateProvince("Ottawa")).toEqual({
      status: "invalid",
      message: "« Ottawa » n'est pas une province. Sélectionne une province valide.",
    });
  });

  it("une région d'un autre pays est refusée", () => {
    expect(validateProvince("Californie").status).toBe("invalid");
    expect(validateProvince("Île-de-France").status).toBe("invalid");
  });

  it("accepte la graphie sans accents et rend le nom officiel", () => {
    expect(findProvince("quebec").name).toBe("Québec");
    expect(findProvince("ile du prince edouard").name).toBe("Île-du-Prince-Édouard");
    expect(findProvince("ON").name).toBe("Ontario");
    expect(findProvince("")).toBeNull();
  });
});

describe("ville selon la province", () => {
  it.each([["Ottawa", "Ontario"], ["Toronto", "Ontario"], ["Montréal", "Québec"], ["Québec", "Québec"],
    ["Gatineau", "Québec"], ["Fort McMurray", "Alberta"], ["Dartmouth", "Nouvelle-Écosse"]])(
    "%s, %s : accepté", (ville, province) => {
      expect(city(ville, province).status).toBe("valid");
    });

  it.each([["Québec", "Ontario"], ["Toronto", "Québec"], ["Ottawa", "Québec"], ["Montréal", "Ontario"],
    ["Xyzville", "Ontario"]])("%s, %s : refusé", (ville, province) => {
    expect(city(ville, province)).toEqual({
      status: "invalid",
      message: "Cette ville ne correspond pas à la province sélectionnée.",
    });
  });

  it("sans province : pas encore vérifié", () => {
    expect(validateCity("Ottawa", "", null).status).toBe("idle");
    expect(validateCity("", "Ontario", places.ON).status).toBe("idle");
  });

  it("liste pas encore chargée : vérification en cours, jamais « incorrect »", () => {
    expect(validateCity("Ottawa", "Ontario", null).status).toBe("checking");
  });

  it("la saisie sans accents ni traits d'union retrouve la graphie officielle", () => {
    expect(matchPlace(places.QC, "montreal")).toBe("Montréal");
    expect(matchPlace(places.QC, "saint laurent")).toBe("Saint-Laurent");
    expect(matchPlace(places.QC, "ste foy")).toBe("Sainte-Foy");
  });

  it("les suggestions suivent la province", () => {
    expect(suggestPlaces(places.ON, "otta")[0]).toBe("Ottawa");
    expect(suggestPlaces(places.QC, "toron")).toEqual([]);
    expect(suggestPlaces(places.ON, "a").length).toBeLessThanOrEqual(6);
    expect(suggestPlaces(places.ON, "")).toEqual([]);
  });

  it("ville d'arrivée : n'importe quelle province, facultative", async () => {
    const all = await loadAllPlaces();
    expect(validateArrivalCity("Montréal", all).status).toBe("valid");
    expect(validateArrivalCity("", all).status).toBe("idle");
    expect(validateArrivalCity("Xyzville", all).status).toBe("invalid");
  });
});

describe("pays d'origine", () => {
  it("liste internationale", () => {
    expect(COUNTRIES.length).toBeGreaterThan(245);
    expect(findCountry("haiti").name).toBe("Haïti");
    expect(findCountry("Sénégal").code).toBe("SN");
    expect(validateCountry("Ottawa").status).toBe("invalid");
    expect(validateCountry("").status).toBe("idle");
  });
});

describe("prénom et nom", () => {
  it.each(["Awa", "Marie-Ève", "N'Golo", "d’Almeida", "Jean Pierre", "J. P.", "Martin Jr.", "Nguyễn", "محمد", "प्रिया", "Łukasz"])(
    "%s : accepté", (v) => expect(validatePersonName(v).status).toBe("valid"));

  it.each(["Awa2", "4ever"])("%s : pas de chiffres", (v) => {
    expect(validatePersonName(v).message).toBe("Le prénom ne doit pas contenir de chiffres.");
  });

  it.each(["Awa@", "<b>", "Jo_Jo", "--", "-Awa", "😀", "Awa!!"])("%s : caractères refusés", (v) => {
    expect(validatePersonName(v).message).toBe("Le prénom contient des caractères non autorisés.");
  });

  it("vide : pas encore vérifié ; le nom de famille a son propre libellé", () => {
    expect(validatePersonName("  ").status).toBe("idle");
    expect(validatePersonName("Diallo3", "Le nom").message).toBe("Le nom ne doit pas contenir de chiffres.");
  });
});

describe("date de naissance", () => {
  const year = new Date().getFullYear();
  it.each(["2001-02-30", "1999-13-01", "1999-00-10", "abc", "01/02/1999"])("%s : date impossible", (v) => {
    expect(validateBirthDate(v)).toEqual({ status: "invalid", message: "Cette date de naissance n'existe pas." });
  });
  it("âge minimum et maximum", () => {
    expect(validateBirthDate(`${year - 10}-01-01`).message).toBe("Tu dois avoir au moins 18 ans pour utiliser Baobab.");
    expect(validateBirthDate(`${year - 130}-01-01`).message).toBe("Vérifie ta date de naissance.");
    expect(validateBirthDate(`${year - 30}-01-01`).status).toBe("valid");
    expect(validateBirthDate("").status).toBe("idle");
  });
});

describe("courriel", () => {
  it.each(["awa@exemple.com", "a.b+test@mail.co.uk", "o'neil@exemple.ca"])("%s : accepté", (v) => {
    expect(validateEmail(v).status).toBe("valid");
  });
  it.each(["a@b", "awa@", "@exemple.com", "awa exemple@mail.com", "awa..b@mail.com", "awa@mail..com", "awa@-mail.com", "awa@mail.c"])(
    "%s : refusé", (v) => {
      expect(validateEmail(v)).toEqual({ status: "invalid", message: "Entre une adresse email valide." });
    });
});
