import React, { useEffect, useRef, useState } from "react";
import { toEditableArrivedSince, resolveArrivedSinceForSave } from "../../lib/arrivedSince";
import { ArrowLeft } from "lucide-react";
import { supabase } from "../../supabaseClient";
import { updateOwnProfile, insertOwnProfile } from "../../lib/ownProfile";
import { screenText, isModerationRefusal, MODERATION_REFUSAL } from "../../lib/contentGate";
import { pushBackEntry } from "../../hooks/useEscapeKey";
import { C, EDUCATION_LEVELS } from "../../constants";
import OnboardingProgress from "./OnboardingProgress";
import Step0Welcome, { isStep0Valid } from "./steps/Step0Welcome";
import Step1Identity, { isStep1Valid, computeAge } from "./steps/Step1Identity";
import Step2Photo, { isStep2Valid } from "./steps/Step2Photo";
import Step3Location, { isStep3Valid } from "./steps/Step3Location";
import Step4CanadaJourney, { isStep4Valid } from "./steps/Step4CanadaJourney";
import Step5Languages, { isStep5Valid } from "./steps/Step5Languages";
import Step6LookingFor, { isStep6Valid } from "./steps/Step6LookingFor";
import Step7LifeProject, { isStep7Valid } from "./steps/Step7LifeProject";
import Step8Interests, { isStep8Valid } from "./steps/Step8Interests";
import Step9PersonalityBio, { isStep9Valid } from "./steps/Step9PersonalityBio";
import NotificationsOptIn from "./NotificationsOptIn";
import { useAllPlaces, useProvincePlaces, PLACES_LOAD_ERROR } from "../../hooks/usePlaces";
import { findCountry, findProvince, loadAllPlaces, loadPlaces, matchPlace } from "../../lib/validation/geo";
import { cleanName } from "../../lib/validation/identity";
import { friendlyDbError } from "../../lib/friendlyDbError";

const STEP_COUNT = 10;

function parseList(text) {
  return (text || "").split(",").map((t) => t.trim()).filter(Boolean);
}

function draftFromUser(user) {
  return {
    usageGoals: parseList(user?.usage_goals),
    name: user?.name || "",
    lastName: user?.last_name || "",
    birthDate: user?.birth_date || "",
    country: user?.country || "",
    province: user?.province || "",
    city: user?.city || "",
    arrivedSince: toEditableArrivedSince(user?.arrived_since),
    immigrationStatus: user?.immigration_status || "",
    occupation: user?.occupation || "",
    educationLevel: user?.education_level || EDUCATION_LEVELS[0],
    arrivalCity: user?.arrival_city || "",
    languagesDetail: Array.isArray(user?.languages_detail) ? user.languages_detail : [],
    lookingFor: parseList(user?.looking_for),
    relationshipValues: parseList(user?.relationship_values),
    wantsChildren: user?.wants_children || "",
    familyImportance: user?.family_importance || "",
    careerGoal: user?.career_goal || "",
    geographicOpenness: user?.geographic_openness || "",
    personalityEvening: user?.personality_evening || "",
    personalityTravel: user?.personality_travel || "",
    relationshipNeeds: parseList(user?.relationship_needs),
    bio: user?.bio || "",
    interests: parseList(user?.interests),
  };
}

export default function OnboardingWizard({
  session,
  currentUser,
  setCurrentUser,
  setProfiles,
  setProfilePhotos,
  photoFiles,
  photoPreviews,
  handlePhotosSelected,
  photosPreparing = false,
  removePhotoFile,
  setPhotoFiles,
  setPhotoPreviews,
  uploadPhoto,
  setView,
}) {
  const [step, setStep] = useState(() => Math.min(STEP_COUNT, (currentUser?.onboarding_step || 0) + 1));
  const [draft, setDraft] = useState(() => draftFromUser(currentUser));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Écran de consentement push affiché une seule fois, juste après la
  // dernière étape — ne fait pas partie du compteur STEP_COUNT (pas de
  // colonne onboarding_step dédiée, ni d'entrée dans OnboardingProgress).
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  // Garde synchrone anti-double-clic/tap : `saving` est un état React posé de
  // façon asynchrone, et le bouton n'est donc pas encore `disabled` au moment
  // où un second clic très rapproché (ou un double-tap tactile) est traité.
  // Sans cette garde, deux appels concurrents à saveStep() partent en
  // parallèle — à l'étape 3 (photo), ils relisent tous les deux les mêmes
  // lignes profile_photos existantes, calculent la même position de départ et
  // insèrent des lignes en double avec des positions dupliquées ; à l'étape
  // finale, ils réécrivent deux fois onboarding_completed_at. Même pattern que
  // les inFlightRef d'AdminDashboard / ImmigrationNewsView.
  const submitInFlightRef = useRef(false);
  // Bug corrigé à l'audit résilience onboarding : goNext()/goBack() ne
  // touchaient qu'un état React local (`step`), sans jamais pousser
  // d'entrée d'historique — contrairement à SocialShell.jsx (goTab, même
  // pile pushBackEntry) qui traite déjà exactement ce cas pour la
  // navigation par onglets. Résultat concret : au clavier physique Android
  // ou au geste "retour" iOS/Android pendant l'onboarding (ex. étape 5/10),
  // il n'y avait AUCUNE entrée d'historique à consommer pour cette page —
  // le retour remontait donc directement à l'écran réellement précédent
  // dans l'historique du navigateur (souvent l'écran de connexion/
  // inscription), faisant croire à une sortie complète de l'inscription
  // alors que la progression (déjà enregistrée en base étape par étape)
  // était en réalité intacte. stepBackReleasesRef empile les fonctions
  // `release` (une par étape franchie, pas encore consommée par un retour)
  // pour que le bouton "Retour" affiché sache s'il peut déclencher un vrai
  // retour navigateur (répercuté par popstate) ou doit se rabattre sur un
  // retour direct d'étape (ne devrait pas arriver en usage normal, goNext
  // pousse systématiquement une entrée) — ET pour pouvoir purger la pile
  // proprement (voir releaseAllStepBackEntries) quand l'onboarding se
  // termine : `stack`/`pushBackEntry` (useEscapeKey.js) est une pile
  // PARTAGÉE avec SocialShell (goTab) et toutes les modales de l'app. Sans
  // cette purge, chaque étape franchie sans jamais revenir en arrière (ex.
  // 10/10 d'affilée) laisserait une entrée fantôme sur cette pile après la
  // fin de l'onboarding — le premier retour navigateur/mobile une fois sur
  // le fil d'actualité serait alors avalé silencieusement par cette entrée
  // d'un composant déjà démonté (aucun effet visible) au lieu de fermer ce
  // qui est réellement ouvert (menu, modale, onglet).
  const stepBackReleasesRef = useRef([]);

  // Dépile et libère toutes les entrées d'historique encore en attente.
  // Bug corrigé en review : release() (retourné par pushBackEntry) déclenche
  // un VRAI window.history.back() quand l'entrée n'a pas été consommée par un
  // retour (le cas ici) — correct pour UNE entrée, mais en enchaîner N ici
  // (ex. 9 étapes franchies d'affilée sans jamais reculer) aurait fait
  // naviguer le navigateur en arrière N fois pour de vrai d'un coup, juste
  // après avoir terminé l'inscription (risque réel de sortir de l'app ou
  // d'atterrir sur un écran antérieur inattendu). release.discard() retire
  // l'entrée de la pile SANS déclencher de vraie navigation (voir
  // useEscapeKey.js) — le compromis (quelques pressions "retour" sans effet
  // visible plus tard, le temps d'épuiser les entrées fantômes restées dans
  // l'historique réel) est largement préférable à une cascade immédiate.
  function releaseAllStepBackEntries() {
    while (stepBackReleasesRef.current.length > 0) {
      const release = stepBackReleasesRef.current.pop();
      release.discard();
    }
  }

  // Filet de sécurité si OnboardingWizard disparaît d'une façon qui ne passe
  // pas par goNext (dernière étape)/finishLater ci-dessous — ex. le compte
  // est banni/suspendu en cours d'onboarding (App.jsx bascule alors vers
  // setView("banned"/"suspended") directement).
  useEffect(() => releaseAllStepBackEntries, []);

  const update = (patch) => setDraft((d) => ({ ...d, ...patch }));

  // Listes officielles des villes : celle de la province (étape « Où es-tu ? ») et, si une ville d'arrivée est
  // saisie, toutes les autres. Elles arrivent après coup : leur chargement redessine l'assistant.
  const provincePlaces = useProvincePlaces(draft.province);
  const allPlaces = useAllPlaces(Boolean(draft.arrivalCity?.trim()));

  const currentValid = (() => {
    switch (step) {
      case 1: return isStep0Valid(draft);
      case 2: return isStep1Valid(draft);
      case 3: return isStep2Valid(photoPreviews, !!currentUser?.avatar_url);
      case 4: return isStep3Valid(draft, provincePlaces.index);
      case 5: return isStep4Valid(draft, allPlaces.indexes);
      case 6: return isStep5Valid(draft);
      case 7: return isStep6Valid(draft);
      case 8: return isStep7Valid();
      case 9: return isStep8Valid(draft);
      case 10: return isStep9Valid();
      default: return false;
    }
  })();

  // Avant de terminer : l'identité et le lieu doivent être cohérents (un compte commencé avec l'ancien formulaire
  // peut porter « Ottawa » comme province). La base refuse aussi ; ici on ramène à l'étape à corriger.
  async function sendBackIfIncoherent() {
    let target = null;
    if (!isStep1Valid(draft)) {
      target = { step: 2, message: "Vérifie ton prénom, ton nom et ta date de naissance avant de terminer." };
    } else {
      const code = findProvince(draft.province)?.code;
      let index = null;
      try {
        index = code ? await loadPlaces(code) : null;
      } catch {
        setError(PLACES_LOAD_ERROR);
        return true;
      }
      if (!isStep3Valid(draft, index)) {
        target = { step: 4, message: "Vérifie ton pays d'origine, ta province et ta ville avant de terminer." };
      }
    }
    if (!target) return false;
    releaseAllStepBackEntries();
    setStep(target.step);
    setError(target.message);
    return true;
  }

  async function saveStep() {
    setError("");
    setSaving(true);
    // Bug corrigé : à l'étape 3 (photo), un upload Storage pouvait réussir puis
    // l'insertion profile_photos ou l'update du profil échouer juste après —
    // sans nettoyage, les fichiers restaient orphelins dans le bucket
    // "avatars" pour toujours (même pattern que freshlyUploadedPaths/
    // insertedPhotoRowIds dans handleSaveProfile, App.jsx). Déclarés ici (hors
    // du bloc step===3) pour rester accessibles dans le catch, mais ne sont
    // jamais peuplés pour les autres étapes donc le nettoyage y est un no-op.
    const freshlyUploadedPaths = [];
    let insertedPhotoRowIds = [];
    try {
      if (step === 1) {
        // Bienvenue + objectif d'usage — crée désormais la ligne profils
        // (déplacé depuis l'ancienne étape 1 "Identité", repoussée à
        // l'étape 2) pour que la toute première question posée à un
        // nouvel utilisateur soit "qu'est-ce que tu recherches ?", pas
        // son prénom.
        //
        // Si la ligne existe déjà (l'utilisateur est revenu en arrière
        // jusqu'à cette étape après l'avoir validée une première fois),
        // il faut la mettre à jour et non la recréer : un second INSERT
        // viole la contrainte unique profiles_user_id_unique et bloquait
        // définitivement l'onboarding avec une erreur générique.
        if (currentUser?.id) {
          const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, { usage_goals: draft.usageGoals.join(", "), onboarding_step: 1 });
          if (updateError) throw updateError;
          setCurrentUser(data);
          setProfiles((prev) => prev.map((p) => (p.id === data.id ? data : p)));
          return data;
        }
        const payload = {
          user_id: session.user.id,
          usage_goals: draft.usageGoals.join(", "),
          onboarding_step: 1,
        };
        const { data, error: insertError } = await insertOwnProfile(supabase, payload);
        if (insertError) throw insertError;
        setCurrentUser(data);
        setProfiles((prev) => [...prev, data]);
        return data;
      }

      if (step === 2) {
        // Nom affiché et nom de famille : texte visible des autres membres, contrôlé avant l'envoi (SQL-31).
        if (draft.name.trim()) await screenText(supabase, "bio", draft.name);
        if (draft.lastName.trim()) await screenText(supabase, "bio", draft.lastName);
        const payload = {
          name: cleanName(draft.name),
          last_name: cleanName(draft.lastName) || null,
          birth_date: draft.birthDate,
          age: computeAge(draft.birthDate),
          onboarding_step: 2,
        };
        const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, payload);
        if (updateError) throw updateError;
        setCurrentUser(data);
        setProfiles((prev) => prev.map((p) => (p.id === data.id ? data : p)));
        return data;
      }

      if (step === 3) {
        const uploadedUrls = [];
        for (let i = 0; i < photoFiles.length; i++) {
          const url = await uploadPhoto(session.user.id, photoFiles[i], i);
          uploadedUrls.push(url);
          const marker = "/avatars/";
          const mIdx = url?.indexOf(marker);
          if (mIdx !== -1 && mIdx !== undefined) {
            freshlyUploadedPaths.push(decodeURIComponent(url.slice(mIdx + marker.length)));
          }
        }
        // Bug corrigé : cette étape est atteignable plus d'une fois (retour en
        // arrière depuis l'étape 4 puis "Continuer" à nouveau après avoir
        // ajouté une photo supplémentaire) — insérer les nouvelles lignes à
        // des positions 0,1,2... fixes, sans tenir compte des lignes
        // profile_photos déjà enregistrées lors d'un premier passage, créait
        // des positions en double en base (même défaut que celui déjà corrigé
        // dans handleSaveProfile/App.jsx pour l'édition de profil). On relit
        // donc les photos déjà existantes pour dériver la position de départ
        // ET les fusionner dans l'état local, plutôt que d'écraser
        // profilePhotos avec les seules lignes tout juste insérées (qui
        // faisait localement "disparaître" les photos d'un premier passage
        // jusqu'au prochain rechargement complet).
        const { data: existingRows, error: existingError } = await supabase
          .from("profile_photos")
          .select("*")
          .eq("profile_id", currentUser.id);
        if (existingError) throw existingError;
        const existingPhotoRows = existingRows || [];
        let photoRows = [];
        if (uploadedUrls.length > 0) {
          const startPos = existingPhotoRows.length
            ? Math.max(...existingPhotoRows.map((p) => p.position ?? 0)) + 1
            : 0;
          const rows = uploadedUrls.map((url, idx) => ({ profile_id: currentUser.id, url, position: startPos + idx }));
          const { data: inserted, error: photoError } = await supabase.from("profile_photos").insert(rows).select();
          if (photoError) throw photoError;
          photoRows = inserted || [];
          insertedPhotoRowIds = photoRows.map((p) => p.id).filter(Boolean);
        }
        const payload = { avatar_url: uploadedUrls[0] || currentUser.avatar_url || null, onboarding_step: 3 };
        const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, payload);
        if (updateError) throw updateError;
        setCurrentUser(data);
        setProfiles((prev) => prev.map((p) => (p.id === data.id ? data : p)));
        setProfilePhotos((pp) => ({ ...pp, [data.id]: [...existingPhotoRows, ...photoRows] }));
        setPhotoFiles([]);
        setPhotoPreviews([]);
        return data;
      }

      let payload = null;
      if (step === 5 && draft.occupation.trim()) await screenText(supabase, "bio", draft.occupation);
      if (step === 4) {
        // Toujours la graphie officielle, même si la saisie était sans accents.
        const province = findProvince(draft.province);
        payload = {
          country: findCountry(draft.country)?.name || draft.country.trim(),
          province: province?.name || draft.province.trim(),
          city: matchPlace(provincePlaces.index, draft.city) || draft.city.trim(),
          onboarding_step: 4,
        };
      } else if (step === 5) {
        payload = {
          arrived_since: resolveArrivedSinceForSave(draft.arrivedSince, currentUser?.arrived_since),
          immigration_status: draft.immigrationStatus,
          occupation: draft.occupation.trim(),
          education_level: draft.educationLevel,
          arrival_city: (await officialArrivalCity()) || draft.arrivalCity.trim(),
          onboarding_step: 5,
        };
      } else if (step === 6) {
        payload = {
          languages_detail: draft.languagesDetail,
          languages: draft.languagesDetail.map((l) => l.language).join(", "),
          onboarding_step: 6,
        };
      } else if (step === 7) {
        payload = {
          looking_for: draft.lookingFor.join(", "),
          relationship_values: draft.relationshipValues.join(", "),
          onboarding_step: 7,
        };
      } else if (step === 8) {
        payload = {
          wants_children: draft.wantsChildren,
          family_importance: draft.familyImportance,
          career_goal: draft.careerGoal,
          geographic_openness: draft.geographicOpenness,
          onboarding_step: 8,
        };
      } else if (step === 9) {
        payload = { interests: draft.interests.join(", "), onboarding_step: 9 };
      } else if (step === 10) {
        // Modération du texte (SQL-31) : la bio est contrôlée AVANT l'envoi, comme dans « Modifier mon profil »
        // (App.jsx). Sans cela, un refus du serveur affichait « Réessaie », qui invite à renvoyer le même texte.
        if (draft.bio.trim()) await screenText(supabase, "bio", draft.bio);
        payload = {
          personality_evening: draft.personalityEvening,
          personality_travel: draft.personalityTravel,
          relationship_needs: draft.relationshipNeeds.join(", "),
          bio: draft.bio.trim(),
          onboarding_step: 10,
          onboarding_completed_at: new Date().toISOString(),
        };
      }

      const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, payload);
      if (updateError) throw updateError;
      setCurrentUser(data);
      setProfiles((prev) => prev.map((p) => (p.id === data.id ? data : p)));
      return data;
    } catch (e) {
      console.error("onboarding save error:", e?.message, "| code:", e?.code, "| details:", e?.details, "| hint:", e?.hint);
      // P0001 : refus expliqué par la base (validation, limite…) — on affiche sa raison.
      setError(isModerationRefusal(e) ? MODERATION_REFUSAL
        : (e?.code === "P0001" && friendlyDbError(e)) || "Une erreur est survenue lors de l'enregistrement. Réessaie.");
      // Voir commentaire au début de saveStep : nettoyage des photos
      // fraîchement uploadées (Storage) et/ou insérées (profile_photos) si
      // une étape suivante de l'étape 3 a échoué avant la fin. Pas de nettoyage si e.writeCommitted (lib/ownProfile.js) :
      // l'UPDATE du profil est déjà en base (seule sa relecture a échoué), il référence ces fichiers.
      if (freshlyUploadedPaths.length > 0 && !e?.writeCommitted) {
        supabase.storage.from("avatars").remove(freshlyUploadedPaths).catch(() => {});
      }
      if (insertedPhotoRowIds.length > 0 && !e?.writeCommitted) {
        supabase.from("profile_photos").delete().in("id", insertedPhotoRowIds).then(() => {}).catch(() => {});
      }
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function officialArrivalCity() {
    if (!draft.arrivalCity.trim()) return "";
    const indexes = await loadAllPlaces();
    for (const index of indexes) {
      const name = matchPlace(index, draft.arrivalCity);
      if (name) return name;
    }
    return null;
  }

  async function goNext() {
    if (!currentValid || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    try {
      if (step >= STEP_COUNT && await sendBackIfIncoherent()) return;
      const result = await saveStep();
      if (!result) return;
      if (step >= STEP_COUNT) {
        // Onboarding terminé : purge les entrées d'historique accumulées par
        // les étapes franchies (voir commentaire de stepBackReleasesRef) —
        // sinon elles restent fantômes sur la pile partagée une fois sur le
        // fil d'actualité.
        releaseAllStepBackEntries();
        setShowNotifPrompt(true);
      } else {
        // Pousse une entrée d'historique AVANT d'avancer, pour que le
        // bouton/geste "retour" ait quelque chose à consommer et revienne à
        // l'étape qu'on quitte (voir commentaire de stepBackReleasesRef).
        const prevStep = step;
        let release;
        release = pushBackEntry(() => {
          release();
          const i = stepBackReleasesRef.current.indexOf(release);
          if (i !== -1) stepBackReleasesRef.current.splice(i, 1);
          setError("");
          setStep(prevStep);
        });
        stepBackReleasesRef.current.push(release);
        setStep((s) => s + 1);
      }
    } finally {
      submitInFlightRef.current = false;
    }
  }

  // Retour "logique" (bouton flèche affiché en haut du formulaire) :
  // identique au bouton retour matériel/geste mobile — consomme la VRAIE
  // entrée d'historique poussée par goNext ci-dessus, au lieu de se
  // contenter de décrémenter `step` en local sans jamais vider la pile.
  // Filet de sécurité si jamais rien n'a été poussé (ne devrait pas arriver
  // en usage normal) : retour direct d'étape.
  function goBack() {
    if (step <= 1) return;
    setError("");
    if (stepBackReleasesRef.current.length > 0) window.history.back();
    else setStep((s) => s - 1);
  }

  // "Profil complétable plus tard sans bloquer l'accès" (item audit
  // onboarding) — à partir de l'étape 5 (identité/photo/localisation déjà
  // acquises, le minimum pour être un profil utilisable), termine
  // l'inscription immédiatement avec les données déjà saisies ; le reste
  // (langues, intentions, projet de vie, centres d'intérêt, bio) reste
  // complétable après coup depuis Modifier mon profil, comme n'importe quel
  // autre réglage — jamais reproposé de force au prochain lancement.
  async function finishLater() {
    if (!currentUser || saving || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (await sendBackIfIncoherent()) return;
      const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, { onboarding_completed_at: new Date().toISOString() });
      if (updateError) throw updateError;
      setCurrentUser(data);
      setProfiles((prev) => prev.map((p) => (p.id === data.id ? data : p)));
      // Voir commentaire de stepBackReleasesRef : "Terminer plus tard" quitte
      // aussi l'assistant pour de bon, mêmes entrées fantômes à purger.
      releaseAllStepBackEntries();
      setShowNotifPrompt(true);
    } catch (e) {
      console.error("onboarding finishLater error:", e?.message, "| code:", e?.code, "| details:", e?.details, "| hint:", e?.hint);
      setError((e?.code === "P0001" && friendlyDbError(e)) || "Une erreur est survenue. Réessaie.");
    } finally {
      setSaving(false);
      submitInFlightRef.current = false;
    }
  }

  const StepComponent = {
    1: Step0Welcome, 2: Step1Identity, 3: Step2Photo, 4: Step3Location, 5: Step4CanadaJourney,
    6: Step5Languages, 7: Step6LookingFor, 8: Step7LifeProject, 9: Step8Interests, 10: Step9PersonalityBio,
  }[step];

  if (showNotifPrompt) {
    return <NotificationsOptIn onDone={() => setView("feed")} />;
  }

  return (
    <div className="p-6 max-w-md mx-auto w-full" style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 0px))" }}>
      {step > 1 && (
        // disabled={saving} : sinon un clic pendant l'enregistrement de
        // l'étape courante (goNext en vol) déplaçait bien l'affichage vers
        // l'étape précédente, mais goNext (fermeture stale sur `step`)
        // rappelait ensuite setStep((s) => s + 1) une fois la sauvegarde
        // résolue — annulant silencieusement ce retour et renvoyant
        // l'utilisateur vers l'étape qu'il venait de quitter.
        <button onClick={goBack} disabled={saving} className="bb-hit flex items-center gap-1 text-sm mb-4 disabled:opacity-40" style={{ color: C.primary }}>
          <ArrowLeft size={16} /> Retour
        </button>
      )}

      <OnboardingProgress step={step} />

      <div key={step} className="bb-fade-in">
        {step === 3 ? (
          <StepComponent photoPreviews={photoPreviews} handlePhotosSelected={handlePhotosSelected} photosPreparing={photosPreparing} removePhotoFile={removePhotoFile} existingAvatarUrl={currentUser?.avatar_url} />
        ) : (
          <StepComponent draft={draft} update={update} />
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm mt-3 px-3 py-2 rounded-lg" style={{ background: C.dangerBg, color: C.coralTextStatic }}>{error}</p>
      )}

      <button
        onClick={goNext}
        disabled={!currentValid || saving || (step === 3 && photosPreparing)}
        className="bb-btn bb-btn-primary w-full mt-5 py-3 rounded-full font-semibold text-sm"
      >
        {saving ? "Enregistrement..." : step === 3 && photosPreparing ? "Préparation des photos…" : step === 8 ? "Continuer" : step === STEP_COUNT ? "Terminer" : "Continuer"}
      </button>
      {step === 8 && (
        <button
          onClick={goNext}
          disabled={saving}
          className="w-full mt-2 py-2.5 text-sm font-semibold"
          style={{ color: "var(--bb-text-faint)" }}
        >
          Passer cette étape
        </button>
      )}
      {step >= 5 && step < STEP_COUNT && (
        <button
          onClick={finishLater}
          disabled={saving}
          className="w-full mt-2 py-2.5 text-sm font-semibold"
          style={{ color: "var(--bb-text-faint)" }}
        >
          Terminer plus tard — accéder à Baobab maintenant
        </button>
      )}
    </div>
  );
}
