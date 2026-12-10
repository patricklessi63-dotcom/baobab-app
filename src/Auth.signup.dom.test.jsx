import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// Validation à la création du compte : rien n'est envoyé tant qu'un champ est faux, et une adresse déjà
// inscrite donne exactement le même écran qu'une adresse nouvelle (sinon on révèle qui a un compte).
const signUp = vi.hoisted(() => vi.fn());
vi.mock("./supabaseClient", () => ({
  supabase: { auth: { signUp: (...a) => signUp(...a), onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })) } },
}));
vi.mock("./lib/geolocation", () => ({
  getCurrentPositionSafe: vi.fn(async () => ({ ok: true, latitude: 45.5, longitude: -73.6 })),
}));

import Auth from "./Auth";

beforeEach(() => signUp.mockReset());

const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => screen.getByRole("button", { name: "Créer mon compte" });

function fill({ email = "awa@exemple.ca", password = "Motdepasse1", confirm = password } = {}) {
  render(<Auth initialMode="signup" />);
  type("Adresse email", email);
  type("Mot de passe", password);
  type("Confirmer le mot de passe", confirm);
  fireEvent.click(screen.getByRole("checkbox"));
}

describe("Auth — validation à l'inscription", () => {
  it.each(["awa", "awa@exemple", "awa@@exemple.ca", "a wa@exemple.ca", "awa@exemple..ca"])(
    "courriel « %s » : bouton bloqué et message sous le champ", (email) => {
      fill({ email });
      fireEvent.blur(screen.getByLabelText("Adresse email"));
      expect(submit()).toBeDisabled();
      expect(screen.getByText("Entre une adresse email valide.")).toBeInTheDocument();
    });

  it("mots de passe différents : inscription bloquée", () => {
    fill({ confirm: "Motdepasse2" });
    expect(submit()).toBeDisabled();
    expect(screen.getByText("⚠ Les deux mots de passe ne correspondent pas")).toBeInTheDocument();
  });

  it("tout est valide : bouton actif", () => {
    fill();
    expect(submit()).toBeEnabled();
  });

  it.each([
    ["adresse nouvelle", { data: { user: { identities: [{}] } }, error: null }],
    ["compte déjà confirmé (faux utilisateur)", { data: { user: { identities: [] } }, error: null }],
    ["compte déjà inscrit (erreur)", { data: { user: null }, error: { code: "user_already_exists", message: "User already registered" } }],
  ])("%s : même écran, sans dire si le compte existe", async (_label, response) => {
    signUp.mockResolvedValue(response);
    fill();
    fireEvent.click(submit());
    expect(await screen.findByLabelText("Code de vérification")).toBeInTheDocument();
    expect(screen.getByText(/Si tu as déjà un compte avec cette adresse/)).toBeInTheDocument();
    expect(screen.queryByText(/déjà associée|existe déjà|nouveau code/)).not.toBeInTheDocument();
  });
});
