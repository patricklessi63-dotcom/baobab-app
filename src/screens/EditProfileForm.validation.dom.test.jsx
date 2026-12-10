import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import EditProfileForm from "./EditProfileForm";
import { loadPlaces } from "../lib/validation/geo";

// « Modifier mon profil » suit les règles de l'inscription ; une ancienne valeur non modifiée ne bloque pas.
vi.mock("../lib/ImageLightboxContext", () => ({ useImageLightbox: () => ({ openLightbox: vi.fn() }) }));

beforeAll(async () => { await Promise.all([loadPlaces("QC"), loadPlaces("ON")]); });

const base = {
  name: "Awa", lastName: "", birthDate: "1995-01-01", age: 30, country: "Sénégal", province: "Ontario", city: "Ottawa",
  arrivedSince: "", immigrationStatus: "", occupation: "", educationLevel: "", arrivalCity: "", languagesDetail: [],
  languages: "", lookingFor: [], relationshipValues: [], interests: [], hasChildren: "", wantsChildren: "",
  familyImportance: "", careerGoal: "", geographicOpenness: "", personalityEvening: "", personalityTravel: "",
  relationshipNeeds: [], bio: "",
};

function Harness({ initial }) {
  const [editForm, setEditForm] = React.useState({ ...base, ...initial });
  return (
    <EditProfileForm editForm={editForm} setEditForm={setEditForm} setView={vi.fn()} coverPreview="" currentUser={{ id: "u1" }}
      setCoverFile={vi.fn()} setCoverPreview={vi.fn()} coverRemoved={false} setCoverRemoved={vi.fn()} existingPhotos={[]}
      removeExistingPhoto={vi.fn()} newPhotoPreviews={[]} removeNewPhotoFile={vi.fn()} handleNewPhotosSelected={vi.fn()}
      savingProfile={false} handleSaveProfile={vi.fn()} />
  );
}
const save = () => screen.getByRole("button", { name: /Enregistrer/ });
const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("EditProfileForm — cohérence des informations", () => {
  it("province changée sans changer la ville : message et enregistrement bloqué, rien n'est effacé", () => {
    render(<Harness />);
    change("Province ou territoire", "Québec");
    expect(screen.getByLabelText("Ville (Canada)")).toHaveValue("Ottawa");
    expect(screen.getByText("Cette ville ne correspond pas à la province sélectionnée.")).toBeInTheDocument();
    expect(save()).toBeDisabled();
    change("Ville (Canada)", "Montréal");
    expect(save()).toBeEnabled();
  });

  it("prénom avec des chiffres : bloqué", () => {
    render(<Harness />);
    fireEvent.change(screen.getByPlaceholderText("Prénom"), { target: { value: "Awa2" } });
    expect(screen.getByText("Le prénom ne doit pas contenir de chiffres.")).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it("ancienne saisie libre non modifiée : signalée, mais le reste du profil reste modifiable", () => {
    render(<Harness initial={{ province: "Ottawa", city: "Quelque part", country: "Wakanda" }} />);
    expect(screen.getByText("« Ottawa » n'est pas une province. Sélectionne une province valide.")).toBeInTheDocument();
    expect(save()).toBeEnabled();
  });
});
