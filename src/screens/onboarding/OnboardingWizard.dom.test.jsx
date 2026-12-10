import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pushBackEntry } from "../../hooks/useEscapeKey";

// On isole le wizard de Supabase : chaque étape enregistre via
// supabase.from("profiles").update(...).eq(...).select().single().
const single = vi.fn();
const chain = {
  update: vi.fn(() => chain),
  insert: vi.fn(() => chain),
  eq: vi.fn(() => chain),
  select: vi.fn(() => chain),
  single,
};
vi.mock("../../supabaseClient", () => ({
  supabase: { from: vi.fn(() => chain), storage: { from: vi.fn() } },
}));

import OnboardingWizard from "./OnboardingWizard";
import { MODERATION_REFUSAL } from "../../lib/contentGate";

function renderWizard(overrides = {}) {
  const props = {
    session: { user: { id: "sess-1" } },
    currentUser: { id: "u1", onboarding_step: 0, usage_goals: "❤️ Rencontre" },
    setCurrentUser: vi.fn(),
    setProfiles: vi.fn(),
    setProfilePhotos: vi.fn(),
    photoFiles: [],
    photoPreviews: [],
    handlePhotosSelected: vi.fn(),
    removePhotoFile: vi.fn(),
    setPhotoFiles: vi.fn(),
    setPhotoPreviews: vi.fn(),
    uploadPhoto: vi.fn(),
    setView: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<OnboardingWizard {...props} />) };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Repart d'un historique propre à chaque test — pushBackEntry (module-scope,
  // voir useEscapeKey.js, déjà utilisé par SocialShell.jsx pour goTab/goBack)
  // pousse de vraies entrées d'historique ; sans ce nettoyage, les entrées
  // poussées par un test précédent resteraient dans l'historique jsdom réel
  // et pourraient décaler les popstate simulés suivants.
  window.history.replaceState(null, "");
});

describe("OnboardingWizard — garde anti-double-submit", () => {
  it("deux clics synchrones sur « Continuer » ne déclenchent qu'un seul saveStep", async () => {
    // single() ne résout pas tout de suite : la garde submitInFlightRef doit
    // tenir pendant que le 1er appel est en vol.
    let resolveSingle;
    single.mockImplementation(() => new Promise((r) => { resolveSingle = r; }));

    renderWizard();
    // étape 1 (Bienvenue) : usage_goals pré-rempli -> bouton actif
    const next = screen.getByRole("button", { name: "Continuer" });
    fireEvent.click(next);
    fireEvent.click(next); // 2e tap immédiat, avant tout re-render

    expect(single).toHaveBeenCalledTimes(1);

    resolveSingle({ data: { id: "u1", onboarding_step: 1 }, error: null });
    await waitFor(() => {
      // on est passé à l'étape 2 (Identité) : le titre « Retour » apparaît
      expect(screen.getByRole("button", { name: /Retour/ })).toBeInTheDocument();
    });
    expect(single).toHaveBeenCalledTimes(1);
  });

  it("navigation avant puis arrière conserve le brouillon (usage_goals coché)", async () => {
    const user = userEvent.setup();
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 1 }, error: null });

    renderWizard();
    await user.click(screen.getByRole("button", { name: "Continuer" }));

    // étape 2
    await screen.findByRole("button", { name: /Retour/ });
    await user.click(screen.getByRole("button", { name: /Retour/ }));

    // de retour à l'étape 1 : le bouton Continuer est toujours actif, ce qui
    // n'est vrai que si draft.usageGoals a été préservé (isStep0Valid).
    const next = screen.getByRole("button", { name: "Continuer" });
    expect(next).toBeEnabled();
  });
});

describe("OnboardingWizard — navigation par historique (retour navigateur/mobile)", () => {
  it("un popstate simulé (bouton/geste retour) après avoir avancé à l'étape 2 restaure l'étape 1 avec le brouillon intact", async () => {
    // Bug corrigé à l'audit résilience onboarding : avant le correctif,
    // goNext()/goBack() ne manipulaient qu'un état React local (`step`),
    // sans jamais pousser d'entrée d'historique (contrairement à
    // SocialShell.jsx/goTab qui traite déjà ce cas pour les onglets). Un
    // popstate (bouton retour matériel Android, geste retour iOS/Android, ou
    // bouton retour du navigateur desktop) n'avait donc RIEN à consommer ici
    // et remontait directement à l'écran réellement précédent dans
    // l'historique du navigateur — souvent l'écran de connexion — au lieu de
    // revenir à l'étape précédente de l'assistant.
    const user = userEvent.setup();
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 1 }, error: null });

    renderWizard();
    await user.click(screen.getByRole("button", { name: "Continuer" }));

    // étape 2 (Identité)
    await screen.findByRole("button", { name: /Retour/ });

    // Bouton/geste "retour" mobile : popstate simulé (sans cliquer sur le
    // bouton "Retour" affiché à l'écran, déjà couvert par le test
    // précédent).
    window.dispatchEvent(new PopStateEvent("popstate"));

    // De retour à l'étape 1 (le bouton "Retour" n'est affiché qu'à partir de
    // l'étape 2) avec le brouillon préservé (usageGoals coché -> Continuer
    // actif).
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Retour/ })).not.toBeInTheDocument();
    });
    const next = screen.getByRole("button", { name: "Continuer" });
    expect(next).toBeEnabled();
  });

  it("le démontage du wizard (ex. compte banni détecté en cours d'onboarding) purge les entrées en attente, pour ne pas avaler un futur retour ailleurs dans l'app", async () => {
    // Bug qu'aurait introduit un correctif incomplet du point précédent :
    // goNext() pousse une entrée d'historique à CHAQUE étape franchie sans
    // jamais revenir en arrière — si OnboardingWizard disparaît (compte
    // banni/suspendu détecté par App.jsx, ou tout autre démontage qui ne
    // passe pas par "Terminer"/"Terminer plus tard") avant que l'utilisateur
    // ait consommé ces entrées, elles resteraient fantômes sur la pile
    // PARTAGÉE (useEscapeKey.js) avec SocialShell/les modales. Le tout
    // premier retour navigateur/mobile une fois ailleurs dans l'app serait
    // alors avalé silencieusement par cette entrée d'un composant déjà
    // démonté (setStep sur un wizard qui n'existe plus, aucun effet visible)
    // au lieu de fermer ce qui est réellement ouvert.
    const user = userEvent.setup();
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 1 }, error: null });

    const { unmount } = renderWizard();
    await user.click(screen.getByRole("button", { name: "Continuer" })); // pousse une entrée (étape 1 -> 2)
    await screen.findByRole("button", { name: /Retour/ });

    // La purge à l'unmount retire l'entrée de la pile via discard() —
    // PAS release() (voir useEscapeKey.js) : contrairement à release(),
    // discard() ne déclenche AUCUNE vraie navigation, donc rien à attendre
    // ici (bug corrigé en review : release() en boucle sur N entrées
    // aurait fait naviguer le navigateur en arrière N fois pour de vrai
    // d'un coup en fin d'inscription).
    unmount();

    // Écran réellement affiché ensuite (ex. SocialShell) : pousse sa propre
    // entrée sur la même pile partagée. Un seul popstate doit suffire à la
    // consommer — si l'entrée du wizard démonté n'avait pas été purgée
    // correctement, elle serait encore au-dessus et avalerait ce popstate
    // sans jamais appeler onCloseAfter.
    const onCloseAfter = vi.fn();
    let release;
    release = pushBackEntry(() => { release(); onCloseAfter(); });

    window.dispatchEvent(new PopStateEvent("popstate"));

    expect(onCloseAfter).toHaveBeenCalledTimes(1);
  });
});

// Audit de régression médias mobile (6 oct. 2026) : « Continuer » restait actif
// pendant « Préparation… » d'une 2e sélection de photos. saveStep n'envoie que
// photoFiles déjà prêts : les photos qui finissaient de se préparer APRÈS le
// clic arrivaient sur une étape déjà quittée et n'étaient jamais enregistrées.
describe("OnboardingWizard — étape photo pendant la préparation", () => {
  const photoStep = { currentUser: { id: "u1", onboarding_step: 2, usage_goals: "❤️ Rencontre" }, photoPreviews: ["data:image/jpeg;base64,AAAA"] };

  it("« Continuer » est actif avec une photo prête quand aucune préparation n'est en cours", () => {
    renderWizard({ ...photoStep, photosPreparing: false });
    expect(screen.getByRole("button", { name: "Continuer" })).toBeEnabled();
  });

  it("« Continuer » est désactivé tant que des photos se préparent, même avec une photo déjà prête", () => {
    renderWizard({ ...photoStep, photosPreparing: true });
    expect(screen.getByRole("button", { name: /Préparation des photos/ })).toBeDisabled();
  });
});

// Modération du texte (SQL-31) : la bio saisie à la dernière étape est contrôlée avant l'envoi ; un refus
// affiche le message de modération (et non « Réessaie », qui invitait à renvoyer le même texte).
describe("OnboardingWizard — modération de la bio (dernière étape)", () => {
  // Terminer exige une identité et un lieu cohérents (voir sendBackIfIncoherent).
  const lastStepUser = (bio) => ({
    id: "u1", onboarding_step: 9, usage_goals: "❤️ Rencontre", bio,
    name: "Awa", birth_date: "1990-05-12", country: "Sénégal", province: "Ontario", city: "Ottawa",
  });

  it("ancien compte avec « Ottawa » comme province : retour à l'étape du lieu, rien n'est enregistré", async () => {
    renderWizard({ currentUser: { ...lastStepUser("Bonjour"), province: "Ottawa" } });
    fireEvent.click(await screen.findByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Vérifie ton pays d'origine, ta province et ta ville avant de terminer.")).toBeInTheDocument();
    expect(screen.getByText("Où es-tu ?")).toBeInTheDocument();
    expect(chain.update).not.toHaveBeenCalled();
  });

  it("sans date de naissance : retour à l'étape de l'identité", async () => {
    renderWizard({ currentUser: { ...lastStepUser("Bonjour"), birth_date: null } });
    fireEvent.click(await screen.findByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Vérifie ton prénom, ton nom et ta date de naissance avant de terminer.")).toBeInTheDocument();
    expect(chain.update).not.toHaveBeenCalled();
  });

  it("une bio refusée n'est jamais envoyée et affiche le message de modération", async () => {
    renderWizard({ currentUser: lastStepUser("Va te faire foutre") });
    fireEvent.click(await screen.findByRole("button", { name: "Terminer" }));
    expect(await screen.findByText(MODERATION_REFUSAL)).toBeInTheDocument();
    expect(chain.update).not.toHaveBeenCalled();
    expect(screen.queryByText(/Réessaie/)).not.toBeInTheDocument();
  });

  it("une bio normale est enregistrée comme avant", async () => {
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 10, bio: "J'aime la cuisine et la randonnée." }, error: null });
    renderWizard({ currentUser: lastStepUser("J'aime la cuisine et la randonnée.") });
    fireEvent.click(await screen.findByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(chain.update).toHaveBeenCalledTimes(1));
    expect(chain.update.mock.calls[0][0]).toMatchObject({ bio: "J'aime la cuisine et la randonnée.", onboarding_step: 10 });
    expect(screen.queryByText(MODERATION_REFUSAL)).not.toBeInTheDocument();
  });
});

// Le nom affiché et le nom de famille sont visibles de tous les membres : contrôlés eux aussi avant l'envoi (étape 2).
describe("OnboardingWizard — modération du nom (étape 2)", () => {
  const nameStepUser = (name, last_name = "") => ({ id: "u1", onboarding_step: 1, usage_goals: "❤️ Rencontre", name, last_name, birth_date: "1990-05-12" });

  it("un nom refusé n'est jamais envoyé et affiche le message de modération", async () => {
    renderWizard({ currentUser: nameStepUser("Sale connard") });
    fireEvent.click(await screen.findByRole("button", { name: "Continuer" }));
    expect(await screen.findByText(MODERATION_REFUSAL)).toBeInTheDocument();
    expect(chain.update).not.toHaveBeenCalled();
  });

  it("un nom de famille refusé non plus ; un nom normal est enregistré comme avant", async () => {
    renderWizard({ currentUser: nameStepUser("Karim", "Espèce de connard") });
    fireEvent.click(await screen.findByRole("button", { name: "Continuer" }));
    expect(await screen.findByText(MODERATION_REFUSAL)).toBeInTheDocument();
    expect(chain.update).not.toHaveBeenCalled();
  });

  it("un prénom courant passe", async () => {
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 2, name: "Aïcha" }, error: null });
    renderWizard({ currentUser: nameStepUser("Aïcha", "Dickinson") });
    fireEvent.click(await screen.findByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(chain.update).toHaveBeenCalledTimes(1));
    expect(chain.update.mock.calls[0][0]).toMatchObject({ name: "Aïcha", last_name: "Dickinson", onboarding_step: 2 });
    expect(screen.queryByText(MODERATION_REFUSAL)).not.toBeInTheDocument();
  });
});

// Régression (5d6b0ec, 3 novembre 2026) : l'enregistrement de l'étape « Parcours au Canada » lisait
// `user?.arrived_since`, une variable inexistante dans ce composant (ReferenceError : le `?.` ne protège
// pas d'une variable non déclarée). Toute personne en cours d'inscription restait bloquée à cette étape
// avec « Une erreur est survenue ». Le linter (no-undef) l'a détecté.
describe("OnboardingWizard — étape « Parcours au Canada »", () => {
  const journeyUser = (arrived_since) => ({
    id: "u1", onboarding_step: 4, usage_goals: "❤️ Rencontre",
    arrived_since, immigration_status: "Étudiant(e)", occupation: "Infirmière", education_level: "Baccalauréat",
  });

  it("enregistre l'étape et passe à la suivante, sans erreur", async () => {
    single.mockResolvedValue({ data: { id: "u1", onboarding_step: 5 }, error: null });
    renderWizard({ currentUser: journeyUser("2 ans") });
    fireEvent.click(await screen.findByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(chain.update).toHaveBeenCalledTimes(1));
    expect(chain.update.mock.calls[0][0]).toMatchObject({
      immigration_status: "Étudiant(e)", occupation: "Infirmière", education_level: "Baccalauréat", onboarding_step: 5,
    });
    expect(typeof chain.update.mock.calls[0][0].arrived_since).toBe("string");
    expect(screen.queryByText(/Une erreur est survenue/)).not.toBeInTheDocument();
  });
});
