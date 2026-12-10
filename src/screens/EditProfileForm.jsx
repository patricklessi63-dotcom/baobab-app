import React, { useRef, useState } from "react";
import { ArrowLeft, Camera, ChevronLeft, ChevronRight, Star } from "lucide-react";
import {
  C, LOOKING_FOR_OPTIONS, RELATIONSHIP_VALUES_OPTIONS, EDUCATION_LEVELS, HAS_CHILDREN_OPTIONS,
  IMMIGRATION_STATUS_OPTIONS, WANTS_CHILDREN_OPTIONS, FAMILY_IMPORTANCE_OPTIONS, CAREER_GOAL_OPTIONS,
  GEOGRAPHIC_OPENNESS_OPTIONS, PERSONALITY_EVENING_OPTIONS, PERSONALITY_TRAVEL_OPTIONS,
  RELATIONSHIP_NEEDS_OPTIONS, INTERESTS_OPTIONS, LANGUAGES_OPTIONS, LANGUAGE_LEVELS, MAX_PHOTOS,
} from "../constants";
import ChipSelect from "../components/ChipSelect";
import AiSuggestButton from "../components/ai/AiSuggestButton";
import { prepareImageSelection } from "../lib/prepareImageSelection";
import NativeCameraButton from "../components/NativeCameraButton";
import { fileListEvent } from "../lib/nativeCamera";
import { parseArrivedSince, formatArrivedSince } from "./onboarding/steps/Step4CanadaJourney";
import { computeAge } from "../lib/computeAge";
import { useImageLightbox } from "../lib/ImageLightboxContext";
import { truncateUnicodeSafe } from "../utils/format";
import FieldStatus, { statusBorder, statusProps } from "../components/validation/FieldStatus";
import { CityField, CountrySelect, ProvinceSelect } from "../components/validation/LocationFields";
import { PLACES_LOAD_ERROR, useAllPlaces, useProvincePlaces } from "../hooks/usePlaces";
import { mergePlaces, validateArrivalCity, validateCity, validateCountry, validateProvince } from "../lib/validation/geo";
import { validateBirthDate, validatePersonName } from "../lib/validation/identity";

function hasIntimateIntent(lookingFor) {
  return (lookingFor || []).some((v) => v.includes("Amour") || v.includes("Relation sérieuse"));
}

export default function EditProfileForm({
  setView,
  editForm,
  setEditForm,
  coverPreview,
  currentUser,
  setCoverFile,
  setCoverPreview,
  coverRemoved,
  setCoverRemoved,
  existingPhotos,
  removeExistingPhoto,
  moveExistingPhoto = () => {},
  setPrimaryPhoto = () => {},
  newPhotoPreviews,
  removeNewPhotoFile,
  handleNewPhotosSelected,
  photosPreparing = false,
  savingProfile,
  handleSaveProfile,
  onError = () => {},
}) {
  // Vrai pendant la préparation de la photo de couverture : sans cela, un clic
  // sur « Enregistrer » dans cette fenêtre enregistrait le profil SANS la
  // couverture choisie (setCoverFile arrive après la capture du formulaire).
  const [coverPreparing, setCoverPreparing] = useState(false);
  const set = (patch) => setEditForm({ ...editForm, ...patch });
  const { openLightbox } = useImageLightbox();

  // Mêmes règles que handleSaveProfile (App.jsx) — reproduites ici pour
  // désactiver visuellement "Enregistrer" tant que le prénom ou l'âge ne
  // sont pas valides, plutôt que de laisser l'utilisateur soumettre et
  // découvrir l'erreur ("Le nom est requis.") dans un bandeau générique en
  // haut d'écran, sans aucun lien visuel avec le champ Prénom réellement en
  // cause (même pattern de bouton désactivé que OnboardingWizard/
  // EventCreateForm — canSubmit/currentValid).
  const editAge = editForm.birthDate ? computeAge(editForm.birthDate) : Number(editForm.age);

  // Mêmes contrôles qu'à l'inscription (la base les applique aussi). Seule une valeur MODIFIÉE bloque
  // l'enregistrement : une ancienne saisie libre est signalée sans empêcher de changer le reste.
  const initial = useRef(editForm).current;
  const changed = (key) => (editForm[key] || "") !== (initial[key] || "");
  const provincePlaces = useProvincePlaces(editForm.province);
  const allPlaces = useAllPlaces(Boolean(editForm.arrivalCity?.trim()));
  const checks = {
    name: validatePersonName(editForm.name),
    lastName: validatePersonName(editForm.lastName, "Le nom"),
    country: validateCountry(editForm.country),
    province: validateProvince(editForm.province),
    city: validateCity(editForm.city, editForm.province, provincePlaces.index),
    arrival: validateArrivalCity(editForm.arrivalCity, allPlaces.indexes),
  };
  const refused = (key, check) => changed(key) && check.status === "invalid";
  const placeRefused = (changed("province") || changed("city"))
    && (checks.province.status === "invalid" || (Boolean(editForm.city?.trim()) && checks.city.status !== "valid"));
  const fieldsRefused = refused("name", checks.name) || refused("lastName", checks.lastName)
    || refused("country", checks.country) || placeRefused
    || (changed("arrivalCity") && ["invalid", "checking"].includes(checks.arrival.status));
  const profileValid = Boolean(editForm.name?.trim()) && editAge !== null && !Number.isNaN(editAge) && editAge >= 18 && editAge <= 100
    && !fieldsRefused;

  // Un profil doit toujours garder au moins une photo — l'onboarding l'impose
  // (Step2Photo.jsx : photoPreviews.length >= 1 obligatoire). removeExistingPhoto
  // (App.jsx) supprime la ligne + le fichier Storage IMMÉDIATEMENT, sans passer
  // par "Enregistrer" : sans ce garde, un clic sur la croix de la dernière photo
  // laissait le profil sans aucune photo et mettait avatar_url à null partout
  // dans l'app (en-tête, cartes, messages), pour soi comme pour les autres.
  const totalPhotoCount = existingPhotos.length + newPhotoPreviews.length;
  const removeExistingPhotoGuarded = (photo) => {
    if (totalPhotoCount <= 1) {
      onError("Tu dois garder au moins une photo de profil.");
      return;
    }
    removeExistingPhoto(photo);
  };
  const removeNewPhotoFileGuarded = (i) => {
    if (totalPhotoCount <= 1) {
      onError("Tu dois garder au moins une photo de profil.");
      return;
    }
    removeNewPhotoFile(i);
  };
  const photoGallery = [
    ...existingPhotos.map((p) => ({ url: p.url, alt: "Photo" })),
    ...newPhotoPreviews.map((src, i) => ({ url: src, alt: `Nouvelle photo ${i + 1}` })),
  ];
  const languagesDetail = editForm.languagesDetail || [];

  const toggleLanguage = (language) => {
    const exists = languagesDetail.find((l) => l.language === language);
    if (exists) set({ languagesDetail: languagesDetail.filter((l) => l.language !== language) });
    else set({ languagesDetail: [...languagesDetail, { language, level: LANGUAGE_LEVELS[3] }] });
  };
  const setLanguageLevel = (language, level) => {
    set({ languagesDetail: languagesDetail.map((l) => (l.language === language ? { ...l, level } : l)) });
  };

  return (
    <div className="p-6 max-w-md mx-auto w-full">
      <button onClick={() => setView("feed")} className="bb-hit flex items-center gap-1 text-sm mb-4" style={{ color: C.primary }}>
        <ArrowLeft size={16} /> Retour
      </button>
      <h2 style={{ fontFamily: "var(--bb-font-title)", fontWeight: 800, fontSize: 24, color: C.primary }} className="mb-4">
        Modifier mon profil
      </h2>

      <div className="mb-4" style={{ position: "relative" }}>
        <label className="cursor-pointer block">
          <div
            className="w-full rounded-2xl flex items-center justify-center"
            style={{
              height: 120,
              background: !coverRemoved && (coverPreview || currentUser?.cover_url)
                ? `url(${coverPreview || currentUser.cover_url}) center/cover`
                : `linear-gradient(150deg, ${C.ochre}, var(--bb-leaf) 55%, ${C.indigo} 130%)`,
            }}
          >
            {coverRemoved || (!coverPreview && !currentUser?.cover_url) ? (
              <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: "#fff" }}>
                <Camera size={14} /> Ajouter une photo de couverture
              </span>
            ) : null}
          </div>
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              // Même préparation que les photos de la galerie : fichier réduit
              // (1280 px, sans GPS, HEIC -> JPEG) et aperçu fabriqué depuis ce
              // fichier léger, pas depuis l'original de plusieurs Mo.
              setCoverPreparing(true);
              try {
                const [prepared] = await prepareImageSelection([file], { maxDimension: 1280, onError });
                if (!prepared) return;
                setCoverFile(prepared.file);
                setCoverRemoved(false);
                setCoverPreview(prepared.preview);
              } finally {
                setCoverPreparing(false);
              }
            }}
          />
        </label>
        {!coverRemoved && (coverPreview || currentUser?.cover_url) && (
          <button className="bb-hit"
            type="button"
            onClick={() => { setCoverFile(null); setCoverPreview(""); setCoverRemoved(true); }}
            aria-label="Supprimer la photo de couverture"
            style={{ position: "absolute", top: 8, right: 8, width: 26, height: 26, borderRadius: "50%", background: C.indigo, color: "#fff", fontSize: 14, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            ×
          </button>
        )}
      </div>

      <form onSubmit={handleSaveProfile} className="flex flex-col gap-3">
        <div className="mb-2">
          <div className="flex flex-wrap gap-2 mb-2">
            {existingPhotos.map((photo, i) => (
              <div key={photo.id} style={{ position: "relative" }}>
                {/* Bug corrigé à l'audit accessibilité : <img onClick> nu, jamais
                    focusable ni activable au clavier (même famille que
                    ClickableImage.jsx) — un utilisateur clavier-seul ne pouvait
                    pas agrandir une photo de profil depuis cet écran d'édition. */}
                <img
                  src={photo.url}
                  alt="Photo"
                  onClick={() => openLightbox(photoGallery, i)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openLightbox(photoGallery, i); } }}
                  tabIndex={0}
                  role="button"
                  aria-label="Agrandir la photo"
                  className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  style={{ width: 72, height: 72, borderRadius: "var(--bb-radius-sm)", objectFit: "cover", boxShadow: "var(--bb-shadow-sm)", cursor: "pointer" }}
                />
                <button type="button" onClick={() => removeExistingPhotoGuarded(photo)} aria-label="Supprimer la photo"
                  disabled={savingProfile}
                  style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", background: C.indigo, color: "#fff", fontSize: 12, display: "flex", alignItems: "center", justifyContent: "center", opacity: savingProfile ? 0.4 : 1, cursor: savingProfile ? "not-allowed" : "pointer" }}>
                  ×
                </button>
                {i === 0 ? (
                  <span aria-hidden="true" style={{ position: "absolute", top: -6, left: -6, width: 20, height: 20, borderRadius: "50%", background: C.ochre, color: C.indigoDeep || C.indigo, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Star size={11} fill="currentColor" />
                  </span>
                ) : (
                  // savingProfile désactive aussi ce bouton (et les flèches ci-dessous) :
                  // handleSaveProfile (App.jsx) capture existingPhotos dans une closure au
                  // moment du clic sur "Enregistrer" et calcule avatar_url/les positions des
                  // nouvelles photos à partir de cet instantané une fois l'upload terminé —
                  // un réordonnancement/suppression concurrent (pendant l'upload réseau)
                  // écrivait alors des données redevenues obsolètes (avatar_url pointant vers
                  // une photo qui n'est plus en position 0, voire déjà supprimée).
                  <button type="button" onClick={() => setPrimaryPhoto(photo.id)} aria-label="Définir comme photo principale"
                    disabled={savingProfile}
                    style={{ position: "absolute", top: -6, left: -6, width: 20, height: 20, borderRadius: "50%", background: "var(--bb-surface)", border: `1px solid rgba(var(--bb-ink-rgb-static),0.15)`, color: C.primary, display: "flex", alignItems: "center", justifyContent: "center", opacity: savingProfile ? 0.4 : 1, cursor: savingProfile ? "not-allowed" : "pointer" }}>
                    <Star size={11} />
                  </button>
                )}
                <div style={{ position: "absolute", bottom: -6, left: 0, right: 0, display: "flex", justifyContent: "center", gap: 4 }}>
                  {i > 0 && (
                    <button type="button" onClick={() => moveExistingPhoto(photo.id, "up")} aria-label="Déplacer la photo vers la gauche"
                      disabled={savingProfile}
                      style={{ width: 20, height: 20, borderRadius: "50%", background: "var(--bb-surface)", border: `1px solid rgba(var(--bb-ink-rgb-static),0.15)`, color: C.primary, display: "flex", alignItems: "center", justifyContent: "center", opacity: savingProfile ? 0.4 : 1, cursor: savingProfile ? "not-allowed" : "pointer" }}>
                      <ChevronLeft size={12} />
                    </button>
                  )}
                  {i < existingPhotos.length - 1 && (
                    <button type="button" onClick={() => moveExistingPhoto(photo.id, "down")} aria-label="Déplacer la photo vers la droite"
                      disabled={savingProfile}
                      style={{ width: 20, height: 20, borderRadius: "50%", background: "var(--bb-surface)", border: `1px solid rgba(var(--bb-ink-rgb-static),0.15)`, color: C.primary, display: "flex", alignItems: "center", justifyContent: "center", opacity: savingProfile ? 0.4 : 1, cursor: savingProfile ? "not-allowed" : "pointer" }}>
                      <ChevronRight size={12} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {newPhotoPreviews.map((src, i) => (
              <div key={`new-${i}`} style={{ position: "relative" }}>
                <img
                  src={src}
                  alt={`Nouvelle photo ${i + 1}`}
                  onClick={() => openLightbox(photoGallery, existingPhotos.length + i)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openLightbox(photoGallery, existingPhotos.length + i); } }}
                  tabIndex={0}
                  role="button"
                  aria-label={`Agrandir la nouvelle photo ${i + 1}`}
                  className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  style={{ width: 72, height: 72, borderRadius: "var(--bb-radius-sm)", objectFit: "cover", boxShadow: "var(--bb-shadow-sm)", cursor: "pointer" }}
                />
                <button type="button" onClick={() => removeNewPhotoFileGuarded(i)} aria-label="Supprimer la nouvelle photo"
                  disabled={savingProfile}
                  style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", background: C.indigo, color: "#fff", fontSize: 12, display: "flex", alignItems: "center", justifyContent: "center", opacity: savingProfile ? 0.4 : 1, cursor: savingProfile ? "not-allowed" : "pointer" }}>
                  ×
                </button>
              </div>
            ))}
            {existingPhotos.length + newPhotoPreviews.length < MAX_PHOTOS && (
              <label className="cursor-pointer flex items-center justify-center transition-colors hover:bg-black/[0.02]" style={{ width: 72, height: 72, borderRadius: "var(--bb-radius-sm)", border: "1.5px dashed rgba(var(--bb-ink-rgb-static),0.28)", opacity: savingProfile || photosPreparing ? 0.4 : 1 }}>
                <span className="text-xs text-center px-1" role={photosPreparing ? "status" : undefined} style={{ color: "var(--bb-text-faint)" }}>{photosPreparing ? "Préparation…" : "+ Ajouter"}</span>
                <input type="file" accept="image/*" multiple disabled={savingProfile || photosPreparing} onChange={handleNewPhotosSelected} className="hidden" />
              </label>
            )}
            {/* App native uniquement (rend null sur le web) : prise de photo directe, même chemin que « + Ajouter ». */}
            {existingPhotos.length + newPhotoPreviews.length < MAX_PHOTOS && (
              <NativeCameraButton size={72} disabled={savingProfile || photosPreparing} onFile={(file) => handleNewPhotosSelected(fileListEvent([file]))} />
            )}
          </div>
          <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>
            Jusqu'à {MAX_PHOTOS} photos. La première est ta photo principale.
          </p>
        </div>

        <p className="text-xs font-semibold" style={{ color: "var(--bb-text-faint)" }}>Identité</p>
        <label htmlFor="edit-name" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Prénom *</label>
        <input id="edit-name" placeholder="Prénom" value={editForm.name} onChange={(e) => set({ name: e.target.value })}
          maxLength={80} className="bb-input w-full text-sm" {...statusProps(checks.name, "edit-name-hint")} />
        <FieldStatus check={checks.name} id="edit-name-hint" />
        <input aria-label="Nom (facultatif)" placeholder="Nom (facultatif)" value={editForm.lastName || ""} onChange={(e) => set({ lastName: e.target.value })}
          maxLength={80} className="bb-input w-full text-sm" {...statusProps(checks.lastName, "edit-last-name-hint")} />
        <FieldStatus check={checks.lastName} id="edit-last-name-hint" />
        <label htmlFor="edit-birth-date" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Date de naissance * (jamais affichée publiquement)</label>
        <input id="edit-birth-date" type="date" value={editForm.birthDate} onChange={(e) => set({ birthDate: e.target.value })}
          min={`${new Date().getFullYear() - 100}-01-01`} max={`${new Date().getFullYear() - 18}-12-31`}
          className="bb-input w-full text-sm" style={statusBorder(validateBirthDate(editForm.birthDate))} />
        <FieldStatus check={validateBirthDate(editForm.birthDate)} id="edit-birth-date-hint" />

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>Localisation</p>
        <label htmlFor="edit-country" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Pays d'origine</label>
        <CountrySelect id="edit-country" value={editForm.country} onChange={(v) => set({ country: v })} check={checks.country} hintId="edit-country-hint" />
        <FieldStatus check={checks.country} id="edit-country-hint" />
        <label htmlFor="edit-province" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Province ou territoire</label>
        <ProvinceSelect id="edit-province" value={editForm.province} onChange={(v) => set({ province: v })} check={checks.province} hintId="edit-province-hint" />
        <FieldStatus check={checks.province} id="edit-province-hint" />
        <label htmlFor="edit-city" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Ville (Canada)</label>
        <CityField id="edit-city" value={editForm.city} onChange={(v) => set({ city: v })} check={provincePlaces.failed ? undefined : checks.city} hintId="edit-city-hint" index={provincePlaces.index} />
        {(provincePlaces.failed || allPlaces.failed) && (
          <p role="alert" className="text-xs" style={{ color: C.coralTextStatic }}>
            {PLACES_LOAD_ERROR}{" "}
            <button type="button" onClick={() => { provincePlaces.retry(); allPlaces.retry(); }} className="underline font-semibold">Réessayer</button>
          </p>
        )}

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>🇨🇦 Parcours Canada</p>
        {(() => {
          const { amount, unit } = parseArrivedSince(editForm.arrivedSince);
          return (
            <div className="flex gap-2">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={amount}
                onChange={(e) => set({ arrivedSince: formatArrivedSince(e.target.value, unit) })}
                placeholder="Ex. 6"
                className="bb-input text-sm"
                style={{ width: 100 }}
                aria-label="Depuis combien de temps au Canada"
              />
              <div className="flex gap-2 flex-1">
                <button type="button" onClick={() => set({ arrivedSince: formatArrivedSince(amount, "mois") })} aria-pressed={unit === "mois"}
                  className={`bb-pill flex-1 text-xs font-semibold px-3.5 py-2.5 rounded-full ${unit === "mois" ? "bb-pill-active" : ""}`}>
                  Mois
                </button>
                <button type="button" onClick={() => set({ arrivedSince: formatArrivedSince(amount, "annees") })} aria-pressed={unit === "annees"}
                  className={`bb-pill flex-1 text-xs font-semibold px-3.5 py-2.5 rounded-full ${unit === "annees" ? "bb-pill-active" : ""}`}>
                  Années
                </button>
              </div>
            </div>
          );
        })()}
        <ChipSelect options={IMMIGRATION_STATUS_OPTIONS} value={editForm.immigrationStatus} onChange={(v) => set({ immigrationStatus: v })} />
        <input placeholder="Profession / métier" value={editForm.occupation} onChange={(e) => set({ occupation: e.target.value })}
          maxLength={120} className="bb-input w-full text-sm" />
        <div>
          <p className="text-xs mb-1.5" style={{ color: "var(--bb-text-faint)" }}>Études</p>
          <ChipSelect options={EDUCATION_LEVELS} value={editForm.educationLevel} onChange={(v) => set({ educationLevel: v })} />
        </div>
        <label htmlFor="edit-arrival-city" className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Ville d'arrivée au Canada (facultatif)</label>
        <CityField id="edit-arrival-city" value={editForm.arrivalCity} onChange={(v) => set({ arrivalCity: v })} check={allPlaces.failed ? undefined : checks.arrival} hintId="edit-arrival-city-hint" index={mergePlaces(allPlaces.indexes)} placeholder="Ville d'arrivée au Canada (facultatif)" />

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>🗣️ Langues</p>
        <div className="flex gap-2 flex-wrap">
          {LANGUAGES_OPTIONS.map((lang) => {
            const active = languagesDetail.some((l) => l.language === lang);
            return (
              <button type="button" key={lang} onClick={() => toggleLanguage(lang)} aria-pressed={active}
                className={`bb-pill text-xs font-semibold px-3.5 py-2.5 rounded-full ${active ? "bb-pill-active" : ""}`}>
                {lang}
              </button>
            );
          })}
        </div>
        {languagesDetail.length > 0 && (
          <div className="flex flex-col gap-2">
            {languagesDetail.map(({ language, level }) => (
              <div key={language} className="flex items-center justify-between gap-2 p-2.5 rounded-xl" style={{ background: "rgba(var(--bb-ink-rgb-static),0.03)" }}>
                <span className="text-sm font-semibold">{language}</span>
                <select value={level} onChange={(e) => setLanguageLevel(language, e.target.value)}
                  className="text-xs rounded-full px-2.5 py-1.5" style={{ border: "1px solid rgba(var(--bb-ink-rgb-static),0.16)", background: "var(--bb-surface)", color: C.primary }}>
                  {LANGUAGE_LEVELS.map((lv) => <option key={lv} value={lv}>{lv}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>Ce que tu recherches</p>
        <ChipSelect
          options={LOOKING_FOR_OPTIONS}
          value={editForm.lookingFor}
          onChange={(v) =>
            // Bug corrigé (même famille que Step6LookingFor.jsx à l'onboarding) :
            // retirer "Amour"/"Relation sérieuse" ici cachait la section
            // "Quel type de relation souhaites-tu ?" sans jamais vider
            // editForm.relationshipValues, qui restait donc enregistré et
            // continuait de s'afficher sur le profil public malgré des
            // intentions désormais contradictoires (ex. "Amitié" seule).
            set(hasIntimateIntent(v) ? { lookingFor: v } : { lookingFor: v, relationshipValues: [] })
          }
          multi
        />
        {hasIntimateIntent(editForm.lookingFor) && (
          <>
            <p className="text-xs mt-1" style={{ color: "var(--bb-text-faint)" }}>Quel type de relation souhaites-tu ?</p>
            <ChipSelect options={RELATIONSHIP_VALUES_OPTIONS} value={editForm.relationshipValues} onChange={(v) => set({ relationshipValues: v })} multi />
          </>
        )}

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>Centres d'intérêt</p>
        <ChipSelect options={INTERESTS_OPTIONS} value={editForm.interests} onChange={(v) => set({ interests: v })} multi max={10} />

        <div>
          <p className="text-xs mb-1.5 mt-2" style={{ color: "var(--bb-text-faint)" }}>As-tu déjà des enfants ?</p>
          <div className="flex gap-2">
            {HAS_CHILDREN_OPTIONS.map((opt) => (
              <button type="button" key={opt} onClick={() => set({ hasChildren: opt })}
                className={`bb-pill text-xs font-semibold px-3.5 py-2.5 rounded-full ${editForm.hasChildren === opt ? "bb-pill-active" : ""}`}>
                {opt}
              </button>
            ))}
          </div>
        </div>

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>✨ Projet de vie (facultatif)</p>
        <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Souhaites-tu avoir des enfants ?</p>
        <ChipSelect options={WANTS_CHILDREN_OPTIONS} value={editForm.wantsChildren} onChange={(v) => set({ wantsChildren: v })} />
        <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Importance de la famille</p>
        <ChipSelect options={FAMILY_IMPORTANCE_OPTIONS} value={editForm.familyImportance} onChange={(v) => set({ familyImportance: v })} />
        <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Projet professionnel</p>
        <ChipSelect options={CAREER_GOAL_OPTIONS} value={editForm.careerGoal} onChange={(v) => set({ careerGoal: v })} />
        <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Projet géographique</p>
        <ChipSelect options={GEOGRAPHIC_OPENNESS_OPTIONS} value={editForm.geographicOpenness} onChange={(v) => set({ geographicOpenness: v })} />

        <p className="text-xs font-semibold mt-2" style={{ color: "var(--bb-text-faint)" }}>Personnalité</p>
        <ChipSelect options={PERSONALITY_EVENING_OPTIONS} value={editForm.personalityEvening} onChange={(v) => set({ personalityEvening: v })} />
        <ChipSelect options={PERSONALITY_TRAVEL_OPTIONS} value={editForm.personalityTravel} onChange={(v) => set({ personalityTravel: v })} />
        <p className="text-xs" style={{ color: "var(--bb-text-faint)" }}>Une bonne relation repose surtout sur (max 2)</p>
        <ChipSelect options={RELATIONSHIP_NEEDS_OPTIONS} value={editForm.relationshipNeeds} onChange={(v) => set({ relationshipNeeds: v })} multi max={2} />

        <textarea dir="auto" placeholder="Une courte bio..." value={editForm.bio} onChange={(e) => set({ bio: truncateUnicodeSafe(e.target.value, 300) })}
          rows={3} maxLength={300} className="bb-input w-full text-sm" />
        <p className="text-xs text-right -mt-1" style={{ color: "var(--bb-text-faint)" }}>{(editForm.bio || "").length}/300</p>
        {currentUser?.ai_suggestions_enabled !== false && (
          <AiSuggestButton
            action="improve_bio"
            label="Améliorer ma bio"
            buildPayload={() => ({ text: editForm.bio || "" })}
            onApply={(text) => set({ bio: truncateUnicodeSafe(text, 300) })}
            disabled={!(editForm.bio || "").trim()}
          />
        )}

        {/* Désactivé pendant la préparation des photos : handleSaveProfile capture
            les fichiers dans une closure, une photo qui finit de se préparer
            APRÈS le clic serait perdue sans message. */}
        <button type="submit" disabled={savingProfile || !profileValid || photosPreparing || coverPreparing} className="bb-btn bb-btn-primary mt-2 py-3 rounded-full font-semibold text-sm">
          {savingProfile ? "Enregistrement..." : photosPreparing || coverPreparing ? "Préparation des photos…" : "Enregistrer les modifications"}
        </button>
      </form>
    </div>
  );
}
