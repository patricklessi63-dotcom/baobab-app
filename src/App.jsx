import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense, lazy } from "react";
import { toEditableArrivedSince, resolveArrivedSinceForSave } from "./lib/arrivedSince";
import HorizonLoader from "./components/horizon/HorizonLoader";
import HorizonBackdrop from "./components/horizon/HorizonBackdrop";
import { supabase } from "./supabaseClient";
import ChunkErrorBoundary from "./components/ChunkErrorBoundary";
import { C, EDUCATION_LEVELS, HAS_CHILDREN_OPTIONS, MAX_PHOTOS } from "./constants";
import { matchKey, formatLongDate } from "./utils/format";
import SocialShell from "./components/SocialShell";
import AppModals from "./components/AppModals";
import ConnectivityBanner from "./components/ConnectivityBanner";
import AccountDeletionBanner from "./components/AccountDeletionBanner";
import UpdateNotice from "./components/UpdateNotice";
import { checkForUpdate, wasRecentlyDismissed, dismissUpdate, CHECK_INTERVAL_MS } from "./lib/version";
import { computeAge } from "./lib/computeAge";
import { filterCandidatesByPreferences } from "./lib/matching/matchingService";
import { validateMediaFile } from "./lib/mediaValidation";
import { compressImageIfNeeded, getProcessedImageSize } from "./lib/imageCompression";
import { prepareImageSelection } from "./lib/prepareImageSelection";
import { uploadWithProgress } from "./lib/uploadWithProgress";
import { MEDIA_BUCKET, extFromMime } from "./lib/mediaConstants";
import { sortMessagesChronologically } from "./lib/messageOrdering";
import { planReactionToggle } from "./lib/reactionToggle";
import { trackActivation } from "./lib/trackActivation";
import { fetchMyLocation, upsertMyLocation, disableMyLocation } from "./lib/locationApi";
import { getCurrentPositionSafe, LOCATION_ERROR_MESSAGES } from "./lib/geolocation";
import { checkNativeLocationPermission, locationSettingsPath } from "./lib/nativeGeolocation";
import { disablePushNotifications } from "./lib/pushNotifications";
import { isLikelyInCanada, TRAVEL_GRACE_PERIOD_MS } from "./lib/canadaGate";
import { friendlyDbError, dbErrorCode } from "./lib/friendlyDbError";
import { screenText, isModerationRefusal, MODERATION_REFUSAL } from "./lib/contentGate";
import AppealPanel from "./components/AppealPanel";
import { loadMessageDeleteWindow } from "./lib/messageDeletion";
import { isNetworkFailure, networkFailureMessage } from "./lib/networkError";
import { insertMessageWithRecovery, maxRealMessageId, dropGhostTemps, mergeRefreshedMessages, planRefresh, refreshHasMore } from "./lib/messageGhost";
import { usePathname } from "./hooks/usePathname";
import { useEscapeKey } from "./hooks/useEscapeKey";
import LandingPage from "./screens/public/LandingPage";
import LocationRequiredGate from "./components/LocationRequiredGate";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { useNativeSystemBars } from "./hooks/useNativeSystemBars";
import { useResumeTick } from "./hooks/useResumeTick";
import { useNativeLinks } from "./hooks/useNativeLinks";
import { useNativeBack } from "./hooks/useNativeBack";
import { hapticLight, hapticSuccess } from "./lib/haptics";
import { useNativePushSync } from "./hooks/useNativePushSync";
import { hasUsableSession } from "./lib/sessionGuard";
import { OTHER_PROFILE_COLUMNS } from "./lib/otherProfileColumns";
import { readOwnProfile, updateOwnProfile } from "./lib/ownProfile";
import { buildOlderMessagesFilter } from "./lib/messagesPagination";
import { startPresence } from "./lib/presenceHeartbeat";
import { isNative } from "./lib/platform";
import { onAppStateChange } from "./lib/nativeApp";
import { createFieldWriteQueue } from "./lib/fieldWriteQueue";
import { chunk } from "./lib/chunk";
import { loadDraft, saveDraft, clearDraft, clearAllDrafts } from "./lib/messageDrafts";
import { fetchExportData } from "./lib/exportData";
import { fetchSocialGraph as fetchSocialGraphWith, fetchInitialData, createOwnProfilePrefetch } from "./lib/initialLoad";

// Intervalle minimal entre deux rafraîchissements de la présence des autres
// profils au retour de focus (voir l'effet "Statut en ligne des AUTRES profils").
const PEERS_PRESENCE_MIN_INTERVAL_MS = 60 * 1000;

const PUBLIC_ONLY_PATHS = new Set(["/connexion", "/inscription", "/a-propos", "/confidentialite", "/conditions"]);

// Vues plein écran chargées à la demande (item 2c de l'allègement du bundle) :
// aucune n'est nécessaire au premier rendu de la session courante. Auth n'est
// atteinte que via "Se connecter"/"Créer un compte" (la landing reste en
// import direct pour un premier paint immédiat) ; l'onboarding ne concerne
// qu'un compte tout juste créé ; l'édition de profil, la maj de mot de passe
// et les pages légales sont des détours ponctuels. Chacune derrière Suspense +
// ChunkErrorBoundary (voir <FullScreenFallback> et lazyScreen ci-dessous).
const Auth = lazy(() => import("./Auth.jsx"));
// Fenêtre « C'est un match ! » : montée seulement à l'arrivée d'un match, chargée à ce moment-là.
const MatchCelebrationModal = lazy(() => import("./components/social/MatchCelebrationModal"));
const EditProfileForm = lazy(() => import("./screens/EditProfileForm"));
const UpdatePasswordScreen = lazy(() => import("./screens/UpdatePasswordScreen"));
const OnboardingWizard = lazy(() => import("./screens/onboarding/OnboardingWizard"));
const AboutPage = lazy(() => import("./screens/public/AboutPage"));
const PrivacyPage = lazy(() => import("./screens/public/PrivacyPage"));
const TermsPage = lazy(() => import("./screens/public/TermsPage"));
const DeleteAccountPage = lazy(() => import("./screens/public/DeleteAccountPage"));

function FullScreenFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: "var(--bb-bg)" }}>
      <HorizonLoader />
    </div>
  );
}

// Enrobe une vue lazy : même filet (ChunkErrorBoundary) que les onglets de
// SocialShell — un JS hashé disparu après déploiement recharge proprement au
// lieu de vider l'arbre React.
function lazyScreen(node) {
  return (
    <ChunkErrorBoundary>
      <Suspense fallback={<FullScreenFallback />}>{node}</Suspense>
    </ChunkErrorBoundary>
  );
}

// OTHER_PROFILE_COLUMNS déplacée dans lib/otherProfileColumns.js (audit du 8
// septembre) : SocialShell.jsx avait le même bug de select("*") sur un profil
// tiers (fiche ouverte depuis une notification, ouverture de conversation
// depuis une notification, réponse à un statut, recherche globale) et devait
// réutiliser exactement la même liste — voir ce fichier pour le détail du bug
// et la provenance de la liste.

// Requêtes du "graphe social" du compte courant (likes, passes, blocages,
// admirateurs, comptes bloqués) : implémentation dans lib/initialLoad.js (client
// Supabase injectable pour les tests), partagée par loadAll() et par
// resyncSocialGraph() (rejeu ciblé après une reconnexion réseau).
const fetchSocialGraph = (myProfileId) => fetchSocialGraphWith(supabase, myProfileId);

// Propre profil chargé en parallèle des 500 profils/3200 photos par loadAll(),
// réutilisé une fois par l'effet "checking-profile" (voir lib/initialLoad.js).
const ownProfilePrefetch = createOwnProfilePrefetch();

export default function App() {
  // Réarme le filet anti-boucle de ChunkErrorBoundary.jsx une fois l'app
  // montée avec succès, pour qu'un futur déploiement (nouveaux hashs de
  // chunks) puisse à nouveau déclencher un rechargement automatique.
  useEffect(() => {
    // try/catch : sessionStorage peut jeter (navigation privée stricte, stockage
    // désactivé) — dans un effet, l'exception démonterait toute l'application.
    const t = setTimeout(() => { try { sessionStorage.removeItem("bb-chunk-reload"); } catch (_) {} }, 5000);
    return () => clearTimeout(t);
  }, []);

  const [session, setSession] = useState(undefined); // undefined = pas encore vérifié, null = pas connecté
  // Lu (et jamais utilisé pour déclencher un rendu) par le listener
  // onAuthStateChange ci-dessous pour comparer le TOKEN_REFRESHED entrant à
  // l'utilisateur déjà connu sans fermer sur une valeur figée de "session"
  // (l'effet qui installe ce listener a des deps [] pour ne s'abonner qu'une
  // fois). Voir le bug corrigé documenté plus bas.
  const sessionRef = useRef(undefined);
  // Distingue une déconnexion volontaire (bouton "Déconnexion", voir
  // handleSignOut) d'une déconnexion imposée par Supabase (SIGNED_OUT émis
  // par GoTrueClient#_removeSession) : les deux produisent exactement le
  // même évènement "SIGNED_OUT" avec newSession=null, impossible à
  // distinguer autrement depuis ce callback. Sert au correctif
  // sessionExpired plus bas.
  const manualSignOutRef = useRef(false);
  const [view, setView] = useState("loading"); // loading | form | feed | discover | matches | stories
  const { isOnline } = useOnlineStatus();
  // Reprise après une longue mise en arrière-plan/veille (voir useResumeTick) :
  // aucun évènement `online` n'est émis dans ce cas, mais le websocket Realtime
  // a été coupé par le système. Consommé par l'effet de resynchronisation plus bas.
  const resumeTick = useResumeTick();
  const { pathname, navigate } = usePathname();
  // App native uniquement (no-op sur le web) : style de la barre d'état/de
  // navigation d'après le fond affiché, masquage du splash dès que la session
  // est vérifiée, garde-fou clavier. Voir hooks/useNativeSystemBars.js.
  useNativeSystemBars({ ready: session !== undefined });
  const [profiles, setProfiles] = useState([]);
  const [currentUser, setCurrentUser] = useState(null);
  // Bug corrigé (même anti-pattern que usePremiumStatus.js, voir e7a7cdd) :
  // si la requête ci-dessous (chargement du PROPRE profil après connexion)
  // échouait pour une raison réseau (coupure, panne Supabase ponctuelle),
  // `data` restait undefined et le code l'interprétait comme "aucun profil
  // trouvé" — un membre existant, avec un profil complet en base, se
  // retrouvait alors renvoyé dans OnboardingWizard, currentUser remis à
  // null, comme si son compte n'avait jamais été créé. `profileLoadError`
  // permet de distinguer "échec de la requête" de "vraiment aucun profil",
  // et affiche un écran d'erreur avec un bouton "Réessayer" au lieu de
  // pousser l'utilisateur vers l'onboarding.
  const [profileLoadError, setProfileLoadError] = useState(null);
  const [likePairs, setLikePairs] = useState([]); // [{from_id, to_id}]
  const [passPairs, setPassPairs] = useState([]); // [{from_id, to_id}]
  // Profils complets de tout le monde qui m'a liké (jointure directe sur
  // "likes", to_id = moi), alimentant getMatches()/getAdmirers() ci-dessous.
  // Corrige le même bug de "disparition silencieuse" déjà corrigé pour
  // favorites/follows (voir favoriteProfilesRaw dans SocialShell.jsx) :
  // getMatches()/getAdmirers() filtraient auparavant le cache local
  // "profiles", plafonné à 500 lignes triées par ancienneté (loadAll
  // ci-dessous) — un match ou un·e admirateur·ice dont le profil a été créé
  // après ce plafond restait invisible dans "Qui m'a aimé" et dans l'onglet
  // Messages, alors que le like existait bel et bien en base.
  const [likerProfilesRaw, setLikerProfilesRaw] = useState([]);
  // Nombre d'admirateur·ices à sens unique (m'ont liké, pas encore liké en
  // retour) — voir supabase-premium-admirers-reveal-fix.sql. Séparé de
  // likerProfilesRaw car ce compteur ne révèle aucune identité et doit donc
  // rester exact même pour un compte gratuit (badge "(N)" de l'onglet
  // Profil, texte du Paywall dans AdmirersModal), alors que
  // likerProfilesRaw ne contient les profils complets des admirateur·ices
  // à sens unique que pour un compte Premium (get_my_likers() côté serveur).
  const [admirersCount, setAdmirersCount] = useState(0);
  // Profils complets des comptes que j'ai bloqués (jointure directe sur
  // "blocks", from_id = moi) — voir le commentaire dans loadAll : alimente
  // la modale "Comptes bloqués" sans dépendre du cache "profiles" plafonné.
  const [blockedProfilesRaw, setBlockedProfilesRaw] = useState([]);
  const likeInFlightRef = useRef(new Set()); // to_id en cours d'envoi — évite un double clic = double insert
  const passInFlightRef = useRef(new Set());
  // Garde anti-double-clic pour "Exporter mes données" (même famille que
  // likeInFlightRef/passInFlightRef ci-dessus) : audit du bouton dans
  // AppModals.jsx — il ne se désactive jamais pendant l'export (aucun état
  // "en cours" affiché), donc un double-clic/tap rapide relançait deux fois
  // en parallèle la même série de requêtes (dont la génération d'URLs
  // signées) et déclenchait deux téléchargements du même fichier.
  const exportDataInFlightRef = useRef(false);
  // handleToggleField (ex. show_city, show_country, personalization_enabled...
  // — PrivacyFieldsModal.jsx) : deux bascules rapprochées sur le MÊME champ
  // envoyaient chacune un UPDATE réseau indépendant, sans garde. Rien ne
  // garantissait que leur ordre d'exécution côté serveur corresponde à
  // l'ordre réel des clics (latence variable) : la requête du PREMIER clic
  // pouvait atteindre la base APRÈS celle du second, laissant en base la
  // valeur du premier choix alors que l'UI affichait déjà le second — voir
  // lib/fieldWriteQueue.js pour le détail du scénario et la garde.
  // Même queue partagée réutilisée par handleToggleOnlineStatus,
  // handleToggleDating, handleUpdateNotificationPreference et les handlers
  // de localisation (handleEnableLocation/handleDisableLocation/
  // handleUpdateLocationPref) — audit croisé du 1er octobre : ces bascules
  // écrivaient, elles aussi, directement en base sans aucune sérialisation,
  // exposées exactement à la même course réseau. Chaque appelant choisit sa
  // propre clé (nom de champ, "notification_preferences", "user_locations"),
  // donc les bascules sans rapport entre elles restent indépendantes.
  const fieldWriteQueueRef = useRef(null);
  if (!fieldWriteQueueRef.current) fieldWriteQueueRef.current = createFieldWriteQueue();
  // Valeur du DERNIER clic par champ — permet à handleToggleField de ne
  // revenir en arrière après un échec réseau que si aucune bascule plus
  // récente du même champ n'a eu lieu entre-temps (sinon l'échec d'un
  // ancien clic écraserait à tort un choix plus récent déjà affiché).
  const fieldToggleLatestRef = useRef({});
  const likePairsRef = useRef(likePairs); // lu par l'abonnement realtime "likes" sans le forcer à se réabonner à chaque like
  const profilesRef = useRef(profiles); // idem, pour retrouver le profil qui vient de matcher
  const likerProfilesRawRef = useRef(likerProfilesRaw); // lu par l'abonnement realtime "likes" sans le forcer à se réabonner
  const blockPairsRef = useRef([]); // idem, pour ignorer un like venant d'une personne bloquée dans un sens ou l'autre
  const activeMatchRef = useRef(null); // lu par l'abonnement realtime "blocks-passes" sans le forcer à se réabonner à chaque changement de conversation ouverte
  const currentUserRef = useRef(null); // lu par resyncSocialGraph() (effet de reconnexion, deps [isOnline]) sans le forcer à se relancer à chaque édition de profil
  const likesChannelRef = useRef(null);
  // File d'attente (et non une simple valeur) : corrige un bug réel repéré à
  // l'audit (célébration de match, 2 oct. 2026) où deux matchs mutuels
  // quasi simultanés (ex. je like rapidement deux personnes qui m'avaient
  // déjà liké en retour toutes les deux) faisaient que le second
  // setMatchNotice(...) écrasait silencieusement le premier avant même que
  // l'utilisateur n'ait vu la modale du premier match — il ne saurait jamais
  // qu'il a eu 2 matchs, pensant n'en avoir eu qu'un seul. "matchNotice" est
  // dérivé du premier élément de la file ; fermer/démarrer une conversation
  // dépile vers le match suivant au lieu de tout effacer.
  const [matchNoticeQueue, setMatchNoticeQueue] = useState([]);
  const matchNotice = matchNoticeQueue[0] || null;
  function pushMatchNotice(profile) {
    setMatchNoticeQueue((q) => (q.some((p) => p.id === profile.id) ? q : [...q, profile]));
  }
  // Bug corrigé au même audit : si la personne qui vient tout juste de
  // matcher est bloquée/débloquée ou si le match est rompu dans la fraction
  // de seconde qui suit (depuis l'autre appareil — voir les canaux Realtime
  // "likes"/"blocks" plus bas, et performBlock/confirmUnmatch ci-dessous),
  // la modale de célébration restait affichée (ou en file) pour un match qui
  // n'existe déjà plus côté serveur : "Commencer la conversation" ouvrait
  // alors un chat mort, l'envoi de message échouant ensuite silencieusement
  // (policy RLS exigeant un like mutuel encore présent). Même principe que
  // activeMatchRef.current?.id === ... → setActiveMatch(null) déjà en place
  // pour la conversation ouverte, appliqué ici à la file de célébrations.
  function dismissMatchNoticeFor(id) {
    setMatchNoticeQueue((q) => q.filter((p) => p.id !== id));
  }
  const [activeMatch, setActiveMatch] = useState(null);
  // Bug corrigé à l'audit : ouvrir une conversation (liste des messages →
  // conversation) ne poussait aucune entrée d'historique, contrairement
  // aux fenêtres modales et à la fiche profil publique (voir
  // useEscapeKey.js) — le bouton retour du navigateur/mobile ne refermait
  // donc pas la conversation pour revenir à la liste (seul le bouton
  // "Retour" affiché à l'écran le faisait), et pouvait à la place faire
  // sortir carrément de l'application. closeChat est une déclaration de
  // fonction (hissée), définie plus bas dans ce composant.
  useEscapeKey(Boolean(activeMatch), closeChat);
  const [messages, setMessages] = useState([]);
  const messagesRef = useRef(messages); // lu par l'effet d'inactivité sans le forcer à se réabonner à chaque message
  // Jeton anti-race pour refreshMessages : un clic rapide entre deux
  // conversations lance deux requêtes réseau qui peuvent revenir dans le
  // désordre ; sans ce garde, la réponse de la conversation A qui arrive
  // après celle de B écrasait les messages de B (déjà affichés sous le bon
  // en-tête) avec ceux de A.
  const chatLoadTokenRef = useRef(0);
  // match_key de la conversation dont la lecture serveur a abouti (une page, ou
  // une relecture de fond) : seule une conversation déjà chargée a un historique
  // affiché CONTIGU jusqu'à la fin (voir planRefresh). Sans cette marque, une
  // simple ligne arrivée avant la 1re page (écho Realtime, accusé d'envoi) était
  // prise pour le début de la conversation : le rechargement de fond ne relisait
  // que depuis elle et « Charger les précédents » disparaissait.
  const loadedConversationKeyRef = useRef(null);
  // Marque qu'une vraie coupure réseau a eu lieu (par opposition au montage
  // initial du composant, où isOnline vaut déjà true) — lu par l'effet de
  // reconnexion ci-dessous pour ne resynchroniser les messages qu'après un
  // véritable retour en ligne, pas à chaque rendu initial.
  const wasOfflineRef = useRef(false);
  // Bug corrigé (même famille que e7a7cdd/16d03ee/4fd74c8 — échec réseau
  // traité comme un résultat négatif confirmé) : si loadAll() (candidates,
  // matches/likes/passes/blocages, photos) échouait au chargement initial
  // (coupure, panne Supabase ponctuelle), le catch de loadAll affichait bien
  // un message d'erreur, mais celui-ci s'auto-effaçait après 8s (effet
  // "error" plus haut) sans qu'aucune requête ne soit rejouée : profiles/
  // likePairs/passPairs/blockPairs/profilePhotos restaient alors indéfiniment
  // à leur valeur initiale ([] / {}), indiscernables pour l'utilisateur d'un
  // compte réellement sans aucun match/like/candidat — jusqu'à un rechargement
  // complet de la page. Ce ref retient qu'un échec a eu lieu pour que l'effet
  // de reconnexion ci-dessous (déjà utilisé pour resyncSocialGraph) puisse
  // rejouer loadAll() en entier dès le retour de connectivité, au lieu du
  // resync partiel habituel.
  const loadAllFailedRef = useRef(false);
  // Cache par conversation (clé = match_key) des messages restés en échec
  // d'envoi ("_status: failed") — voir l'effet qui l'alimente plus bas et
  // refreshMessages() qui les réinjecte. Ces messages n'ont jamais atteint
  // la base (l'INSERT a échoué), donc rien ne permet de les retrouver au
  // rechargement de la conversation sans ce cache.
  const pendingFailedMessagesRef = useRef({});
  const [messageDraft, setMessageDraft] = useState("");
  const [replyingTo, setReplyingTo] = useState(null);
  const [reactionsByMessageId, setReactionsByMessageId] = useState({}); // { [messageId]: [{profile_id, emoji}] }
  const reactionsChannelRef = useRef(null);
  const [error, setError] = useState("");
  const [blockPairs, setBlockPairs] = useState([]); // [{from_id, to_id}] — blocages faits par moi
  const [reportTarget, setReportTarget] = useState(null); // profil en cours de signalement
  const [reportReason, setReportReason] = useState("");
  const [reportCategory, setReportCategory] = useState("");
  const [reportSending, setReportSending] = useState(false);
  const [reportSubmitted, setReportSubmitted] = useState(false);
  // Garde synchrone (même motif que publishingRef/postSubmittingRef/
  // commentSubmittingRef ailleurs dans l'app) : setReportSending (état React,
  // asynchrone) laisse une fenêtre où un double-clic rapide sur "Envoyer"
  // (ou un Entrée répété) déclenche submitReport() deux fois avant que le
  // bouton ne se désactive visuellement. Sans garde, ça insérait deux lignes
  // "reports" pour le même signalement — de simples doublons, mais qui
  // comptent double dans le seuil d'auto-signalement flag_profile_on_reports
  // (report_count >= 3, supabase-dating-2.sql), faussant la modération.
  const reportSendingRef = useRef(false);
  const [blockTarget, setBlockTarget] = useState(null); // profil en attente de confirmation de blocage
  const [unmatchTarget, setUnmatchTarget] = useState(null); // profil en attente de confirmation de suppression de match (remplace l'ancien window.confirm())
  const [successNotice, setSuccessNotice] = useState("");
  // Minuteur du bandeau de succès ci-dessus, voir showSuccessNotice().
  const successNoticeTimerRef = useRef(null);
  const [initialSocialTab, setInitialSocialTab] = useState(null); // onglet à ouvrir au premier montage de SocialShell (ex. retour de paiement Stripe)
  const [justSubscribed, setJustSubscribed] = useState(false); // vient de compléter un paiement Stripe Checkout — PremiumPage doit revérifier son statut (le webhook Stripe est asynchrone)
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [myLocation, setMyLocation] = useState(null);
  const [locationChecked, setLocationChecked] = useState(false);
  // Jeton anti-course pour toute écriture sur "myLocation" : l'effet de suivi
  // "last_in_canada_at" ci-dessous (silencieux, jusqu'à une fois par heure) et
  // les actions manuelles handleEnableLocation/handleDisableLocation/
  // handleUpdateLocationPref écrivent TOUTES via upsertMyLocation(), chacune
  // appelant ensuite setMyLocation(row) avec la réponse réseau reçue — sans
  // coordination entre elles (même famille de bug que chatLoadTokenRef/
  // usersRequestRef/feedbackRequestRef ailleurs dans l'app). Scénario concret :
  // l'effet déclenche son upsert périodique pendant que l'utilisateur clique
  // "Désactiver la localisation" dans Réglages ; si la réponse réseau de
  // l'upsert périodique (qui ne touche pourtant que last_in_canada_at côté
  // base) arrive APRÈS celle de la désactivation, elle réécrase localement
  // myLocation.location_enabled à `true` — alors que la base a bien
  // enregistré `false`. locationGateBlocked (plus bas) redeviendrait alors
  // faussement non bloquant côté client jusqu'au prochain rechargement,
  // malgré une localisation réellement désactivée en base.
  const myLocationWriteTokenRef = useRef(0);
  const [coverFile, setCoverFile] = useState(null);
  const [coverPreview, setCoverPreview] = useState("");
  const [coverRemoved, setCoverRemoved] = useState(false);
  const [otherTyping, setOtherTyping] = useState(false);
  const typingChannelRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const lastTypingSentRef = useRef(0);
  const messagesChannelRef = useRef(null);

  // Photos multiples — création de profil
  const [photoFiles, setPhotoFiles] = useState([]); // File[]
  const [photoPreviews, setPhotoPreviews] = useState([]); // dataURL[]
  // Vrai pendant la préparation (validation/réduction/aperçu) d'une sélection
  // de photos de profil : désactive les sélecteurs (pas de double sélection).
  const [photosPreparing, setPhotosPreparing] = useState(false);

  // Photos multiples — indexées par profil, pour l'affichage (discover, etc.)
  const [profilePhotos, setProfilePhotos] = useState({}); // { [profileId]: [{id, url, position}] }

  // Édition de profil existant
  const [editForm, setEditForm] = useState(null);
  const [existingPhotos, setExistingPhotos] = useState([]); // photos déjà enregistrées, en édition
  const [newPhotoFiles, setNewPhotoFiles] = useState([]);
  const [newPhotoPreviews, setNewPhotoPreviews] = useState([]);
  // File d'attente des écritures d'ordre des photos (persistPhotoOrder) — bug
  // identifié à l'audit : moveExistingPhoto()/setPrimaryPhoto() ne s'attendent
  // jamais entre elles (mise à jour locale optimiste immédiate), donc deux
  // clics rapprochés (flèche haut/bas, ou "définir comme principale" juste
  // après un déplacement) déclenchaient deux requêtes upsert("profile_photos")
  // en parallèle. Rien ne garantit que leurs réponses réseau arrivent dans
  // l'ordre où elles ont été envoyées : si la première (ordre désormais
  // obsolète) répond APRÈS la seconde, elle écrasait en base l'ordre le plus
  // récent — la grille affichée localement restait correcte, mais la base
  // divergeait silencieusement jusqu'au prochain rechargement complet, qui
  // ramenait alors l'ancien ordre. Chaîner chaque appel sur le précédent
  // garantit que les écritures atteignent la base dans le même ordre que les
  // clics qui les ont déclenchées.
  const photoOrderChainRef = useRef(Promise.resolve());
  const [savingProfile, setSavingProfile] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      // Voir lib/initialLoad.js (fetchInitialData) : le propre profil et les 500
      // profils partent en parallèle (leurs photos, par lots d'ids, juste après les
      // profils), le graphe social partant dès que l'id du profil courant est
      // connu — sans attendre les profils ni les photos. getSession() est relu là-
      // bas (plutôt que de fermer sur le state "session" du composant) car
      // loadAll a des deps [] pour rester une référence stable — fermer sur
      // "session" produirait un closure figé sur sa toute première valeur.
      const { authUserId, profRes, photoRes, ownRes, likeRes, passRes, blockRes, likerRes, blockedProfRes } = await fetchInitialData(supabase);
      if (profRes.error) throw profRes.error;
      if (photoRes.error) throw photoRes.error;
      if (ownRes.error) throw ownRes.error;
      ownProfilePrefetch.store(authUserId, ownRes);
      if (likeRes.error) throw likeRes.error;
      if (passRes.error) throw passRes.error;
      if (blockRes.error) throw blockRes.error;
      if (blockedProfRes.error) throw blockedProfRes.error;
      // get_my_likers() n'est PAS traité comme les tables ci-dessus (throw +
      // écran "Impossible de charger les données") : une RPC manquante ou en
      // erreur (ex. migration SQL pas encore appliquée en prod — voir
      // supabase-premium-admirers-reveal-fix.sql) ne doit jamais faire
      // échouer le chargement de tout le reste (profils, likes, passes,
      // blocages, photos) juste pour l'onglet "Qui m'a aimé". Dégradation
      // silencieuse : liste vide + compteur à 0, comme un compte sans
      // admirateur pour l'instant.
      if (likerRes.error) console.warn("get_my_likers indisponible :", likerRes.error);
      setProfiles(profRes.data || []);
      setLikePairs(likeRes.data || []);
      setPassPairs(passRes.data || []);
      setBlockPairs(blockRes.data || []);
      setLikerProfilesRaw((likerRes.error ? [] : likerRes.data?.likers) || []);
      setAdmirersCount((likerRes.error ? 0 : likerRes.data?.admirers_count) || 0);
      setBlockedProfilesRaw((blockedProfRes.data || []).map((r) => r.profile).filter(Boolean));
      const grouped = {};
      (photoRes.data || []).forEach((ph) => {
        if (!grouped[ph.profile_id]) grouped[ph.profile_id] = [];
        grouped[ph.profile_id].push(ph);
      });
      setProfilePhotos(grouped);
      loadAllFailedRef.current = false;
    } catch (e) {
      console.error(e);
      setError("Impossible de charger les données. Réessaie.");
      loadAllFailedRef.current = true;
    }
  }, []);

  // Resync CIBLÉ du graphe social après une reconnexion réseau (branché dans
  // l'effet [isOnline] plus bas, à côté du resync messages/notifications).
  //
  // Les canaux Realtime "likes-received" et "blocks-passes-own" (postgres_changes)
  // ne rejouent PAS les événements manqués pendant que le websocket était
  // coupé — Supabase ne garantit aucune livraison différée. Résultat avant ce
  // correctif : après une coupure, la notification new_like/new_match
  // s'affichait bien (le resync notifications existait déjà) mais l'état réel
  // (liste des matches/conversations, admirersCount, masquage des profils
  // bloqués, passes) ne se mettait à jour qu'après un rechargement complet.
  //
  // On rejoue donc UNIQUEMENT le lot likes/passes/blocages + get_my_likers()
  // via fetchSocialGraph() — jamais les ~500 profils / ~3200 photos de
  // loadAll() (trop lourd pour ce cas : écran de chargement plein écran).
  //
  // Ne déclenche VOLONTAIREMENT aucune modale de célébration (setMatchNotice) :
  // un match "rattrapé" au resync doit juste apparaître dans les listes /
  // compteurs. La modale reste réservée au canal Realtime en direct.
  const resyncSocialGraph = useCallback(async (isAlive = () => true) => {
    const myProfileId = currentUserRef.current?.id;
    if (!myProfileId) return;
    try {
      const { likeRes, passRes, blockRes, likerRes, blockedProfRes } = await fetchSocialGraph(myProfileId);
      if (!isAlive()) return;
      // Échec réseau d'une des tables : on ne touche à rien plutôt que
      // d'écraser un état partiellement correct avec du vide.
      if (likeRes.error || passRes.error || blockRes.error || blockedProfRes.error) {
        console.warn("resyncSocialGraph : rejeu partiel ignoré", {
          like: likeRes.error, pass: passRes.error, block: blockRes.error, blocked: blockedProfRes.error,
        });
        return;
      }
      setLikePairs(likeRes.data || []);
      setPassPairs(passRes.data || []);
      setBlockPairs(blockRes.data || []);
      setBlockedProfilesRaw((blockedProfRes.data || []).map((r) => r.profile).filter(Boolean));
      // Même dégradation silencieuse que loadAll() si la RPC est indisponible :
      // on garde alors la valeur courante plutôt que de remettre à 0.
      if (likerRes.error) {
        console.warn("resyncSocialGraph : get_my_likers indisponible", likerRes.error);
      } else {
        setLikerProfilesRaw(likerRes.data?.likers || []);
        setAdmirersCount(likerRes.data?.admirers_count || 0);
      }
    } catch (e) {
      console.warn("resyncSocialGraph :", e);
    }
  }, []);

  // Suivre l'état de connexion
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(""), 8000);
    return () => clearTimeout(timer);
  }, [error]);

  // Affiche le bandeau de succès pendant durationMs puis l'efface. Annule
  // d'abord tout minuteur laissé par un appel précédent : avant ce correctif,
  // chaque site d'appel posait son propre setTimeout indépendant (comme pour
  // "error" ci-dessus, mais sans le nettoyage via useEffect) — si un second
  // bandeau s'affichait pendant que le minuteur du premier était encore en
  // vol (ex. retour de paiement Stripe suivi de près par un blocage), ce
  // minuteur obsolète effaçait le second message bien avant la durée prévue
  // pour lui, indépendamment de son propre contenu.
  function showSuccessNotice(text, durationMs) {
    if (successNoticeTimerRef.current) clearTimeout(successNoticeTimerRef.current);
    setSuccessNotice(text);
    successNoticeTimerRef.current = setTimeout(() => {
      setSuccessNotice("");
      successNoticeTimerRef.current = null;
    }, durationMs);
  }

  // Détecte le retour d'un lien de confirmation d'email ou d'un lien mort
  // (Phase 7.5). Pas de routeur dans ce projet : le seul canal disponible
  // est l'URL elle-même. "verified=1" (ajouté via emailRedirectTo dans
  // Auth.jsx) reste dans le query string ; le token Supabase arrive
  // séparément en #hash. Un lien mort (expiré/invalide) fait que Supabase
  // ajoute #error=...&error_code=... au lieu d'établir une session.
  const pendingVerifiedRef = useRef(false);
  const [justVerified, setJustVerified] = useState(false);
  const [authLinkError, setAuthLinkError] = useState(null);
  // Bug corrigé (audit rafraîchissement de session) : quand Supabase émet
  // SIGNED_OUT de sa propre initiative (jeton de rafraîchissement révoqué à
  // distance après un changement de mot de passe sur un autre appareil —
  // signOut({scope:"others"}) — ou rafraîchissement impossible après une
  // coupure réseau prolongée), l'app retombait sur "auth" sans que
  // showAuthForm (plus bas) ne devienne vrai : le pathname reste "/" pendant
  // toute l'utilisation de l'app (aucune route interne ne le change), donc
  // sans ce drapeau la personne se retrouvait sur la page vitrine (marketing,
  // boutons "Se connecter"/"S'inscrire") sans AUCUNE explication, devait
  // deviner qu'il fallait cliquer "Se connecter", et perdait au passage tout
  // ce qu'elle était en train de taper (message, formulaire d'événement...)
  // sans le moindre avertissement. sessionExpired force l'affichage direct
  // du formulaire de connexion avec un message clair.
  const [sessionExpired, setSessionExpired] = useState(false);

  // ---------- App native uniquement : liens profonds et jetons push ----------
  // (no-op complet sur le web — voir hooks/useNativeLinks.js, useNativePushSync.js).
  // Destination en attente (clic sur une notification, lien App Links/Universal
  // Links) : consommée par SocialShell dès qu'il est monté — donc aussi après la
  // connexion si l'app a été ouverte déconnectée. Périmée au bout de 10 minutes
  // (voir SocialShell) pour qu'elle ne s'ouvre pas des heures plus tard.
  const [pendingDeepLink, setPendingDeepLink] = useState(null);
  const deepLinkSeqRef = useRef(0);
  useNativeBack(); // bouton Retour d'Android (no-op sur le web) — voir lib/nativeBack.js
  useNativeLinks({
    onEntityLink: (dest) => setPendingDeepLink({ ...dest, at: Date.now(), seq: ++deepLinkSeqRef.current }),
    onAuthLink: (link) => {
      // Lien reçu par e-mail ouvert DANS l'app. Les jetons du lien de
      // récupération ne sont ni journalisés ni stockés : ils ne servent qu'à
      // l'appel setSession ci-dessous (même résultat que la détection
      // automatique de supabase-js sur le web).
      if (link.type === "recovery") {
        supabase.auth.setSession({ access_token: link.accessToken, refresh_token: link.refreshToken })
          .then(({ error: recoveryError }) => {
            if (recoveryError) { setAuthLinkError("invalid_link"); return; }
            setView("update-password");
          })
          .catch(() => setAuthLinkError("invalid_link"));
      } else if (link.type === "verified") {
        if (!sessionRef.current?.user) { setJustVerified(true); navigate("/connexion"); }
      } else if (link.type === "error") {
        if (!sessionRef.current?.user) setAuthLinkError(link.code);
      }
    },
  });
  useNativePushSync(session?.user?.id);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash;
    const verifiedFlag = params.get("verified") === "1";
    // Retour de Stripe Checkout (success_url/cancel_url — voir
    // create-checkout-session/index.ts) : aucun routeur ici, donc c'est le
    // seul endroit qui peut détecter ce retour. Avant ce correctif, ce
    // paramètre n'était lu nulle part : l'utilisateur revenait sur l'app
    // sans confirmation ni redirection vers l'onglet Premium.
    const premiumFlag = params.get("premium"); // "success" | "cancelled"
    let linkErrorCode = null;
    if (hash && hash.includes("error=")) {
      linkErrorCode = new URLSearchParams(hash.replace(/^#/, "")).get("error_code");
    }
    // Seulement si le lien apporte vraiment une session : un lien mort ou rouvert
    // (sans jeton) ne doit ni déconnecter un compte déjà connecté, ni annuler la
    // prochaine connexion.
    if (verifiedFlag && hash.includes("access_token=")) pendingVerifiedRef.current = true;
    if (linkErrorCode) setAuthLinkError(linkErrorCode);
    if (premiumFlag === "success") {
      setInitialSocialTab("premium");
      setJustSubscribed(true);
      showSuccessNotice("Paiement reçu ! Activation de Premium en cours (quelques secondes).", 6000);
    } else if (premiumFlag === "cancelled") {
      setInitialSocialTab("premium");
      showSuccessNotice("Paiement annulé, aucun montant n'a été prélevé.", 5000);
    }
    if (verifiedFlag || linkErrorCode || premiumFlag) {
      window.history.replaceState({}, "", window.location.pathname);
    }

    // Bug corrigé : cet appel manuel à getSession() faisait doublon avec
    // l'évènement "INITIAL_SESSION" que supabase-js émet TOUJOURS de
    // lui-même juste après l'abonnement à onAuthStateChange ci-dessous (une
    // fois this.initializePromise résolu — comportement garanti par
    // GoTrueClient, pas une coïncidence). Les deux relisent le stockage
    // local séparément (__loadSession() ne met rien en cache mémoire) et
    // produisent donc deux objets session distincts en mémoire pour les
    // mêmes données — deux références différentes que React ne peut pas
    // dédupliquer. Résultat : à CHAQUE ouverture de l'app (pas seulement
    // après ~1h comme le bug TOKEN_REFRESHED ci-dessous), l'effet
    // [session, loadAll] plus bas se déclenchait deux fois de suite et
    // lançait deux loadAll() concurrents — jusqu'à 500 profils + 3200
    // photos + likes/passes/blocks chargés EN DOUBLE à chaque connexion,
    // sans aucun garde anti-course entre les deux appels. Laisser
    // onAuthStateChange seul gérer la session initiale via son évènement
    // "INITIAL_SESSION" (déjà traité par le bloc par défaut plus bas, qui
    // met sessionRef à jour et appelle setSession) suffit et supprime le
    // doublon.
    let closingVerifiedSession = false;
    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      // Ne JAMAIS laisser une confirmation d'email connecter automatiquement
      // l'utilisateur : Supabase établit réellement une session (preuve que
      // le lien était valide), mais on la referme aussitôt et on affiche
      // "email vérifié, entre ton mot de passe" à la place.
      // supabase-js émet INITIAL_SESSION (avec la session) AVANT SIGNED_IN : les
      // deux doivent être retenus. N'intercepter que SIGNED_IN laissait charger
      // le profil pendant la déconnexion : chargement sans fin après le clic sur
      // « Confirmer mon adresse e-mail ».
      if (pendingVerifiedRef.current) {
        if (newSession?.user) {
          if (!closingVerifiedSession) {
            closingVerifiedSession = true;
            // signOut() peut réellement échouer (aléa réseau, voir
            // handleSignOut) : aucun SIGNED_OUT n'arrive alors, il faut quand
            // même sortir de l'attente et afficher « Email vérifié ».
            supabase.auth.signOut().catch((e) => console.error(e)).finally(() => {
              pendingVerifiedRef.current = false;
              setSession((current) => (current === undefined ? null : current));
              setJustVerified(true);
              navigate("/connexion");
            });
          }
          return;
        }
        if (event === "INITIAL_SESSION") pendingVerifiedRef.current = false; // jeton refusé
      }
      // Bug corrigé : Supabase émet divers évènements sans aucune action de
      // l'utilisateur, pour le même compte déjà connu. TOKEN_REFRESHED
      // renouvelle le jeton en arrière-plan (~1h de durée de vie par
      // défaut). Et surtout, la reprise de visibilité de l'onglet
      // (changement d'onglet, verrouillage d'écran) déclenche en interne
      // GoTrueClient#_onVisibilityChanged -> #_recoverAndRefresh, qui —
      // quand le jeton n'est pas encore dans sa marge d'expiration —
      // ré-émet SIGNED_IN avec la MÊME session inchangée (voir
      // node_modules/@supabase/auth-js GoTrueClient.js, branche vers
      // "await this._notifyAllSubscribers('SIGNED_IN', currentSession)" en
      // fin de _recoverAndRefresh). setSession(newSession) alimente l'effet
      // [session, loadAll] plus bas, qui rechargerait ENTIÈREMENT l'app
      // (loadAll : jusqu'à 500 profils + 3200 photos + likes/passes/
      // blocks...) et forcerait setView("checking-profile") — un écran de
      // chargement plein écran qui remplacerait toute l'app en cours
      // d'utilisation (message en train d'être tapé, upload en cours,
      // modale ouverte...) pour retomber ensuite sur l'onglet Feed par
      // défaut. Un évènement silencieux pour le même utilisateur ne doit
      // jamais déclencher ça, quel que soit son nom : le client Supabase
      // gère déjà en interne le jeton pour toutes les requêtes, donc on
      // ignore l'évènement ici (tout en gardant sessionRef à jour, au cas
      // où un vrai changement d'utilisateur suit). PASSWORD_RECOVERY est
      // volontairement exclu de ce garde-fou : il doit toujours être traité
      // plus bas pour basculer la vue, même s'il vise le compte déjà
      // connecté.
      if (event !== "PASSWORD_RECOVERY" && newSession?.user?.id && newSession.user.id === sessionRef.current?.user?.id) {
        sessionRef.current = newSession;
        return;
      }
      // Bug corrigé (audit rafraîchissement de session) : voir la déclaration
      // de sessionExpired plus haut. On ne déclenche le message que pour un
      // VRAI décrochage involontaire — un compte réellement connecté
      // (sessionRef.current avait un user) qui se retrouve SIGNED_OUT sans
      // être passé par handleSignOut (manualSignOutRef). Sans le test sur
      // manualSignOutRef, un clic normal sur "Déconnexion" afficherait aussi
      // "ta session a expiré" alors que c'est une déconnexion volontaire.
      if (event === "SIGNED_OUT") {
        if (!manualSignOutRef.current && sessionRef.current?.user?.id) {
          setSessionExpired(true);
        }
        manualSignOutRef.current = false;
      } else if (newSession?.user?.id) {
        // Une vraie (re)connexion réussie efface un éventuel message
        // "session expirée" laissé par un décrochage précédent.
        setSessionExpired(false);
      }
      sessionRef.current = newSession;
      setSession(newSession);
      // Lien "mot de passe oublié" cliqué depuis l'email : Supabase authentifie
      // la session de récupération et émet cet événement.
      if (event === "PASSWORD_RECOVERY") setView("update-password");
    });
    return () => listener.subscription.unsubscribe();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- abonnement unique au montage

  // Système de mise à jour (voir src/lib/version.js, public/app-version.json)
  // — au démarrage, périodiquement (toutes les 30 min, jamais plus agressif
  // pour ne pas multiplier les requêtes), et quand l'utilisateur revient sur
  // l'onglet après l'avoir quitté. N'exige pas de session : une mise à jour
  // obligatoire doit pouvoir bloquer même l'écran de connexion.
  const [updateState, setUpdateState] = useState({ mandatory: false, recommended: false, info: null });
  useEffect(() => {
    let cancelled = false;
    const runCheck = async () => {
      const result = await checkForUpdate();
      if (cancelled || !result.ok) return;
      const recommended = result.recommended && !wasRecentlyDismissed(result.info.latestVersion);
      setUpdateState({ mandatory: result.mandatory, recommended, info: result.info });
    };
    runCheck();
    const interval = setInterval(runCheck, CHECK_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") runCheck(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const handleUpdateReload = () => window.location.reload();
  const handleUpdateDismiss = () => {
    if (updateState.info) dismissUpdate(updateState.info.latestVersion);
    setUpdateState((s) => ({ ...s, recommended: false }));
  };

  // Présence en ligne : heartbeat léger. Si les colonnes presence/last_seen
  // n'existent pas encore en base, l'interface continue simplement à fonctionner.
  // Respecte le paramètre de confidentialité "Statut en ligne visible" :
  // si désactivé, on écrit is_online=false une fois puis on arrête d'émettre.
  useEffect(() => {
    if (!session?.user?.id) return;
    let alive = true;

    if (currentUser && currentUser.show_online_status === false) {
      (async () => {
        try {
          await supabase.from("profiles").update({
            is_online: false,
            last_seen: new Date().toISOString(),
          }).eq("user_id", session.user.id);
        } catch (_) {}
      })();
      return;
    }

    const heartbeat = async () => {
      const now = new Date().toISOString();
      try {
        const { error: heartbeatError } = await supabase.from("profiles").update({
          is_online: true,
          last_seen: now
        }).eq("user_id", session.user.id);
        if (heartbeatError) console.error("heartbeat error:", heartbeatError.message, "| code:", heartbeatError.code, "| details:", heartbeatError.details, "| hint:", heartbeatError.hint);
      } catch (_) {}
    };

    // startPresence (lib/presenceHeartbeat.js) : sur le web, heartbeat immédiat,
    // tick périodique filtré par la visibilité de l'onglet (sans ça, ce minuteur
    // réécrivait is_online=true toutes les 30s même en arrière-plan, annulant le
    // is_online=false posé par "visibilitychange" dès le tick suivant) et
    // is_online=false au passage en arrière-plan. Dans l'app native, c'est
    // appStateChange (@capacitor/app) qui pilote : minuteur relancé au premier
    // plan, arrêté en arrière-plan.
    const goOffline = async () => {
      try {
        await supabase.from("profiles").update({
          is_online: false,
          last_seen: new Date().toISOString()
        }).eq("user_id", session.user.id);
      } catch (_) {}
    };
    const stopPresence = startPresence({ heartbeat, goOffline, native: isNative(), onAppStateChange });
    return () => {
      alive = false;
      stopPresence();
    };
  }, [session?.user?.id, currentUser?.show_online_status]);

  // Statut en ligne des AUTRES profils (bug corrigé à l'audit — staleness) :
  // is_online/last_seen ne sont chargés qu'une fois par loadAll() et
  // n'existent dans aucun canal postgres_changes sur "profiles" ici — le
  // heartbeat ci-dessus n'écrit QUE notre propre présence, il ne rafraîchit
  // jamais celle des autres. Le point "En ligne"/dernière connexion affiché
  // sur une carte Discover (candidates, via `profiles`) ou dans l'en-tête
  // d'une conversation (matches, via `likerProfilesRaw`) restait donc figé à
  // l'instant du chargement initial après une longue absence de l'onglet —
  // la personne pouvait s'être connectée ou déconnectée entre-temps sans que
  // rien ne le reflète avant un rechargement complet de la page. Au retour
  // de focus, on rafraîchit donc ces seules colonnes pour les profils déjà
  // en cache (léger : pas de re-fetch complet des lignes).
  useEffect(() => {
    if (!session?.user?.id) return;
    const refreshPeersPresence = async () => {
      const ids = new Set([
        ...profilesRef.current.map((p) => p.id),
        ...likerProfilesRawRef.current.map((p) => p.id),
      ]);
      ids.delete(currentUser?.id);
      if (ids.size === 0) return;
      // banned_at/suspended_until inclus (bug corrigé à l'audit — voir
      // ConversationPane.jsx/MessagesTab.jsx) : sans ça, ces deux colonnes
      // ne se rafraîchissaient jamais après le chargement initial — un
      // compte banni/suspendu APRÈS l'ouverture de l'app continuait
      // d'afficher un statut "En ligne"/"Vu il y a X" normal à ses
      // interlocuteurs jusqu'à un rechargement complet de la page.
      // Audit performance (6 oct. 2026) : `.in("id", [~500 uuids])` tenait dans
      // l'URL du GET (~19 ko) — au-delà de la limite d'URL de la passerelle
      // (8-16 ko), la requête était refusée, l'erreur ignorée juste en dessous
      // (`if (error ...) return`) et la présence des autres ne se rafraîchissait
      // JAMAIS dès ~220 profils en cache, soit dès le lancement. Découpé en
      // lots de 100 ids (~3,7 ko), envoyés en parallèle ; un lot en erreur
      // n'empêche pas de fusionner les autres.
      const results = await Promise.all(
        chunk(Array.from(ids), 100).map((lot) =>
          supabase
            .from("profiles")
            .select("id, is_online, last_seen, show_online_status, banned_at, suspended_until")
            .in("id", lot)
        )
      );
      const data = results.flatMap((r) => (r && !r.error && r.data ? r.data : []));
      if (data.length === 0) return;
      const byId = new Map(data.map((r) => [r.id, r]));
      const merge = (p) => {
        const fresh = byId.get(p.id);
        return fresh ? { ...p, ...fresh } : p;
      };
      setProfiles((ps) => ps.map(merge));
      setLikerProfilesRaw((ps) => ps.map(merge));
    };
    // Au plus un rafraîchissement par minute : un utilisateur qui jongle entre
    // deux onglets/applications déclenchait sinon 1 à 5 requêtes (jusqu'à 500
    // profils renvoyés) à CHAQUE retour de focus, pour une information
    // (point "En ligne") dont la fenêtre de validité est de 10 minutes
    // (ONLINE_STALE_MS, lib/presence.js).
    let lastRefreshAt = 0;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastRefreshAt < PEERS_PRESENCE_MIN_INTERVAL_MS) return;
      lastRefreshAt = now;
      refreshPeersPresence();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [session?.user?.id, currentUser?.id]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    likePairsRef.current = likePairs;
  }, [likePairs]);

  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);

  useEffect(() => {
    likerProfilesRawRef.current = likerProfilesRaw;
  }, [likerProfilesRaw]);

  useEffect(() => {
    blockPairsRef.current = blockPairs;
  }, [blockPairs]);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  useEffect(() => {
    activeMatchRef.current = activeMatch;
  }, [activeMatch]);

  // Bug corrigé à l'audit : un message resté "failed" (échec d'envoi, bouton
  // "Réessayer" affiché — voir ConversationPane.jsx) disparaissait
  // définitivement dès qu'on quittait la conversation (retour à la liste,
  // ouverture d'une autre conversation) — "messages" est un state unique
  // remplacé en bloc par refreshMessages() à chaque conversation ouverte, et
  // ce message n'a jamais atteint la base puisque son INSERT a justement
  // échoué : rien ne permettait de le retrouver au retour sur cette
  // conversation. Le texte tapé (ou la photo/vidéo choisie) par l'utilisateur
  // s'évaporait donc sans aucun avertissement au moindre changement d'écran,
  // alors qu'il restait visible avec un bouton "Réessayer" tant qu'on restait
  // sur place. On le met ici en cache, par conversation (match_key), pour le
  // réinjecter automatiquement si cette même conversation est rouverte (voir
  // refreshMessages plus bas).
  useEffect(() => {
    if (!currentUser || !activeMatch) return;
    // Bug corrigé (audit retrySend) : la clé utilisée ici était recalculée
    // depuis "activeMatch", pas depuis "messages" lui-même. Entre le moment
    // où on ouvre une AUTRE conversation (setActiveMatch bascule tout de
    // suite) et celui où refreshMessages() a fini de charger ses messages
    // (requête réseau, donc un ou plusieurs rendus plus tard), cet effet
    // s'exécutait au moins une fois avec activeMatch = nouvelle conversation
    // mais messages = ANCIENS messages (encore ceux de la conversation
    // quittée). Si cette dernière avait un message en échec, il se
    // retrouvait recopié sous la clé de la nouvelle conversation —
    // corrompant son cache et le faisant apparaître, avec son bouton
    // "Réessayer", dans la MAUVAISE conversation (et un "Réessayer" cliqué
    // là l'aurait renvoyé dans cette mauvaise conversation, via
    // sendMessageText/sendMediaMessage qui s'appuient sur activeMatch).
    // On déduit donc la conversation propriétaire du propre match_key des
    // messages en échec plutôt que de l'état de navigation courant, qui peut
    // être transitoirement désynchronisé de "messages".
    const failed = messages.filter((m) => m._status === "failed");
    const ownerKey = failed[0]?.match_key || matchKey(currentUser.id, activeMatch.id);
    if (failed.length > 0) {
      pendingFailedMessagesRef.current[ownerKey] = failed;
    } else {
      delete pendingFailedMessagesRef.current[ownerKey];
    }
  }, [messages, activeMatch, currentUser]);

  // Déconnexion automatique par inactivité : retirée définitivement sur
  // demande explicite (les sessions ne doivent plus jamais expirer par
  // simple inactivité).

  // Une fois connecté, charger les données et retrouver (ou non) son propre profil
  useEffect(() => {
    if (session === undefined) return; // vérification en cours
    if (session === null) {
      setView("auth");
      setCurrentUser(null);
      return;
    }
    if (PUBLIC_ONLY_PATHS.has(window.location.pathname)) navigate("/");
    // Session perdue pendant le chargement : son résultat ne doit plus remplacer
    // l'écran de connexion par une attente sans fin.
    let stale = false;
    loadAll().then(() => {
      if (stale) return;
      // Bug : la session de récupération de mot de passe (événement
      // PASSWORD_RECOVERY, voir plus haut) est une session Supabase valide
      // comme une autre — elle déclenche donc aussi cet effet. Sans cette
      // garde, loadAll() se terminait après le setView("update-password")
      // du listener onAuthStateChange et écrasait la vue : l'utilisateur
      // qui cliquait sur le lien "mot de passe oublié" reçu par email se
      // retrouvait directement connecté dans l'app, sans jamais passer par
      // l'écran de saisie du nouveau mot de passe. UpdatePasswordScreen
      // repasse lui-même à "checking-profile" une fois le mot de passe mis
      // à jour (onDone).
      setView((v) => (v === "update-password" ? v : "checking-profile"));
    });
    return () => { stale = true; };
  }, [session, loadAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // Délai de « Supprimer pour tout le monde » (app_config.message_delete_window_minutes, SQL-27) :
  // lu une fois par session pour n'afficher l'option que pendant le délai. Ne lève jamais ; le défaut
  // de 15 minutes s'applique tant que la colonne n'existe pas. Le serveur reste l'autorité.
  useEffect(() => {
    if (!currentUser?.id) return;
    loadMessageDeleteWindow(supabase);
  }, [currentUser?.id]);

  // La demande de localisation ne se fait plus qu'une fois, pendant
  // l'inscription (voir Auth.jsx) — plus de popup à chaque lancement (item 2
  // des specs navigation/auth, révisé). Ici on charge la ligne existante et,
  // si Auth.jsx a laissé des coordonnées en attente (compte tout juste créé,
  // pas encore de session au moment où la permission a été accordée), on les
  // persiste dès qu'on a un currentUser.id.
  useEffect(() => {
    if (!currentUser?.id) return;
    fetchMyLocation().then(async (row) => {
      if (!row) {
        try {
          // localStorage (voir Auth.jsx) : partagé entre onglets du même
          // navigateur, contrairement à sessionStorage — nécessaire car le
          // lien de confirmation par email s'ouvre typiquement dans un
          // nouvel onglet, différent de celui où le formulaire d'inscription
          // a été rempli. Expire après 24h pour ne jamais réutiliser une
          // position obsolète laissée par une inscription abandonnée.
          const pending = localStorage.getItem("bb-pending-location");
          if (pending) {
            const { latitude, longitude, savedAt } = JSON.parse(pending);
            if (typeof latitude === "number" && typeof longitude === "number" && Date.now() - (savedAt || 0) < 24 * 60 * 60 * 1000) {
              row = await upsertMyLocation({ location_enabled: true, latitude_approx: latitude, longitude_approx: longitude });
            }
          }
        } catch (_) {}
        finally {
          localStorage.removeItem("bb-pending-location");
        }
      }
      setMyLocation(row);
      setLocationChecked(true);
    }).catch((e) => { console.error(e); setLocationChecked(true); });
  }, [currentUser?.id]);

  // Garde-fou d'accès bêta (item 2 des specs navigation/auth) : la
  // localisation reste une condition d'accès continue, pas seulement à
  // l'inscription. On surveille l'état de la permission navigateur en
  // continu (onchange, quand disponible) plutôt qu'à chaque lancement
  // uniquement, pour restaurer l'accès automatiquement dès la réactivation.
  const [geoPermissionState, setGeoPermissionState] = useState(null);
  useEffect(() => {
    // En natif, navigator.permissions.query est incomplet dans la WebView : voir
    // l'effet natif juste en dessous (état lu auprès du plugin de géolocalisation).
    if (!currentUser?.id || isNative() || !navigator.permissions?.query) return;
    let status;
    let cancelled = false;
    navigator.permissions.query({ name: "geolocation" }).then((s) => {
      if (cancelled) return;
      status = s;
      setGeoPermissionState(s.state);
      s.onchange = () => setGeoPermissionState(s.state);
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (status) status.onchange = null;
    };
  }, [currentUser?.id]);

  // App native : même état (granted/prompt/denied) lu auprès du plugin, relu à chaque
  // retour au premier plan (l'utilisateur change la permission dans les réglages du
  // téléphone puis revient : aucun événement « onchange » n'existe côté natif).
  // No-op complet sur le web.
  useEffect(() => {
    if (!currentUser?.id || !isNative()) return undefined;
    let cancelled = false;
    let stop = () => {};
    const refresh = async () => {
      const state = await checkNativeLocationPermission();
      if (!cancelled && state) setGeoPermissionState(state);
    };
    refresh();
    onAppStateChange(({ isActive }) => { if (isActive) refresh(); }).then((remove) => {
      if (cancelled) remove(); else stop = remove;
    });
    return () => { cancelled = true; stop(); };
  }, [currentUser?.id]);

  const [locationGateRetrying, setLocationGateRetrying] = useState(false);
  const [locationGateError, setLocationGateError] = useState(null);
  const locationGateBlocked =
    !!currentUser && locationChecked &&
    (geoPermissionState === "denied" || myLocation?.location_enabled === false);

  // Restriction géographique du module Rencontres au Canada (Baobab 3.0,
  // prompt-geolocalisation-et-ouverture-baobab.md, Partie A) — distincte du
  // garde-fou d'accès bêta ci-dessus (qui exige seulement une position, pas
  // une position canadienne). À chaque position confirmée au Canada, on
  // avance last_in_canada_at ; un compte déjà établi qui voyage
  // temporairement hors Canada garde l'accès pendant TRAVEL_GRACE_PERIOD_MS
  // plutôt que de le perdre au premier déplacement (voir canadaGate.js).
  const inCanada = myLocation
    ? isLikelyInCanada(myLocation.latitude_approx, myLocation.longitude_approx)
    : null;
  useEffect(() => {
    if (!currentUser?.id || inCanada !== true || !myLocation) return;
    const last = myLocation.last_in_canada_at ? new Date(myLocation.last_in_canada_at).getTime() : 0;
    if (Date.now() - last < 60 * 60 * 1000) return; // déjà à jour depuis moins d'une heure, évite un upsert à chaque rendu
    const token = ++myLocationWriteTokenRef.current;
    upsertMyLocation({ last_in_canada_at: new Date().toISOString() })
      .then((row) => { if (myLocationWriteTokenRef.current === token) setMyLocation(row); })
      .catch((e) => console.error(e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, inCanada, myLocation?.last_in_canada_at]);

  const discoverGateBlocked = Boolean(
    currentUser && myLocation && inCanada === false &&
    (!myLocation.last_in_canada_at || Date.now() - new Date(myLocation.last_in_canada_at).getTime() > TRAVEL_GRACE_PERIOD_MS)
  );

  // Auparavant, ce bouton se contentait de relire navigator.permissions.query()
  // (un état parfois en cache, qui ne se met pas forcément à jour tant qu'une
  // vraie tentative de géolocalisation n'a pas été faite) et avalait toute
  // erreur en silence — le bouton semblait "ne rien faire" quand la
  // permission était encore refusée. Il déclenche maintenant une vraie
  // demande (getCurrentPositionSafe, même chemin que l'activation initiale)
  // et affiche clairement le résultat, succès ou échec.
  async function handleRetryLocationGate() {
    setLocationGateRetrying(true);
    setLocationGateError(null);
    try {
      const result = await getCurrentPositionSafe();
      if (isNative()) {
        const state = await checkNativeLocationPermission();
        if (state) setGeoPermissionState(state);
      } else if (navigator.permissions?.query) {
        const status = await navigator.permissions.query({ name: "geolocation" });
        setGeoPermissionState(status.state);
      }
      if (result.ok) {
        await handleEnableLocation(result.latitude, result.longitude);
      } else if (result.code === "PERMISSION_DENIED") {
        // Le message générique de geolocation.js ("tu peux l'activer plus
        // tard") est pensé pour un contexte facultatif — trompeur ici où
        // l'accès reste bloqué tant que ce n'est pas réglé.
        setLocationGateError(isNative()
          ? `Toujours refusée. Ouvre les réglages de ton téléphone (${locationSettingsPath()}), autorise la position, puis reviens ici et réessaie.`
          : "Toujours refusée par ton navigateur ou ton appareil. Vérifie les réglages de localisation du site dans ton navigateur (souvent une icône près de la barre d'adresse), puis réessaie.");
      } else {
        setLocationGateError(result.message);
      }
    } catch (_) {
      setLocationGateError(LOCATION_ERROR_MESSAGES.UNKNOWN);
    } finally {
      setLocationGateRetrying(false);
    }
  }

  // Rôle plateforme (moderator/admin/super_admin) — table dédiée
  // platform_roles, RLS restreinte à sa propre ligne. N'affiche jamais
  // rien de plus qu'un bouton "Admin" conditionnel : la protection réelle
  // vit dans les RPC admin_* (vérification côté base à chaque appel).
  // Bug corrigé (même anti-pattern que usePremiumStatus.js, voir e7a7cdd) :
  // un échec réseau de cette requête (coupure, panne Supabase ponctuelle)
  // retombait sur `setMyPlatformRole(null)`, exactement comme "confirmé :
  // aucun rôle". Un·e admin/modérateur·rice dont la vérification échouait
  // au mauvais moment perdait donc silencieusement l'accès au bouton
  // "Baobab Admin" (ProfileMenu) et à l'onglet admin pour toute la session,
  // sans jamais voir d'erreur ni de nouvelle tentative. On ne touche plus
  // à `myPlatformRole` en cas d'échec (on garde le dernier rôle connu) et
  // on retente automatiquement au retour de la connectivité (isOnline).
  const [myPlatformRole, setMyPlatformRole] = useState(null);
  useEffect(() => {
    if (!currentUser?.id) { setMyPlatformRole(null); return; }
    if (!isOnline) return;
    let alive = true;
    supabase.from("platform_roles").select("role").eq("profile_id", currentUser.id).maybeSingle()
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) {
          console.error(error.message, error.code, error.details, error.hint);
          return;
        }
        setMyPlatformRole(data?.role || null);
      })
      .catch((e) => console.error(e?.message || e));
    return () => { alive = false; };
  }, [currentUser?.id, isOnline]);

  // Applique le profil retrouvé (banni/suspendu/onboarding/feed) — factorisé
  // pour être appelé aussi bien depuis le cache local que depuis le filet de
  // secours réseau ci-dessous.
  function applyOwnProfile(own) {
    setCurrentUser(own);
    // Suspension/bannissement réellement appliqués ici (pas seulement un
    // bouton caché côté UI) — un compte banni ou suspendu n'atteint
    // jamais l'application, quelle que soit la façon dont il y accède.
    if (own.banned_at) {
      setView("banned");
    } else if (own.suspended_until && new Date(own.suspended_until) > new Date()) {
      setView("suspended");
    } else if (!own.onboarding_completed_at) {
      setView("onboarding");
    } else {
      setView("feed");
    }
  }

  useEffect(() => {
    if (view !== "checking-profile") return;
    if (!session) return;
    // Bug corrigé à l'audit : ce "chemin rapide" retrouvait auparavant son
    // propre profil via `profiles.find(...)` — le cache "profiles" (loadAll,
    // voir OTHER_PROFILE_COLUMNS) ne contient QUE les colonnes utiles à un
    // profil D'UN AUTRE UTILISATEUR (Découverte). Continuer à s'en servir ici
    // aurait initialisé currentUser (son PROPRE profil) avec des colonnes
    // manquantes — notification_preferences, pref_*, onboarding_step,
    // usage_goals, etc. — pour quiconque figure parmi ces 500 profils
    // (comptes les plus anciens), à CHAQUE connexion/rechargement, avec un
    // risque concret d'écraser en base ses vraies préférences déjà
    // enregistrées (voir handleToggleNotificationPref, qui fusionne sur
    // l'état actuel de currentUser.notification_preferences). On charge donc
    // systématiquement son propre profil via une requête dédiée select("*")
    // — même requête que l'ancien "filet de secours" ci-dessous (comptes
    // créés après le plafond de 500), désormais le seul chemin, garantissant
    // TOUJOURS le profil complet quel que soit le rang d'ancienneté du
    // compte.
    let alive = true;
    // Propre profil déjà chargé par loadAll() (lib/initialLoad.js) : réutilisé
    // une seule fois, pour le même compte et s'il est récent ; sinon (retry
    // après erreur, retour depuis l'écran de mot de passe, résultat périmé),
    // requête dédiée comme avant.
    const prefetched = ownProfilePrefetch.take(session.user.id);
    const ownProfileQuery = prefetched
      ? Promise.resolve(prefetched)
      : readOwnProfile(supabase, session.user.id);
    ownProfileQuery.then(({ data, error }) => {
      if (!alive) return;
      if (error) {
        // Échec de la requête (réseau, panne ponctuelle) — distinct d'un
        // "vraiment aucun profil" : on ne touche pas à currentUser et on
        // n'envoie surtout pas un membre existant vers l'onboarding. Voir
        // le commentaire sur profileLoadError ci-dessus.
        console.error(error.message, error.code, error.details, error.hint);
        // Message réseau lisible plutôt que « TypeError: Failed to fetch » brut.
        setProfileLoadError(isNetworkFailure(error) ? networkFailureMessage() : error.message || "Erreur réseau.");
        setView("profile-load-error");
        return;
      }
      setProfileLoadError(null);
      if (data) {
        applyOwnProfile(data);
      } else {
        setCurrentUser(null);
        setView("onboarding");
      }
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, session]);

  function handleRetryProfileLoad() {
    setProfileLoadError(null);
    setView("checking-profile");
  }

  // Audit réseau (6 oct. 2026) : l'écran « Impossible de charger ton profil »
  // (lancement de l'app sans réseau, métro...) restait affiché après le retour
  // de la connexion tant que la personne ne tapait pas « Réessayer ». On
  // relance automatiquement, uniquement sur une vraie transition hors ligne ->
  // en ligne (jamais en boucle sur une panne serveur avec réseau présent).
  const prevOnlineForProfileRef = useRef(isOnline);
  useEffect(() => {
    const wasOnline = prevOnlineForProfileRef.current;
    prevOnlineForProfileRef.current = isOnline;
    if (isOnline && !wasOnline && view === "profile-load-error") handleRetryProfileLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline]);

  function handleAccountDeletionRequested() {
    setCurrentUser((u) => (u ? { ...u, deletion_requested_at: new Date().toISOString() } : u));
  }

  function handleCancelAccountDeletion() {
    setCurrentUser((u) => (u ? { ...u, deletion_requested_at: null } : u));
  }

  // Export des données personnelles (item audit Paramètres/confidentialité —
  // obligation légale, pas juste une bonne pratique). Couvre ce que
  // l'utilisateur a lui-même créé/renseigné (profil, publications, statuts,
  // participations) ET les messages reçus dans ses conversations : lus par
  // lui, conservés indéfiniment en base et rattachés à son compte, ils
  // restent une donnée personnelle "le concernant" au sens RGPD/LPRPDE même
  // si le texte a été tapé par l'autre participant — au même titre que
  // likes_received/followers ci-dessous, déjà exportés avec l'identifiant
  // (uuid) de l'autre partie sans jamais exposer son profil complet. Tout en
  // lecture, RLS self-only déjà en place (voir supabase-protect-rls.sql —
  // les deux participants d'une conversation peuvent lire tous ses
  // messages), aucune nouvelle requête privilégiée nécessaire. Téléchargement
  // direct côté client, rien n'est envoyé à un tiers.
  // "Exporter mes données" doit couvrir tout le contenu que l'utilisateur a
  // lui-même créé, pas seulement le fil principal — audit du 2026-08-26 :
  // il manquait les photos de galerie (table profile_photos, distincte de
  // profile.avatar_url), les commentaires du fil (post_comments) et TOUTE
  // l'activité communautaire (community_posts, community_comments) alors
  // que ces tables existent depuis longtemps (supabase-feed-posts.sql,
  // supabase-communities.sql). De plus aucune requête ne vérifiait son
  // "error" : une ligne bloquée par une policy RLS ou une erreur réseau
  // partielle produisait un export tronqué que Promise.all laissait passer
  // sans jamais le signaler (le catch englobant n'attrape que les rejets,
  // pas un { data: null, error } résolu normalement par Supabase).
  async function handleExportData() {
    if (!currentUser) return;
    if (exportDataInFlightRef.current) return;
    exportDataInFlightRef.current = true;
    try {
      // Requêtes (colonnes, commentaires de fond) et pagination : lib/exportData.js.
      // Chaque catégorie est paginée par .range() : PostgREST tronque sinon en
      // silence à 1000 lignes (export de messages/likes incomplet).
      const { keys, results } = await fetchExportData(supabase, currentUser.id);

      const payload = { exported_at: new Date().toISOString(), profile: currentUser };
      const failedCategories = [];
      keys.forEach((key, i) => {
        const { data, error } = results[i];
        if (error) { console.error(key, error); failedCategories.push(key); }
        payload[key] = data || [];
      });

      // Résolution des médias de messagerie (audit RGPD — qualité du contenu
      // de l'export) : media_path est un chemin interne au bucket privé
      // chat-media (aucune policy de lecture publique), donc inutilisable
      // tel quel dans un fichier téléchargé — surtout une fois le compte
      // supprimé, où même une URL signée ne mènerait plus à rien de toute
      // façon. On résout ici une URL signée valable 7 jours (plus long que
      // le TTL d'1h utilisé en direct par la messagerie — voir
      // lib/signedUrlCache.js — pour laisser le temps de récupérer le fichier
      // après le téléchargement de l'export) plutôt que d'exposer le chemin
      // brut ou un lien déjà expiré. Couvre aussi bien messages_sent que
      // messages_received (même bucket, même schéma media_path) : les
      // médias reçus doivent rester récupérables au même titre que les
      // médias envoyés.
      const pathsToSign = [
        ...(payload.messages_sent || []).map((m) => m.media_path),
        ...(payload.messages_received || []).map((m) => m.media_path),
      ].filter(Boolean);
      let signedUrlByPath = {};
      if (pathsToSign.length > 0) {
        try {
          const { data: signedList, error: signError } = await supabase.storage
            .from(MEDIA_BUCKET)
            .createSignedUrls(pathsToSign, 60 * 60 * 24 * 7);
          if (signError) { console.error("messages media", signError); failedCategories.push("messages_media"); }
          (signedList || []).forEach((row) => {
            if (row.path && row.signedUrl) signedUrlByPath[row.path] = row.signedUrl;
          });
        } catch (e) {
          console.error("messages media", e);
          failedCategories.push("messages_media");
        }
      }
      const resolveMessageMedia = (list) => (list || []).map(({ media_path, ...rest }) => (
        media_path ? { ...rest, media_url: signedUrlByPath[media_path] || null, media_url_expires_in: "7 jours" } : rest
      ));
      payload.messages_sent = resolveMessageMedia(payload.messages_sent);
      payload.messages_received = resolveMessageMedia(payload.messages_received);

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `baobab-mes-donnees-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      // Le fichier part quand même (mieux vaut un export partiel que rien),
      // mais l'utilisateur doit savoir qu'il est incomplet plutôt que de
      // croire à tort avoir la totalité de ses données.
      if (failedCategories.length > 0) {
        setError("Export téléchargé, mais incomplet : certaines données n'ont pas pu être récupérées. Réessaie plus tard ou contacte le support si le problème persiste.");
      }
    } catch (e) {
      console.error(e);
      setError("Impossible d'exporter tes données pour le moment. Réessaie.");
    } finally {
      exportDataInFlightRef.current = false;
    }
  }

  // Régression corrigée (audit post-aea682d) : aea682d n'avait positionné
  // manualSignOutRef qu'autour du signOut() de CE handleSignOut (bouton
  // "Déconnexion" principal), en supposant que c'était le seul endroit où un
  // signOut() volontaire pouvait survenir pendant qu'une session active
  // existe. Or UpdatePasswordScreen.handleBackToLogin ("Retour à la
  // connexion", affiché quand le lien de récupération est expiré/déjà
  // utilisé) appelle aussi supabase.auth.signOut() sur la session de
  // récupération active (sessionRef.current a un user.id dès l'évènement
  // PASSWORD_RECOVERY) — sans ce wrapper, ce clic déclenchait à tort le
  // bandeau "Ta session a expiré" juste après une déconnexion volontaire.
  // Centralise ici le même garde manualSignOutRef + filet de sécurité
  // (finally) que handleSignOut, pour tout signOut() ajouté ailleurs à
  // l'avenir sur une session potentiellement active.
  async function signOutWithoutExpiredBanner(options) {
    manualSignOutRef.current = true;
    try {
      await supabase.auth.signOut(options);
    } finally {
      manualSignOutRef.current = false;
    }
  }

  async function handleSignOut() {
    clearAllDrafts(); // appareil partagé : les brouillons du compte ne restent pas après une déconnexion volontaire
    // Bug corrigé : sur un appareil partagé (ordinateur familial/public), le
    // navigateur reste abonné aux notifications push de CE compte après la
    // déconnexion — rien ne désabonnait jamais push_subscriptions au moment
    // de "Déconnexion". Un compte B se connectant ensuite sur le même
    // appareil récupérait un getPushSubscriptionStatus().subscribed === true
    // hérité du compte A (la souscription PushManager du navigateur reste
    // active) sans jamais rappeler enablePushNotifications() — la ligne
    // push_subscriptions restait donc rattachée à A. Résultat : send-push
    // continuait de notifier A (nouveaux messages, matchs...) sur un
    // appareil qu'il n'utilise plus, pendant que B croit à tort avoir les
    // push activées alors qu'aucune notification ne lui parvient jamais.
    // Doit s'exécuter AVANT signOut() : la policy RLS "push_subscriptions_
    // delete_own" exige auth.uid() = user_id, donc la ligne ne peut plus
    // être supprimée une fois la session de A terminée. Best-effort : ne
    // doit jamais empêcher la déconnexion si le nettoyage échoue.
    try {
      await disablePushNotifications({ signOut: true });
    } catch (e) {
      console.error(e);
    }
    // Marque cette déconnexion comme volontaire AVANT l'appel : le listener
    // onAuthStateChange ci-dessus reçoit l'évènement "SIGNED_OUT" pendant
    // l'exécution de supabase.auth.signOut() (notifyAllSubscribers y est
    // attendu en interne avant que la promesse ne se résolve), donc le
    // drapeau doit déjà être à true à ce moment précis pour que le listener
    // sache qu'il ne doit PAS afficher le message "ta session a expiré".
    // Remis à false dans le listener lui-même dès que l'évènement est
    // consommé, et ici aussi en filet de sécurité (finally) si signOut()
    // échoue si tôt qu'aucun SIGNED_OUT n'est jamais émis (voir le
    // try/catch ci-dessous) — sans quoi ce drapeau resterait bloqué à true
    // et masquerait un VRAI décrochage de session survenant plus tard.
    manualSignOutRef.current = true;
    try {
      await supabase.auth.signOut();
    } catch (e) {
      // supabase.auth.signOut() peut réellement rejeter (AuthRetryableFetchError
      // d'auth-js sur un aléa réseau/CORS pendant l'appel serveur) — ce n'est
      // pas juste un { error } comme la plupart des appels Supabase. Sans ce
      // try/catch, le nettoyage de l'état local et la navigation ci-dessous
      // ne s'exécutaient jamais, et les deux appelants (App.jsx, tous deux
      // `handleSignOut().then(() => navigate("/connexion"))` sans .catch) ne
      // faisaient plus rien : le clic sur "Déconnexion" restait sans aucun
      // effet visible. On nettoie quand même l'état local et on laisse la
      // navigation se faire malgré l'échec réseau — rester affiché comme si
      // de rien n'était serait pire qu'une déconnexion traitée localement.
      console.error(e);
    } finally {
      manualSignOutRef.current = false;
    }
    setPendingDeepLink(null);
    setCurrentUser(null);
    setProfiles([]);
    setLikePairs([]);
    setPassPairs([]);
    setLikerProfilesRaw([]);
    setAdmirersCount(0);
    setBlockedProfilesRaw([]);
    // Un message resté en échec d'envoi n'a jamais atteint la base (voir
    // pendingFailedMessagesRef) : sur un appareil partagé, un compte B se
    // connectant ensuite ne doit jamais pouvoir le voir réapparaître dans
    // une conversation qui, pour lui, porterait la même clé match_key.
    pendingFailedMessagesRef.current = {};
    loadedConversationKeyRef.current = null;
  }

  const hasLiked = (from, to) => likePairs.some((l) => l.from_id === from && l.to_id === to);
  const hasPassed = (from, to) => passPairs.some((p) => p.from_id === from && p.to_id === to);
  const hasBlocked = (from, to) => blockPairs.some((b) => b.from_id === from && b.to_id === to);

  // getMatches()/getAdmirers() ne filtraient auparavant que le cache local
  // "profiles" (plafonné à 500 lignes, triées par ancienneté — voir loadAll)
  // : un match ou un·e admirateur·ice créé·e après ce plafond disparaissait
  // silencieusement, alors que le like existait bel et bien en base (même
  // bug que favoriteProfiles/followedProfiles, déjà corrigé ailleurs). Les
  // deux fonctions ne retiennent que des profils qui m'ont liké — un
  // sous-ensemble exact de likerProfilesRaw (jointure directe, non plafonnée)
  // — donc partir de cette liste au lieu de "profiles" résout le problème
  // sans changer la logique de sélection.
  const getMatches = useCallback(() => {
    if (!currentUser) return [];
    return likerProfilesRaw.filter(
      (p) =>
        p.id !== currentUser.id &&
        hasLiked(currentUser.id, p.id) &&
        hasLiked(p.id, currentUser.id) &&
        !hasBlocked(currentUser.id, p.id) &&
        !hasBlocked(p.id, currentUser.id)
    );
  }, [likerProfilesRaw, likePairs, blockPairs, currentUser]);

  // "Qui m'a aimé" (avantage Premium) : m'a aimé, mais pas encore réciproque
  // — dès que handleLike() est appelé dessus, hasLiked() devient vrai des
  // deux côtés et le profil bascule naturellement dans getMatches() au
  // prochain rendu (aucune action "confirmer le match" séparée nécessaire).
  const getAdmirers = useCallback(() => {
    if (!currentUser) return [];
    return likerProfilesRaw.filter(
      (p) =>
        p.id !== currentUser.id &&
        hasLiked(p.id, currentUser.id) &&
        !hasLiked(currentUser.id, p.id) &&
        !hasBlocked(currentUser.id, p.id) &&
        !hasBlocked(p.id, currentUser.id)
    );
  }, [likerProfilesRaw, likePairs, blockPairs, currentUser]);

  async function performBlock(target) {
    if (!currentUser) return;
    try {
      const { error: blockError } = await supabase
        .from("blocks")
        .insert({ from_id: currentUser.id, to_id: target.id });
      // Même famille de bug que handlePass/handleLike (contrainte
      // unique(from_id,to_id) sur "blocks") : un double clic sur "Confirmer"
      // avant la fin du premier appel, ou ce profil déjà bloqué depuis un
      // autre onglet/appareil, fait remonter un conflit (23505) alors que le
      // blocage est déjà effectif en base. Sans ce correctif, blockPairs/
      // blockedProfilesRaw n'étaient jamais mis à jour dans ce cas précis :
      // ce profil restait visible comme "non bloqué" dans Découverte/Matches
      // pour le reste de la session, malgré un blocage pourtant déjà réel
      // côté serveur.
      if (blockError && blockError.code !== "23505") throw blockError;
      setBlockPairs((b) =>
        b.some((p) => p.from_id === currentUser.id && p.to_id === target.id)
          ? b
          : [...b, { from_id: currentUser.id, to_id: target.id }]
      );
      // Tient blockedProfilesRaw à jour immédiatement (sans attendre un
      // prochain loadAll) — même logique que setBlockPairs ci-dessus, pour
      // que la modale "Comptes bloqués" reflète ce blocage tout de suite.
      setBlockedProfilesRaw((b) => (b.some((p) => p.id === target.id) ? b : [...b, target]));
      if (activeMatch?.id === target.id) {
        setActiveMatch(null);
      }
      // Voir le commentaire sur dismissMatchNoticeFor : cette personne vient
      // d'être bloquée, une éventuelle célébration de match en attente pour
      // elle (modale affichée ou en file) n'a plus lieu d'être.
      dismissMatchNoticeFor(target.id);
    } catch (e) {
      console.error(e);
      setError("Impossible de bloquer ce profil.");
    }
  }

  // Ouvre la confirmation de blocage — ne bloque jamais immédiatement.
  function requestBlock(target) {
    setBlockTarget(target);
  }

  async function confirmBlock(target) {
    await performBlock(target);
    setBlockTarget(null);
    showSuccessNotice("Cette personne ne pourra plus interagir avec toi sur Baobab.", 4000);
  }

  async function handleUnblock(target) {
    if (!currentUser) return;
    try {
      const { error: unblockError } = await supabase
        .from("blocks")
        .delete()
        .eq("from_id", currentUser.id)
        .eq("to_id", target.id);
      if (unblockError) throw unblockError;
      setBlockPairs((b) => b.filter((pair) => !(pair.from_id === currentUser.id && pair.to_id === target.id)));
      setBlockedProfilesRaw((b) => b.filter((p) => p.id !== target.id));
    } catch (e) {
      console.error(e);
      setError("Impossible de débloquer ce profil.");
    }
  }

  async function handleToggleOnlineStatus(checked) {
    if (!currentUser) return;
    const userId = currentUser.id;
    setCurrentUser((u) => ({ ...u, show_online_status: checked }));
    fieldToggleLatestRef.current.show_online_status = checked;
    try {
      // Même course que handleToggleField (voir fieldWriteQueueRef) : sans
      // cette sérialisation, décocher puis recocher rapidement "Statut en
      // ligne visible" (AppModals.jsx) envoyait deux UPDATE concurrents dont
      // l'ordre d'arrivée en base n'était pas garanti.
      await fieldWriteQueueRef.current.enqueue("show_online_status", async () => {
        const { error: toggleError } = await supabase
          .from("profiles")
          .update({ show_online_status: checked })
          .eq("id", userId);
        if (toggleError) throw toggleError;
      });
    } catch (e) {
      console.error(e);
      if (fieldToggleLatestRef.current.show_online_status === checked) {
        setCurrentUser((u) => ({ ...u, show_online_status: !checked }));
        setError("Impossible de mettre à jour ce paramètre.");
      }
    }
  }

  async function handleToggleDating(checked) {
    if (!currentUser) return;
    const userId = currentUser.id;
    setCurrentUser((u) => ({ ...u, dating_enabled: checked }));
    fieldToggleLatestRef.current.dating_enabled = checked;
    try {
      // Même course que handleToggleField (voir fieldWriteQueueRef) : sans
      // cette sérialisation, décocher puis recocher rapidement "Activer les
      // Rencontres" (AppModals.jsx) envoyait deux UPDATE concurrents dont
      // l'ordre d'arrivée en base n'était pas garanti.
      await fieldWriteQueueRef.current.enqueue("dating_enabled", async () => {
        const { error: toggleError } = await supabase
          .from("profiles")
          .update({ dating_enabled: checked })
          .eq("id", userId);
        if (toggleError) throw toggleError;
      });
    } catch (e) {
      console.error(e);
      if (fieldToggleLatestRef.current.dating_enabled === checked) {
        setCurrentUser((u) => ({ ...u, dating_enabled: !checked }));
        setError("Impossible de mettre à jour ce paramètre.");
      }
    }
  }

  // Un match n'est pas une table à part : c'est deux lignes "likes"
  // mutuelles (getMatches()). L'utilisateur ne peut supprimer QUE sa propre
  // ligne via RLS — unmatch_profile() est une RPC security definer qui
  // supprime les deux côtés de façon atomique (voir supabase-dating-2.sql).
  // Ouvre la confirmation de suppression de match — ne supprime jamais
  // immédiatement (remplace l'ancien window.confirm(), incohérent avec le
  // reste de l'UI — voir ConfirmModal.jsx).
  function handleUnmatch(target) {
    if (!currentUser || !target) return;
    setUnmatchTarget(target);
  }

  async function confirmUnmatch() {
    const target = unmatchTarget;
    if (!currentUser || !target) return;
    try {
      const { error: unmatchError } = await supabase.rpc("unmatch_profile", { target_id: target.id });
      if (unmatchError) throw unmatchError;
      setLikePairs((k) =>
        k.filter((l) => !((l.from_id === currentUser.id && l.to_id === target.id) || (l.from_id === target.id && l.to_id === currentUser.id)))
      );
      setPassPairs((k) => [...k, { from_id: currentUser.id, to_id: target.id }, { from_id: target.id, to_id: currentUser.id }]);
      if (activeMatch?.id === target.id) closeChat();
      // Même raison que dans performBlock : ce match vient d'être rompu, une
      // célébration encore en attente pour cette personne n'a plus de sens.
      dismissMatchNoticeFor(target.id);
    } catch (e) {
      console.error(e);
      // unmatch_profile() (supabase-dating-2.sql) lève des messages déjà
      // propres en français ("Non authentifié" si la session a expiré,
      // "Aucun match actif avec ce profil" si un autre onglet/session a déjà
      // rompu le match entre-temps) — masqués avant par un "Impossible de
      // supprimer ce match." générique fixe, même motif que friendlyDbError()
      // déjà utilisé ailleurs (likes, follows, signalements...).
      setError(friendlyDbError(e) || "Impossible de supprimer ce match.");
    } finally {
      setUnmatchTarget(null);
    }
  }

  async function handleToggleField(field, checked) {
    if (!currentUser) return;
    const userId = currentUser.id;
    setCurrentUser((u) => ({ ...u, [field]: checked }));
    fieldToggleLatestRef.current[field] = checked;
    try {
      // Sérialisé par champ (voir fieldWriteQueueRef ci-dessus) : si une
      // écriture est déjà en cours pour ce même `field`, celle-ci n'est
      // envoyée qu'une fois la précédente terminée, dans l'ordre des clics.
      await fieldWriteQueueRef.current.enqueue(field, async () => {
        const { error: toggleError } = await supabase
          .from("profiles")
          .update({ [field]: checked })
          .eq("id", userId);
        if (toggleError) throw toggleError;
      });
    } catch (e) {
      console.error(e);
      // Ne revient en arrière que si aucune bascule plus récente de ce même
      // champ n'a eu lieu depuis ce clic (sinon on écraserait un choix plus
      // récent avec l'échec d'un clic déjà obsolète).
      if (fieldToggleLatestRef.current[field] === checked) {
        setCurrentUser((u) => ({ ...u, [field]: !checked }));
        setError("Impossible de mettre à jour ce paramètre.");
      }
    }
  }

  async function handleEnableLocation(latitude, longitude) {
    // Voir le commentaire sur myLocationWriteTokenRef (déclaration de
    // myLocation) : seule la réponse de la DERNIÈRE écriture lancée doit
    // pouvoir mettre à jour myLocation, sinon une réponse en retard (ex.
    // l'upsert périodique last_in_canada_at) peut écraser un changement plus
    // récent (activer/désactiver/modifier une préférence) avec des données
    // obsolètes. Ce jeton protège l'état LOCAL ; il ne garantit pas, à lui
    // seul, l'ordre d'arrivée en base des écritures réseau elles-mêmes —
    // d'où l'enqueue ci-dessous (clé partagée "user_locations", même course
    // que handleToggleField : voir fieldWriteQueueRef) pour que les bascules
    // de LocationSettingsModal.jsx (activer/désactiver/préférences) partent
    // dans l'ordre des clics et que la base retienne bien le dernier choix.
    const token = ++myLocationWriteTokenRef.current;
    try {
      const row = await fieldWriteQueueRef.current.enqueue("user_locations", () =>
        upsertMyLocation({ location_enabled: true, latitude_approx: latitude, longitude_approx: longitude })
      );
      if (myLocationWriteTokenRef.current === token) setMyLocation(row);
    } catch (e) {
      console.error(e);
      setError("Impossible d'activer la localisation.");
    }
  }

  async function handleDisableLocation() {
    const previous = myLocation;
    const token = ++myLocationWriteTokenRef.current;
    setMyLocation((l) => (l ? { ...l, location_enabled: false } : l));
    try {
      const row = await fieldWriteQueueRef.current.enqueue("user_locations", () => disableMyLocation());
      if (myLocationWriteTokenRef.current === token) setMyLocation(row);
    } catch (e) {
      console.error(e);
      if (myLocationWriteTokenRef.current === token) setMyLocation(previous);
      setError("Impossible de désactiver la localisation.");
    }
  }

  async function handleUpdateLocationPref(field, value) {
    const previous = myLocation;
    const token = ++myLocationWriteTokenRef.current;
    setMyLocation((l) => (l ? { ...l, [field]: value } : l));
    try {
      const row = await fieldWriteQueueRef.current.enqueue("user_locations", () => upsertMyLocation({ [field]: value }));
      if (myLocationWriteTokenRef.current === token) setMyLocation(row);
    } catch (e) {
      console.error(e);
      if (myLocationWriteTokenRef.current === token) setMyLocation(previous);
      setError("Impossible de mettre à jour ce paramètre.");
    }
  }

  async function handleUpdateNotificationPreference(category, enabled) {
    if (!currentUser) return;
    const userId = currentUser.id;
    const previousPrefs = currentUser.notification_preferences || {};
    const nextPrefs = { ...previousPrefs, [category]: enabled };
    setCurrentUser((u) => (u ? { ...u, notification_preferences: nextPrefs } : u));
    // Même course que handleToggleField (voir fieldWriteQueueRef) : chaque
    // bascule (NotificationPreferencesModal.jsx) réécrivait la colonne
    // notification_preferences ENTIÈRE sans aucune garde. Décocher puis
    // recocher rapidement la même catégorie envoyait deux UPDATE concurrents
    // sur cette même colonne, sans garantie d'ordre d'arrivée en base — objet
    // `nextPrefs` utilisé comme marqueur du dernier appel en date (chaque
    // appel crée une nouvelle référence).
    fieldToggleLatestRef.current.notification_preferences = nextPrefs;
    try {
      await fieldWriteQueueRef.current.enqueue("notification_preferences", async () => {
        const { error: prefError } = await supabase
          .from("profiles")
          .update({ notification_preferences: nextPrefs })
          .eq("id", userId);
        if (prefError) throw prefError;
      });
    } catch (e) {
      console.error(e.message, e.code, e.details, e.hint);
      if (fieldToggleLatestRef.current.notification_preferences === nextPrefs) {
        setCurrentUser((u) => (u ? { ...u, notification_preferences: previousPrefs } : u));
        setError("Impossible de mettre à jour ce paramètre.");
      }
    }
  }

  async function handleSavePreferences(prefs) {
    if (!currentUser) return;
    // Comme les autres bascules de profil (handleToggleField, notifications,
    // localisation) : mise à jour optimiste puis retour en arrière si
    // l'écriture Supabase échoue. Sans ce revert, un échec réseau/RLS
    // silencieux laissait l'utilisateur croire ses préférences enregistrées
    // (et le filtrage Découverte s'appliquait sur les valeurs jamais
    // persistées) alors que la base gardait les anciennes valeurs.
    const previousPrefs = {
      pref_age_min: currentUser.pref_age_min,
      pref_age_max: currentUser.pref_age_max,
      pref_distance: currentUser.pref_distance,
      pref_looking_for: currentUser.pref_looking_for,
    };
    setCurrentUser((u) => ({ ...u, ...prefs }));
    try {
      const { error: prefError } = await supabase
        .from("profiles")
        .update(prefs)
        .eq("id", currentUser.id);
      if (prefError) throw prefError;
    } catch (e) {
      console.error(e.message, e.code, e.details, e.hint);
      setCurrentUser((u) => (u ? { ...u, ...previousPrefs } : u));
      setError("Impossible d'enregistrer tes préférences.");
    }
  }

  async function submitReport() {
    if (!currentUser || !reportTarget || !reportCategory) return;
    if (reportCategory === "autre" && !reportReason.trim()) return;
    if (reportSendingRef.current) return;
    reportSendingRef.current = true;
    setReportSending(true);
    try {
      const { error: reportError } = await supabase
        .from("reports")
        .insert({ from_id: currentUser.id, to_id: reportTarget.id, reason: reportReason.trim() || null, category: reportCategory });
      if (reportError) throw reportError;
      // Exclusion immédiate des suggestions futures pour la personne qui
      // signale (prompt-rencontres-matching-baobab.md, section Sécurité) —
      // sans attendre l'issue de la modération. Réutilise le mécanisme
      // "masquer une recommandation" déjà en place (hidden_recommendations),
      // même table que le bouton "Pas intéressé" du fil Découverte.
      await supabase.from("hidden_recommendations").insert({ profile_id: currentUser.id, target_type: "profile", target_id: reportTarget.id }).then(({ error: hideError }) => {
        if (hideError && hideError.code !== "23505") console.error(hideError.message, hideError.code, hideError.details, hideError.hint);
      });
      setReportSubmitted(true);
    } catch (e) {
      console.error(e);
      // Bug corrigé à l'audit (angle "abus/spam client") : contrairement à
      // handleLike/handlePass/toggleFollow (même famille d'action dirigée
      // vers un profil), ce catch n'appelait jamais friendlyDbError() alors
      // que check_report_rate_limit() (supabase-report-rate-limit-fix.sql,
      // 20 signalements/24h) et la limite globale toutes actions confondues
      // (supabase-global-action-rate-limit-fix.sql) lèvent déjà un message
      // clair côté serveur — un signalement bloqué par l'une de ces limites
      // affichait un "Échec de l'envoi du signalement." générique au lieu de
      // la vraie raison ("Trop de signalements envoyes recemment...").
      setError(friendlyDbError(e) || "Échec de l'envoi du signalement.");
    } finally {
      reportSendingRef.current = false;
      setReportSending(false);
    }
  }

  function cancelReport() {
    setReportTarget(null);
    setReportReason("");
    setReportCategory("");
    setReportSubmitted(false);
  }

  function dismissReportAfterSubmit() {
    setReportTarget(null);
    setReportReason("");
    setReportCategory("");
    setReportSubmitted(false);
  }

  async function uploadPhoto(userId, file, idx = 0) {
    // Bug corrigé à l'audit (croisement exhaustif avec compressImageIfNeeded,
    // déjà utilisé par PostsFeed.jsx) : seule la publication dans le fil
    // compressait ses images avant envoi — toutes les photos de profil
    // (onboarding + modification de profil + photo de couverture, ce même
    // uploadPhoto servant les trois) partaient intégralement, souvent
    // plusieurs Mo pour une photo de téléphone directement issue de
    // l'appareil photo, jamais redimensionnées ni recompressées.
    // 1280 px : ce même uploadPhoto sert l'avatar, les photos de galerie de
    // profil ET la photo de couverture — 1280 couvre une bannière pleine
    // largeur et une photo ouverte en grand dans la visionneuse, tout en
    // divisant par ~3 le poids d'une photo d'appareil photo (souvent 3000+ px).
    const finalFile = await compressImageIfNeeded(file, 1280);
    // Extension dérivée du type MIME réel (jamais du nom du fichier) : un nom
    // sans point ("photo"), à plusieurs points, avec espaces/accents/émojis
    // ("mon été 😀.final.JPG") ou en majuscules donnait une clé Storage
    // fantaisiste, sans rapport avec le contenu envoyé.
    const ext = extFromMime(finalFile.type);
    const path = `${userId}/photo-${Date.now()}-${idx}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("avatars")
      .upload(path, finalFile, { upsert: true });
    if (uploadError) throw uploadError;
    const { data } = supabase.storage.from("avatars").getPublicUrl(path);
    return data.publicUrl;
  }

  // ---- Sélection de photos pendant la création du profil ----
  // Même validation réelle (MIME déclaré + signature binaire + taille) que
  // la messagerie riche — auparavant seul l'allowlist du bucket Storage
  // protégeait ce chemin, sans retour clair à l'utilisateur en cas de rejet.
  async function handlePhotosSelected(e) {
    const room = MAX_PHOTOS - photoFiles.length;
    const files = Array.from(e.target.files || []).slice(0, Math.max(room, 0));
    e.target.value = "";
    if (files.length === 0 || photosPreparing) return;
    // Validation + réduction (redimensionnement, retrait GPS, HEIC -> JPEG) +
    // aperçu fabriqué depuis le fichier déjà réduit, un fichier à la fois —
    // voir prepareImageSelection. Fichiers et aperçus sont ajoutés ENSEMBLE
    // (même ordre, même longueur) : photoPreviews (badge "Principale" sur
    // l'index 0) ne peut plus se désynchroniser de photoFiles (réellement
    // uploadé comme avatar_url[0]).
    setPhotosPreparing(true);
    try {
      const prepared = await prepareImageSelection(files, { onError: setError });
      if (prepared.length === 0) return;
      setPhotoFiles((prev) => [...prev, ...prepared.map((p) => p.file)].slice(0, MAX_PHOTOS));
      setPhotoPreviews((prev) => [...prev, ...prepared.map((p) => p.preview)].slice(0, MAX_PHOTOS));
    } finally {
      setPhotosPreparing(false);
    }
  }

  function removePhotoFile(idx) {
    setPhotoFiles((prev) => prev.filter((_, i) => i !== idx));
    setPhotoPreviews((prev) => prev.filter((_, i) => i !== idx));
  }

  // ---- Édition de profil existant ----
  function openEditProfile() {
    if (!currentUser) return;
    setEditForm({
      name: currentUser.name || "",
      lastName: currentUser.last_name || "",
      age: String(currentUser.age || ""),
      birthDate: currentUser.birth_date || "",
      country: currentUser.country || "",
      province: currentUser.province || "",
      languages: currentUser.languages || "",
      languagesDetail: Array.isArray(currentUser.languages_detail) ? currentUser.languages_detail : [],
      city: currentUser.city || "",
      arrivedSince: toEditableArrivedSince(currentUser.arrived_since),
      immigrationStatus: currentUser.immigration_status || "",
      arrivalCity: currentUser.arrival_city || "",
      lookingFor: (currentUser.looking_for || "").split(",").map((s) => s.trim()).filter(Boolean),
      relationshipValues: (currentUser.relationship_values || "").split(",").map((s) => s.trim()).filter(Boolean),
      bio: currentUser.bio || "",
      occupation: currentUser.occupation || "",
      interests: (currentUser.interests || "").split(",").map((s) => s.trim()).filter(Boolean),
      educationLevel: currentUser.education_level || EDUCATION_LEVELS[0],
      hasChildren: currentUser.has_children || HAS_CHILDREN_OPTIONS[1],
      wantsChildren: currentUser.wants_children || "",
      familyImportance: currentUser.family_importance || "",
      careerGoal: currentUser.career_goal || "",
      geographicOpenness: currentUser.geographic_openness || "",
      personalityEvening: currentUser.personality_evening || "",
      personalityTravel: currentUser.personality_travel || "",
      relationshipNeeds: (currentUser.relationship_needs || "").split(",").map((s) => s.trim()).filter(Boolean),
    });
    setExistingPhotos(profilePhotos[currentUser.id] || []);
    setNewPhotoFiles([]);
    setNewPhotoPreviews([]);
    setCoverFile(null);
    setCoverPreview("");
    setCoverRemoved(false);
    setView("editProfile");
  }

  async function handleNewPhotosSelected(e) {
    const total = existingPhotos.length + newPhotoFiles.length;
    const room = MAX_PHOTOS - total;
    const files = Array.from(e.target.files || []).slice(0, Math.max(room, 0));
    e.target.value = "";
    if (files.length === 0 || photosPreparing) return;
    // Même préparation que handlePhotosSelected (fichiers et aperçus ajoutés
    // ensemble, dans l'ordre de sélection) : newPhotoPreviews (bouton
    // "Supprimer la nouvelle photo" par index) reste aligné avec
    // newPhotoFiles (réellement uploadé).
    setPhotosPreparing(true);
    try {
      const prepared = await prepareImageSelection(files, { onError: setError });
      if (prepared.length === 0) return;
      setNewPhotoFiles((prev) => [...prev, ...prepared.map((p) => p.file)]);
      setNewPhotoPreviews((prev) => [...prev, ...prepared.map((p) => p.preview)]);
    } finally {
      setPhotosPreparing(false);
    }
  }

  function removeNewPhotoFile(idx) {
    setNewPhotoFiles((prev) => prev.filter((_, i) => i !== idx));
    setNewPhotoPreviews((prev) => prev.filter((_, i) => i !== idx));
  }

  async function removeExistingPhoto(photo) {
    try {
      const { error: delError } = await supabase.from("profile_photos").delete().eq("id", photo.id);
      if (delError) throw delError;
      const remaining = existingPhotos.filter((p) => p.id !== photo.id);
      setExistingPhotos(remaining);
      // Nettoyage réel du fichier Storage — sans ça, chaque suppression de
      // photo laissait un fichier orphelin permanent dans le bucket public.
      const marker = "/avatars/";
      const idx = photo.url?.indexOf(marker);
      if (idx !== -1 && idx !== undefined) {
        const storagePath = decodeURIComponent(photo.url.slice(idx + marker.length));
        supabase.storage.from("avatars").remove([storagePath]).catch(() => {});
      }
      // Si la photo supprimée était la photo principale (avatar_url) : cette
      // suppression est immédiate (indépendante du bouton "Enregistrer" du
      // formulaire), donc sans cette mise à jour le profil continuait de
      // pointer vers un fichier Storage tout juste effacé — avatar cassé
      // partout dans l'app (en-tête, cartes, messages...), pour soi comme
      // pour les autres utilisateurs, jusqu'au prochain enregistrement
      // complet du profil.
      if (currentUser && photo.url === currentUser.avatar_url) {
        const newAvatarUrl = remaining[0]?.url || null;
        const { error: avatarError } = await supabase
          .from("profiles")
          .update({ avatar_url: newAvatarUrl })
          .eq("id", currentUser.id);
        if (avatarError) {
          // Bug corrigé à l'audit résilience : la ligne + le fichier Storage de
          // cette photo sont déjà supprimés à ce stade (aucun retour en arrière
          // possible) — si CETTE mise à jour échoue à son tour (réseau, RLS...),
          // l'ancien code l'ignorait silencieusement (ni erreur ni log) : le
          // profil ("profiles".avatar_url) continuait de pointer vers le
          // fichier tout juste effacé, avec un message de succès implicite
          // (aucune erreur affichée) alors que l'avatar était cassé partout
          // dans l'app (en-tête, cartes, messages) pour soi et pour les
          // autres, jusqu'au prochain enregistrement complet du profil. Un
          // "Enregistrer" recalcule avatar_url depuis la première photo
          // restante (voir handleSaveProfile), d'où le message ci-dessous.
          console.error(avatarError);
          setError("Photo supprimée, mais ta photo de profil principale n'a pas pu être mise à jour. Enregistre à nouveau ton profil pour corriger l'affichage.");
        } else {
          setCurrentUser((u) => (u ? { ...u, avatar_url: newAvatarUrl } : u));
        }
      }
    } catch (e) {
      console.error(e);
      setError("Impossible de supprimer cette photo.");
    }
  }

  function persistPhotoOrder(reordered) {
    // Chaîné sur photoOrderChainRef (voir sa déclaration) plutôt qu'exécuté
    // immédiatement : garantit que cet upsert n'atteint le réseau qu'une fois
    // le précédent réellement résolu, donc que les écritures arrivent en base
    // dans le même ordre que les actions qui les ont déclenchées.
    const run = async () => {
      try {
        const { error: reorderError } = await supabase
          .from("profile_photos")
          .upsert(reordered.map((p, i) => ({ id: p.id, profile_id: p.profile_id, url: p.url, position: i })));
        if (reorderError) throw reorderError;
        return true;
      } catch (e) {
        console.error(e);
        setError("Impossible de réorganiser les photos.");
        return false;
      }
    };
    const next = photoOrderChainRef.current.then(run, run);
    // La suite de la chaîne ne doit jamais s'interrompre à cause d'un échec
    // individuel (déjà géré/affiché ci-dessus) — sinon toute réorganisation
    // suivante resterait bloquée indéfiniment après un seul échec réseau.
    photoOrderChainRef.current = next.catch(() => {});
    return next;
  }

  function moveExistingPhoto(photoId, direction) {
    const idx = existingPhotos.findIndex((p) => p.id === photoId);
    const newIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx === -1 || newIdx < 0 || newIdx >= existingPhotos.length) return;
    // Ordre appliqué de façon optimiste — s'il échoue côté serveur (réseau,
    // RLS...), on revient à l'ordre précédent : sinon la grille restait
    // affichée dans un ordre qui ne correspondait plus à ce qui est en base,
    // jusqu'au prochain rechargement complet.
    const previous = existingPhotos;
    const reordered = [...existingPhotos];
    [reordered[idx], reordered[newIdx]] = [reordered[newIdx], reordered[idx]];
    setExistingPhotos(reordered);
    // Bug corrigé à l'audit réordonnancement : les flèches haut/bas (contrairement
    // au bouton étoile "Définir comme photo principale", qui appelle setPrimaryPhoto)
    // ne touchaient jamais profiles.avatar_url — pourtant l'écran affiche
    // explicitement "La première est ta photo principale." et déplace le badge
    // étoile sur la nouvelle photo en position 0. Un simple clic sur la flèche pour
    // faire passer la 2e photo en 1re position changeait donc bien la position en
    // base ET l'étoile affichée localement, mais avatar_url — utilisé partout
    // ailleurs dans l'app (MatchCard, PublicProfileModal, en-tête...) — restait
    // figé sur l'ancienne photo principale jusqu'au prochain "Enregistrer" complet,
    // voire indéfiniment si l'utilisateur ferme l'onglet sans enregistrer.
    const avatarMustSync = (idx === 0 || newIdx === 0) && currentUser;
    persistPhotoOrder(reordered).then(async (ok) => {
      if (!ok) { setExistingPhotos(previous); return; }
      if (!avatarMustSync) return;
      try {
        const { error: avatarError } = await supabase.from("profiles").update({ avatar_url: reordered[0].url }).eq("id", currentUser.id);
        if (avatarError) throw avatarError;
        setCurrentUser((u) => (u ? { ...u, avatar_url: reordered[0].url } : u));
      } catch (e) {
        // Même pattern que removeExistingPhoto : l'ordre est déjà persisté en
        // base à ce stade (impossible/inutile de l'annuler), donc on prévient
        // plutôt que d'échouer silencieusement.
        console.error(e);
        setError("Photo déplacée, mais ta photo de profil principale n'a pas pu être mise à jour. Enregistre à nouveau ton profil pour corriger l'affichage.");
      }
    });
  }

  async function setPrimaryPhoto(photoId) {
    const idx = existingPhotos.findIndex((p) => p.id === photoId);
    if (idx <= 0) return;
    const previous = existingPhotos;
    const reordered = [existingPhotos[idx], ...existingPhotos.filter((_, i) => i !== idx)];
    setExistingPhotos(reordered);
    const orderOk = await persistPhotoOrder(reordered);
    if (!orderOk) { setExistingPhotos(previous); return; }
    try {
      const { error: avatarError } = await supabase.from("profiles").update({ avatar_url: reordered[0].url }).eq("id", currentUser.id);
      if (avatarError) throw avatarError;
      setCurrentUser((u) => (u ? { ...u, avatar_url: reordered[0].url } : u));
    } catch (e) {
      console.error(e);
      setError("Impossible de définir cette photo comme principale.");
      // L'ordre (position) avait déjà été persisté en base par
      // persistPhotoOrder ci-dessus avant que la mise à jour d'avatar_url
      // n'échoue : revenir seulement à l'état local sans annuler aussi
      // l'ordre côté serveur laissait la grille affichée dans l'ancien
      // ordre alors que la base contenait déjà le nouveau, jusqu'au
      // prochain rechargement complet (incohérence silencieuse).
      persistPhotoOrder(previous);
      setExistingPhotos(previous);
    }
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    // Bug corrigé à l'audit changement de prénom : `!editForm.name` est faux
    // pour une chaîne composée uniquement d'espaces (" " est "truthy" en JS),
    // donc ce garde laissait passer un prénom "espace seul" — seul le bouton
    // "Enregistrer" désactivé côté EditProfileForm.jsx (profileValid, qui lui
    // utilise bien .trim()) empêchait ce cas en pratique. Deux conséquences
    // sans ce .trim() ici : (1) ce garde serveur n'est pas une vraie défense
    // en profondeur, il dépend entièrement de l'état disabled d'un bouton
    // React ; (2) même un prénom valide mais saisi avec des espaces en trop
    // ("  Awa ") passait ce garde ET était enregistré tel quel (voir payload
    // plus bas, désormais trim()é) — alors que lastName et l'onboarding
    // (OnboardingWizard.jsx, isStep1Valid) trim(ent) déjà le prénom. Ce
    // prénom non nettoyé se serait ensuite affiché partout où profiles.name
    // est lu (carte de match, notifications via actor:actor_id(name), en-tête
    // de conversation...).
    if (!editForm.name?.trim() || !currentUser) { setError("Le nom est requis."); return; }
    const editAgeNum = editForm.birthDate ? computeAge(editForm.birthDate) : Number(editForm.age);
    if (editAgeNum === null || Number.isNaN(editAgeNum) || editAgeNum < 18) { setError("Tu dois avoir au moins 18 ans."); return; }
    // Même borne haute que l'onboarding (isStep1Valid) : sans elle, une date
    // de naissance très ancienne saisie ici (le champ n'a pas de min/max)
    // passait sans erreur alors qu'elle aurait été rejetée à l'inscription.
    if (editAgeNum > 100) { setError("Vérifie ta date de naissance."); return; }
    setSavingProfile(true);
    // Chemins Storage (bucket "avatars") tout juste uploadés dans cette
    // tentative — si une étape suivante échoue, on les nettoie dans le catch
    // pour ne jamais laisser de fichier orphelin (même logique que
    // sendMediaMessage/uploadOneMedia ailleurs dans l'app).
    const freshlyUploadedPaths = [];
    // Lignes profile_photos tout juste insérées dans cette tentative — si une
    // étape suivante (upload de couverture ou update du profil) échoue après
    // cet insert, il faut aussi les supprimer en base : sinon on nettoie les
    // fichiers Storage (freshlyUploadedPaths ci-dessous) sans supprimer les
    // lignes qui les référencent, ce qui laisse des photos "fantômes" (lignes
    // pointant vers des fichiers supprimés) affichées comme images cassées
    // au prochain chargement du profil.
    let insertedPhotoRowIds = [];
    const urlToStoragePath = (url) => {
      const marker = "/avatars/";
      const idx = url?.indexOf(marker);
      return idx !== -1 && idx !== undefined ? decodeURIComponent(url.slice(idx + marker.length)) : null;
    };
    try {
      const uploadedUrls = [];
      for (let i = 0; i < newPhotoFiles.length; i++) {
        const url = await uploadPhoto(session.user.id, newPhotoFiles[i], existingPhotos.length + i);
        uploadedUrls.push(url);
        const p = urlToStoragePath(url);
        if (p) freshlyUploadedPaths.push(p);
      }

      let newPhotoRows = [];
      if (uploadedUrls.length > 0) {
        // Dérivé du plus grand "position" existant, pas de la longueur du
        // tableau : après une suppression de photo pendant cette même
        // session d'édition, existingPhotos.length ne correspond plus au
        // position max (ex. positions restantes 0 et 2 -> length vaut 2),
        // ce qui créait une position dupliquée avec une photo existante et
        // rendait l'ordre d'affichage (et la photo principale) imprévisible
        // après rechargement.
        const startPos = existingPhotos.length
          ? Math.max(...existingPhotos.map((p) => p.position ?? 0)) + 1
          : 0;
        const rows = uploadedUrls.map((url, idx) => ({
          profile_id: currentUser.id, url, position: startPos + idx,
        }));
        const { data: inserted, error: photoError } = await supabase
          .from("profile_photos")
          .insert(rows)
          .select();
        if (photoError) throw photoError;
        newPhotoRows = inserted || [];
        insertedPhotoRowIds = newPhotoRows.map((p) => p.id).filter(Boolean);
      }

      const allPhotos = [...existingPhotos, ...newPhotoRows];
      const newAvatarUrl = allPhotos[0]?.url || null;

      let coverUrl = currentUser.cover_url || null;
      // Bug corrigé : la suppression du fichier Storage de l'ancienne
      // couverture se faisait ICI, avant l'UPDATE du profil plus bas — si cet
      // UPDATE échouait ensuite (réseau, RLS, contrainte...), le fichier
      // était déjà supprimé de façon définitive alors que la ligne
      // "profiles" en base pointait toujours vers lui : cover_url cassé de
      // façon permanente, contrairement à toutes les autres étapes de cette
      // fonction qui ne nettoient le Storage qu'APRÈS un succès confirmé
      // (freshlyUploadedPaths/insertedPhotoRowIds ci-dessus, et
      // removeExistingPhoto qui supprime d'abord en base puis dans Storage).
      // On se contente donc de retenir le chemin ici, et on ne le supprime
      // qu'une fois l'UPDATE réellement réussi (voir plus bas).
      let coverPathToDeleteOnSuccess = null;
      if (coverRemoved) {
        coverPathToDeleteOnSuccess = urlToStoragePath(currentUser.cover_url);
        coverUrl = null;
      } else if (coverFile) {
        coverUrl = await uploadPhoto(session.user.id, coverFile, "cover");
        const p = urlToStoragePath(coverUrl);
        if (p) freshlyUploadedPaths.push(p);
      }

      const payload = {
        name: editForm.name.trim(),
        last_name: editForm.lastName?.trim() || null,
        cover_url: coverUrl,
        age: editAgeNum,
        birth_date: editForm.birthDate || null,
        country: editForm.country?.trim() || "",
        province: editForm.province?.trim() || "",
        languages: editForm.languagesDetail?.length ? editForm.languagesDetail.map((l) => l.language).join(", ") : editForm.languages,
        languages_detail: editForm.languagesDetail || [],
        city: editForm.city?.trim() || "",
        arrived_since: resolveArrivedSinceForSave(editForm.arrivedSince, currentUser.arrived_since),
        immigration_status: editForm.immigrationStatus,
        arrival_city: editForm.arrivalCity?.trim() || "",
        looking_for: (editForm.lookingFor || []).join(", "),
        relationship_values: (editForm.relationshipValues || []).join(", "),
        bio: editForm.bio?.trim() || "",
        occupation: editForm.occupation?.trim() || "",
        interests: (editForm.interests || []).join(", "),
        education_level: editForm.educationLevel,
        has_children: editForm.hasChildren,
        wants_children: editForm.wantsChildren,
        family_importance: editForm.familyImportance,
        career_goal: editForm.careerGoal,
        geographic_openness: editForm.geographicOpenness,
        personality_evening: editForm.personalityEvening,
        personality_travel: editForm.personalityTravel,
        relationship_needs: (editForm.relationshipNeeds || []).join(", "),
        avatar_url: newAvatarUrl,
      };
      // Biographie contrôlée seulement si elle a changé (comme le déclencheur serveur) : une ancienne
      // biographie ne doit pas empêcher d'enregistrer le reste du profil.
      if (payload.bio && payload.bio !== (currentUser.bio || "")) await screenText(supabase, "bio", payload.bio);
      // Nom affiché, nom de famille et métier : visibles de tous, contrôlés eux aussi (déclencheurs serveur du même nom).
      for (const field of ["name", "last_name", "occupation"]) {
        if (payload[field] && payload[field] !== (currentUser[field] || "")) await screenText(supabase, "bio", payload[field]);
      }
      const { data, error: updateError } = await updateOwnProfile(supabase, currentUser.id, payload);
      if (updateError) throw updateError;

      // Nettoyage Storage de l'ancienne couverture désormais sûr : l'UPDATE
      // ci-dessus a réussi, donc plus aucun risque de laisser la base
      // pointer vers un fichier qu'on vient de supprimer (voir commentaire
      // plus haut).
      if (coverPathToDeleteOnSuccess) {
        supabase.storage.from("avatars").remove([coverPathToDeleteOnSuccess]).catch(() => {});
      }

      setCurrentUser(data);
      setProfiles((ps) => ps.map((p) => (p.id === data.id ? data : p)));
      setProfilePhotos((pp) => ({ ...pp, [data.id]: allPhotos }));
      setCoverFile(null);
      setCoverPreview("");
      setCoverRemoved(false);
      setError("");
      trackActivation(data.id, "profile_completed");
      setView("feed");
    } catch (e) {
      console.error("handleSaveProfile error:", e?.message, "| code:", e?.code, "| details:", e?.details, "| hint:", e?.hint);
      // P0001 : refus expliqué par la base (ville hors province, nom avec chiffres…) — on affiche sa raison.
      setError(isModerationRefusal(e) ? MODERATION_REFUSAL
        : (e?.code === "P0001" && friendlyDbError(e)) || "Erreur lors de la mise à jour du profil.");
      // Upload(s) Storage réussi(s) mais une étape suivante (insertion
      // profile_photos ou mise à jour du profil) a échoué : sans ce
      // nettoyage, les photos/couverture fraîchement envoyées restaient
      // orphelines dans le bucket "avatars" pour toujours.
      // EXCEPTION : e.writeCommitted (voir lib/ownProfile.js) = l'UPDATE du profil est DÉJÀ en base et seule sa
      // relecture a échoué : le profil référence ces fichiers/lignes, les supprimer casserait avatar et couverture.
      if (freshlyUploadedPaths.length > 0 && !e?.writeCommitted) {
        supabase.storage.from("avatars").remove(freshlyUploadedPaths).catch(() => {});
      }
      if (insertedPhotoRowIds.length > 0 && !e?.writeCommitted) {
        supabase.from("profile_photos").delete().in("id", insertedPhotoRowIds).then(() => {}).catch(() => {});
      }
    } finally {
      setSavingProfile(false);
    }
  }

  // Bug corrigé à l'audit : ce filtre ne consultait jamais banned_at/
  // suspended_until (déjà chargés ici, "profiles" est un select("*") — voir
  // loadAll), alors que ces colonnes sont exactement celles vérifiées pour
  // son PROPRE compte (vue "banned"/"suspended" plus bas) et pour l'autre
  // personne d'une conversation déjà ouverte (ConversationPane.jsx/
  // MessagesTab.jsx). Un profil banni ou suspendu par un·e admin restait
  // donc pleinement candidat dans Découverte (grille MatchCard ET pile) :
  // toujours "likable"/"passable" comme un profil normal, sans la moindre
  // indication, jusqu'à ce que quelqu'un l'aime et découvre le problème
  // seulement une fois la conversation ouverte.
  //
  // Bug corrigé à l'audit (même principe généralisé à onboarding_completed_at) :
  // OnboardingWizard.jsx crée la ligne "profiles" dès l'étape 1 (usage_goals
  // + onboarding_step seulement — pas encore de nom, d'âge ni de photo), et
  // ne pose onboarding_completed_at qu'à l'étape 10/10. dating_enabled vaut
  // true par défaut (supabase-dating-2.sql) et rien d'autre dans ce filtre ne
  // consultait onboarding_completed_at : une personne qui abandonne
  // l'onboarding en cours de route (ou n'est simplement pas encore rendue au
  // bout) restait donc un candidat "likable"/"passable" à part entière dans
  // Découverte, affichée en carte quasi vide (MatchCard : nom vide, pas de
  // photo, pas d'âge) et pouvait recevoir un like/message/favori avant même
  // d'avoir terminé — ou choisi — son inscription.
  //
  // Bug corrigé à l'audit (même principe généralisé à deletion_requested_at) :
  // demander la suppression de son compte (délai de grâce 24h, voir
  // AccountDeletionBanner.jsx/deleteAccount.js) ne posait aucune restriction
  // pour son PROPRE accès (voir supabase-account-deletion.sql) mais ce champ
  // — déjà chargé ici via select("*") — n'était consulté nulle part pour
  // filtrer les AUTRES profils proposés en Découverte. Un compte en attente
  // de suppression restait donc un candidat "likable"/"passable" comme un
  // profil normal jusqu'à sa suppression réelle par process-scheduled-
  // deletions, créant de nouveaux matchs/likes voués à disparaître sans
  // préavis dans les 24h pour la personne en face.
  const candidates = currentUser
    ? filterCandidatesByPreferences(
        currentUser,
        profiles.filter(
          (p) =>
            p.id !== currentUser.id &&
            p.dating_enabled !== false &&
            !p.banned_at &&
            !(p.suspended_until && new Date(p.suspended_until) > new Date()) &&
            !!p.onboarding_completed_at &&
            !p.deletion_requested_at &&
            !hasLiked(currentUser.id, p.id) &&
            !hasPassed(currentUser.id, p.id) &&
            !hasBlocked(currentUser.id, p.id) &&
            !hasBlocked(p.id, currentUser.id)
        )
      )
    : [];

  // Bug corrigé : filtrait auparavant le cache local "profiles" plafonné à
  // 500 lignes (voir loadAll) — une personne bloquée mais absente de ces 500
  // premières lignes restait invisible dans la modale "Comptes bloqués",
  // donc impossible à débloquer. Part maintenant de blockedProfilesRaw
  // (jointure directe sur "blocks", non plafonnée — voir loadAll).
  const blockedProfiles = currentUser ? blockedProfilesRaw : [];

  // Les deux sens du blocage — utilisé pour filtrer toute liste montrant des
  // profils (suivis/abonnés inclus), pas seulement le blocage que j'ai fait.
  // useMemo (et non un simple const recalculé à chaque rendu) : ce Set était
  // recréé à chaque re-rendu de App — quelle qu'en soit la cause, y compris
  // sans rapport avec les blocages — et redescendait donc en prop avec une
  // nouvelle référence à chaque fois. PostsFeed.jsx inclut blockedIds dans
  // les dépendances de son effet d'abonnement Realtime ("posts-feed:..."),
  // ce qui provoquait un désabonnement/réabonnement du canal à chaque rendu
  // de toute l'appli (bug confirmé à l'audit) au lieu de seulement quand les
  // blocages changent réellement.
  const blockedIds = useMemo(
    () =>
      new Set(
        currentUser
          ? blockPairs
              .filter((b) => b.from_id === currentUser.id || b.to_id === currentUser.id)
              .map((b) => (b.from_id === currentUser.id ? b.to_id : b.from_id))
          : []
      ),
    [blockPairs, currentUser?.id]
  );

  async function handleLike(target) {
    if (!currentUser) return;
    if (hasLiked(currentUser.id, target.id) || likeInFlightRef.current.has(target.id)) return;
    likeInFlightRef.current.add(target.id);
    try {
      const { error: likeError } = await supabase
        .from("likes")
        .insert({ from_id: currentUser.id, to_id: target.id });
      // Même bug que handlePass ci-dessous (corrigé à l'audit, contrainte
      // unique(from_id,to_id) sur "likes") : deux onglets/appareils du même
      // compte, ou un profil réapparu dans la pile avant que l'abonnement
      // Realtime "likes" ne rattrape son retard, peuvent faire liker la même
      // personne une seconde fois côté client alors que c'est déjà fait en
      // base. Avant ce correctif, le conflit (23505) remontait comme une
      // erreur générique : decideSwipe() débloquait la carte en mode Pile
      // mais réaffichait la MÊME personne sans jamais avancer, un nouveau
      // "Se rencontrer" retombant sur la même erreur en boucle. L'état voulu
      // (cette personne est likée) est déjà atteint en base : ce n'est pas un
      // échec réel.
      if (likeError && likeError.code !== "23505") throw likeError;
      setLikePairs((k) =>
        k.some((l) => l.from_id === currentUser.id && l.to_id === target.id)
          ? k
          : [...k, { from_id: currentUser.id, to_id: target.id }]
      );
      trackActivation(currentUser.id, "first_like");
      // Vérifié en base plutôt que via hasLiked()/le cache local likePairs :
      // ce cache n'est chargé qu'une fois par session (loadAll) et n'est
      // jamais rafraîchi en temps réel. Si l'autre personne a liké pendant
      // que cette session était déjà ouverte (deux personnes qui se likent
      // en quasi-simultané), le like reçu n'apparaît pas encore dans
      // likePairs et le match — bien réel côté serveur — ne déclenchait
      // jamais la modale de célébration ici.
      const { data: reciprocal } = await supabase
        .from("likes")
        .select("from_id")
        .eq("from_id", target.id)
        .eq("to_id", currentUser.id)
        .maybeSingle();
      (reciprocal ? hapticSuccess : hapticLight)(); // retour haptique natif (no-op sur le web)
      if (reciprocal) {
        pushMatchNotice(target);
        trackActivation(currentUser.id, "first_match");
        // target basculait d'admirateur·ice à sens unique (compté dans
        // admirersCount) à match mutuel (jamais compté dedans) — voir
        // admirersCount plus haut et get_my_likers() côté serveur.
        setAdmirersCount((c) => Math.max(0, c - 1));
        // Si target était un·e admirateur·ice à sens unique caché·e (compte
        // gratuit, voir get_my_likers()), son profil n'était encore jamais
        // entré dans likerProfilesRaw — sans cette ligne, le match tout
        // neuf resterait invisible dans getMatches()/l'onglet Messages
        // jusqu'au prochain rechargement complet. "target" est déjà un
        // profil complet légitimement visible par l'appelant (candidat de
        // Découverte), donc aucune fuite : ce n'est qu'un match mutuel réel.
        setLikerProfilesRaw((prev) => (prev.some((p) => p.id === target.id) ? prev : [target, ...prev]));
      }
      return true;
    } catch (e) {
      console.error(e);
      setError(friendlyDbError(e) || "Impossible d'enregistrer ce like.");
      return false;
    } finally {
      likeInFlightRef.current.delete(target.id);
    }
  }

  async function handleUnlike(target) {
    if (!currentUser) return;
    if (!hasLiked(currentUser.id, target.id) || likeInFlightRef.current.has(target.id)) return;
    if (hasLiked(target.id, currentUser.id)) return; // déjà matché : le unlike n'est pas proposé ici
    likeInFlightRef.current.add(target.id);
    try {
      const { error: unlikeError } = await supabase
        .from("likes")
        .delete()
        .eq("from_id", currentUser.id)
        .eq("to_id", target.id);
      if (unlikeError) throw unlikeError;
      setLikePairs((k) => k.filter((l) => !(l.from_id === currentUser.id && l.to_id === target.id)));
    } catch (e) {
      console.error(e);
      setError("Impossible de retirer ce like.");
    } finally {
      likeInFlightRef.current.delete(target.id);
    }
  }

  async function handlePass(target) {
    if (!currentUser) return;
    if (passInFlightRef.current.has(target.id)) return;
    passInFlightRef.current.add(target.id);
    try {
      const { error: passError } = await supabase
        .from("passes")
        .insert({ from_id: currentUser.id, to_id: target.id });
      // Bug corrigé à l'audit (unique(from_id,to_id) sur "passes") : cette
      // personne peut avoir déjà été passée côté serveur une fraction de
      // seconde plus tôt sans que ce client ne le sache encore (ex. deux
      // onglets/appareils ouverts sur le même compte — l'abonnement Realtime
      // "passes" plus bas comble ce retard mais pas instantanément, ou un
      // profil réapparu dans la pile après un bug de filtrage côté candidats).
      // Avant ce correctif, l'INSERT en conflit remontait ici comme une
      // erreur générique ("Réessaie.") : la carte en mode Pile se débloquait
      // (voir decideSwipe) mais réaffichait la MÊME personne sans jamais
      // avancer, et un nouveau "Passer" retombait sur la même erreur en
      // boucle. Or l'état voulu (cette personne est passée) est déjà atteint
      // en base : ce n'est pas un échec réel, même motif que
      // useHiddenRecommendations.hide() pour "déjà masqué".
      if (passError && passError.code !== "23505") throw passError;
      setPassPairs((k) =>
        k.some((p) => p.from_id === currentUser.id && p.to_id === target.id)
          ? k
          : [...k, { from_id: currentUser.id, to_id: target.id }]
      );
      return true;
    } catch (e) {
      console.error(e);
      // Bug corrigé à l'audit (clarté des messages d'erreur) : contrairement
      // à handleLike juste au-dessus (même famille d'action, même écran),
      // ce catch affichait un "Une erreur est survenue." totalement
      // générique, sans même le "Réessaie." que porte tout le reste des
      // messages d'erreur de ce fichier — et sans jamais consulter
      // friendlyDbError() pour remonter une éventuelle raison précise
      // (ex. limite de débit) renvoyée par le serveur.
      setError(friendlyDbError(e) || "Impossible d'enregistrer ce choix. Réessaie.");
      return false;
    } finally {
      passInFlightRef.current.delete(target.id);
    }
  }

  const MESSAGES_PAGE_SIZE = 30;
  const TYPING_BROADCAST_INTERVAL_MS = 2000;

  async function openChat(match) {
    setActiveMatch(match);
    setView("matches");
    setReplyingTo(null);
    // Brouillon propre à cette conversation (localStorage, voir lib/messageDrafts.js) : restauré à
    // la réouverture, et ne fuit plus d'une conversation à l'autre.
    setMessageDraft(currentUser ? loadDraft(currentUser.id, match.id) : "");
    await refreshMessages(match);
  }

  function closeChat() {
    // Invalide toute requête refreshMessages encore en vol pour la
    // conversation qu'on quitte (voir chatLoadTokenRef) : sinon une réponse
    // tardive pouvait repeupler `messages` après que l'utilisateur soit déjà
    // revenu à la liste des conversations.
    chatLoadTokenRef.current++;
    setActiveMatch(null);
    setReplyingTo(null);
    setMessageDraft("");
  }

  async function markConversationRead(match) {
    if (!currentUser || !match) return;
    // Réglage de confidentialité (Confidentialité → Indicateurs de lecture) :
    // si désactivé, ne jamais écrire read_at — l'expéditeur ne voit donc pas
    // de coche "lu" pour ce lecteur (voir supabase-messaging-read-receipts-
    // privacy.sql pour la réciprocité côté affichage).
    if (currentUser.show_read_receipts === false) return;
    try {
      const { error: readError } = await supabase
        .from("messages")
        .update({ read_at: new Date().toISOString() })
        .eq("match_key", matchKey(currentUser.id, match.id))
        .is("read_at", null)
        .neq("from_id", currentUser.id);
      if (readError) throw readError;
    } catch (e) {
      console.error(e.message, e.code, e.details, e.hint);
    }
  }

  async function loadReactionsFor(messageIds) {
    if (!messageIds || messageIds.length === 0) return;
    try {
      // Par lots : un rechargement de fond peut relire jusqu'à REFRESH_MAX_ROWS
      // messages, la liste d'ids ne doit pas allonger l'URL sans limite (414/431).
      const data = [];
      for (const ids of chunk(messageIds, 150)) {
        const { data: part, error: reactError } = await supabase
          .from("message_reactions")
          .select("message_id,profile_id,emoji")
          .in("message_id", ids);
        if (reactError) throw reactError;
        data.push(...(part || []));
      }
      setReactionsByMessageId((prev) => {
        const next = { ...prev };
        for (const id of messageIds) next[id] = [];
        for (const r of data) next[r.message_id] = [...(next[r.message_id] || []), r];
        return next;
      });
    } catch (e) {
      console.error(e);
    }
  }

  // silent : rechargement de fond (retour en ligne / reprise après veille) —
  // un échec ne vide plus la conversation affichée et n'ouvre pas de bandeau.
  async function refreshMessages(match, { silent = false } = {}) {
    if (!currentUser || !match) return;
    const token = ++chatLoadTokenRef.current;
    try {
      // Tri secondaire sur "id" (bug corrigé à l'audit pagination — même
      // correctif que PostsFeed.jsx/CommunitiesTab.jsx/EventsTab.jsx) : deux
      // messages envoyés dans la même conversation au même created_at exact
      // (ex. l'un envoyé pile au moment où l'autre participant en envoie un,
      // horloge/colonne peu précise) n'avaient sinon aucun ordre garanti d'un
      // appel à l'autre. Comme "id" est une identity croissante (voir
      // supabase-schema.sql), trier dessus en second donne un ordre total
      // déterministe cohérent avec l'ordre d'insertion réel, indispensable
      // pour que loadOlderMessages() ci-dessous ne saute ni ne double aucun
      // message à la frontière de page.
      // Plage relue (voir planRefresh, lib/messageGhost.js) : la dernière page à
      // l'ouverture ; sinon TOUT depuis le plus ancien message déjà affiché, pour
      // que l'historique remonté reste contigu (aucun trou) et à jour.
      const key = matchKey(currentUser.id, match.id);
      const plan = planRefresh({ current: loadedConversationKeyRef.current === key ? messagesRef.current : [], key, pageSize: MESSAGES_PAGE_SIZE });
      let query = supabase
        .from("messages")
        .select("*")
        .eq("match_key", key);
      if (plan.since) query = query.gte("created_at", plan.since.created_at);
      const { data, error: msgError } = await query
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(plan.limit);
      if (msgError) throw msgError;
      // Une conversation plus récemment ouverte a déjà émis un jeton plus
      // grand pendant cette requête : cette réponse est périmée, on l'ignore
      // pour ne pas écraser les messages de la conversation actuellement affichée.
      if (chatLoadTokenRef.current !== token) return;
      loadedConversationKeyRef.current = key;
      const chronological = (data || []).slice().reverse();
      // Réinjecte les messages en échec d'envoi mis en cache pour cette
      // conversation (voir pendingFailedMessagesRef) : ils n'existent pas en
      // base (leur INSERT a échoué), donc absents de "data" ci-dessus. Et
      // conserve ceux en cours d'envoi/d'upload (audit réseau, 6 oct. 2026) :
      // le rechargement déclenché au retour en ligne/de l'arrière-plan les
      // effaçait, leur accusé de réception ne trouvait plus rien à remplacer.
      const cachedFailed = pendingFailedMessagesRef.current[key] || [];
      // Fusion DANS la mise à jour fonctionnelle : `messagesRef` n'est resynchronisé
      // qu'après le rendu, un écho Realtime/accusé arrivé juste avant en était
      // absent et aurait été écrasé par cette valeur toute faite.
      setMessages((prev) => mergeRefreshedMessages({ serverRows: chronological, current: prev, cachedFailed, key, since: plan.since, limit: plan.limit }));
      setHasMoreHistory((previous) => refreshHasMore({ since: plan.since, serverCount: (data || []).length, limit: plan.limit, previous }));
      markConversationRead(match);
      loadReactionsFor(chronological.map((m) => m.id));
    } catch (e) {
      console.error(e);
      if (chatLoadTokenRef.current !== token) return;
      // Audit réseau (6 oct. 2026) : un échec (réseau coupé, requête expirée)
      // VIDAIT la conversation, présentée alors comme « aucun message »
      // (écran « Dis bonjour »), sans le moindre indice qu'il s'agissait d'une
      // erreur — pire, un rechargement de fond au retour en ligne effaçait la
      // conversation en cours de lecture. On garde les messages déjà affichés
      // de CETTE conversation, et on ne vide que lors de l'ouverture d'une
      // autre conversation (messages d'une autre conversation à l'écran).
      const key = matchKey(currentUser.id, match.id);
      if (!messagesRef.current.some((m) => m.match_key === key)) {
        loadedConversationKeyRef.current = null;
        setMessages([]);
        setHasMoreHistory(false);
      }
      if (!silent) setError(isNetworkFailure(e) ? `${networkFailureMessage()} Impossible de charger les messages.` : "Impossible de charger les messages. Réessaie.");
    }
  }

  async function loadOlderMessages() {
    if (!currentUser || !activeMatch || messages.length === 0 || loadingOlder) return;
    // Capture le jeton de chargement courant (voir chatLoadTokenRef) : si
    // l'utilisateur change de conversation pendant que cette page d'historique
    // est en vol, refreshMessages()/closeChat() l'incrémentent. Sans ce
    // contrôle, la réponse tardive de CETTE conversation venait s'insérer en
    // tête des messages de la conversation désormais affichée (mélange de
    // deux discussions différentes).
    const token = chatLoadTokenRef.current;
    setLoadingOlder(true);
    try {
      // Curseur composé (created_at, id) plutôt qu'un simple ".lt(created_at)"
      // (bug corrigé à l'audit pagination, même famille que PostsFeed.jsx/
      // CommunitiesTab.jsx/EventsTab.jsx) : si plusieurs messages de cette
      // conversation partagent EXACTEMENT le même created_at que le plus
      // ancien déjà affiché, un ".lt" strict sur created_at seul les excluait
      // TOUS définitivement dès qu'un seul d'entre eux avait déjà été chargé
      // — ils n'étaient jamais rechargés (message manquant en permanence,
      // pas juste dupliqué). "id" (identity strictement croissante à
      // l'insertion, voir supabase-schema.sql) lève l'ambiguïté sans risque
      // de saut ni de doublon, quel que soit le nombre de messages partageant
      // le même created_at.
      const oldest = messages[0];
      const { data, error: olderError } = await supabase
        .from("messages")
        .select("*")
        .eq("match_key", matchKey(currentUser.id, activeMatch.id))
        .or(buildOlderMessagesFilter(oldest))
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGES_PAGE_SIZE);
      if (olderError) throw olderError;
      if (chatLoadTokenRef.current !== token) return;
      const older = (data || []).slice().reverse();
      setMessages((m) => [...older, ...m]);
      setHasMoreHistory((data || []).length === MESSAGES_PAGE_SIZE);
      loadReactionsFor(older.map((m) => m.id));
    } catch (e) {
      console.error(e);
    } finally {
      // Toujours relâcher le spinner du bouton, même pour une réponse
      // devenue périmée (jeton différent) : sinon "Charger les messages
      // précédents" resterait désactivé indéfiniment dans la conversation
      // ouverte ensuite, faute d'un autre endroit qui remette loadingOlder
      // à false au changement de discussion.
      setLoadingOlder(false);
    }
  }

  // Réconciliation partagée par tous les chemins d'envoi (texte/sticker/
  // média/réessai) : dédoublonnage contre l'écho Realtime, _status:"failed"
  // en cas d'erreur. "row" est un objet explicite — jamais les champs
  // locaux (_file/_progress/_status) d'un message optimiste.
  //
  // Audit réseau (6 oct. 2026) : voir lib/messageGhost.js. Une coupure PENDANT
  // l'INSERT laisse l'issue incertaine (le message existe peut-être déjà côté
  // serveur) : on vérifie avant de marquer l'échec ou de réinsérer, pour ne
  // jamais créer de doublon chez le destinataire ni de bulle « échec » à côté
  // d'un message en réalité livré. Retourne true (envoyé/adopté), false
  // (échec définitif) ou "ambiguous" (échec dont l'issue est inconnue : le
  // média déjà uploadé ne doit PAS être supprimé).
  async function insertMessageRow(row, tempId) {
    const existing = messagesRef.current.find((msg) => msg.id === tempId);
    const retry = Boolean(existing?._maybeSent);
    const afterId = existing?._afterId ?? maxRealMessageId(messagesRef.current);
    try {
      // Modération de texte : refusé ici = bulle « échec » avec le motif (voir contentGate.js).
      if (row.kind === "text" && row.text) await screenText(supabase, "message", row.text);
      const result = await insertMessageWithRecovery(supabase, row, { afterId, retry });
      if (result.outcome === "failed") throw Object.assign(result.error || new Error("Envoi impossible"), { _ambiguous: result.ambiguous });
      const data = result.data;
      // Bug corrigé à l'audit pièces jointes à l'audit pièces jointes : sans le tri chronologique
      // ci-dessous, remplacer le message optimiste "à sa place" dans le
      // tableau ne suffit pas — voir lib/messageOrdering.js pour le
      // scénario concret (photo à l'upload lent + texte envoyé juste
      // après, inséré en base avant elle).
      setMessages((m) => {
        const withoutRealtimeDupe = m.filter((msg) => msg.id !== data.id);
        // Le message optimiste a pu disparaître entre-temps (rechargement de la
        // conversation qui l'a reconnu comme déjà en base) : le vrai message doit
        // alors être AJOUTÉ, pas seulement « remplacé » — sinon il s'évaporait.
        // Uniquement si la conversation affichée est celle du message : un envoi
        // lent (média...) dont l'accusé arrive APRÈS l'ouverture d'une autre
        // conversation ne doit pas apparaître dans cette autre discussion (il
        // sera rechargé depuis la base à la réouverture de la sienne).
        if (!withoutRealtimeDupe.some((msg) => msg.id === tempId)) {
          if (!activeMatchRef.current || matchKey(currentUser.id, activeMatchRef.current.id) !== data.match_key) return withoutRealtimeDupe;
          return sortMessagesChronologically([...withoutRealtimeDupe, data]);
        }
        return sortMessagesChronologically(withoutRealtimeDupe.map((msg) => (msg.id === tempId ? data : msg)));
      });
      trackActivation(currentUser.id, "first_message");
      hapticLight(); // message envoyé (no-op sur le web)
      return true;
    } catch (e) {
      console.error(e);
      // Bug corrigé (audit paywall messagerie) : FREE_MESSAGE_LIMIT_REACHED
      // et PREMIUM_MEDIA_REQUIRED (supabase-premium-messaging.sql) ne sont
      // jamais transitoires — retenter l'envoi sans être passé Premium
      // échouera à l'identique (et, pour un média, re-uploade le fichier en
      // pure perte à chaque tentative). On distingue ce cas pour ne PAS le
      // relancer automatiquement au retour de connexion ci-dessous, et pour
      // orienter l'utilisateur vers la page Premium plutôt qu'un simple
      // "Réessayer" muet (voir ConversationPane.jsx).
      const code = dbErrorCode(e);
      const premiumBlocked = code === "FREE_MESSAGE_LIMIT_REACHED" || code === "PREMIUM_MEDIA_REQUIRED";
      const ambiguous = Boolean(e?._ambiguous);
      setMessages((m) => m.map((msg) => (msg.id === tempId ? {
        ...msg,
        _status: "failed",
        _error: friendlyDbError(e, { context: "send-message" }) || (isNetworkFailure(e) ? networkFailureMessage() : undefined),
        _premiumBlocked: premiumBlocked,
        // Issue inconnue : le renvoi (manuel ou auto) vérifiera d'abord que le
        // message n'existe pas déjà ; `_afterId` borne cette recherche, et
        // `_uploadedPath` conserve le fichier déjà uploadé d'un média.
        _maybeSent: ambiguous,
        _afterId: afterId,
        _uploadedPath: ambiguous ? row.media_path || undefined : undefined,
      } : msg)));
      return ambiguous ? "ambiguous" : false;
    }
  }

  async function sendMessageText(text, tempId, replyToId) {
    await insertMessageRow(
      { match_key: matchKey(currentUser.id, activeMatch.id), from_id: currentUser.id, kind: "text", text, reply_to_id: replyToId || null },
      tempId
    );
  }

  // Saisie utilisateur (frappe, emoji, suggestion IA) : met à jour la zone de saisie ET enregistre le
  // brouillon de la conversation ouverte. Passe par activeMatchRef pour viser la bonne conversation.
  function changeMessageDraft(value) {
    const next = typeof value === "function" ? value(messageDraft) : value; // le sélecteur d'emoji passe une fonction
    setMessageDraft(next);
    if (currentUser && activeMatchRef.current) saveDraft(currentUser.id, activeMatchRef.current.id, next);
  }

  function sendMessage() {
    if (!messageDraft.trim() || !currentUser || !activeMatch) return;
    const text = messageDraft.trim();
    const replyToId = replyingTo?.id || null;
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setMessages((m) => [...m, {
      id: tempId,
      match_key: matchKey(currentUser.id, activeMatch.id),
      from_id: currentUser.id,
      kind: "text",
      text,
      media_path: null,
      media_meta: null,
      reply_to_id: replyToId,
      created_at: new Date().toISOString(),
      read_at: null,
      _status: "sending",
    }]);
    setMessageDraft("");
    clearDraft(currentUser.id, activeMatch.id);
    setReplyingTo(null);
    sendMessageText(text, tempId, replyToId);
  }

  // Utilisé pour répondre à une story (SocialShell) : contrairement à
  // sendMessage() ci-dessus, ne dépend pas de l'état activeMatch déjà à jour
  // (setActiveMatch est asynchrone — le lire juste après l'avoir appelé
  // donnerait l'ancienne valeur). openChat() charge d'abord la conversation
  // cible avant qu'on y ajoute le message.
  async function sendMessageTo(targetProfile, text) {
    const trimmed = text.trim();
    if (!currentUser || !targetProfile || !trimmed) return;
    await openChat(targetProfile);
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setMessages((m) => [...m, {
      id: tempId,
      match_key: matchKey(currentUser.id, targetProfile.id),
      from_id: currentUser.id,
      kind: "text",
      text: trimmed,
      media_path: null,
      media_meta: null,
      created_at: new Date().toISOString(),
      read_at: null,
      _status: "sending",
    }]);
    await insertMessageRow(
      { match_key: matchKey(currentUser.id, targetProfile.id), from_id: currentUser.id, kind: "text", text: trimmed },
      tempId
    );
  }

  // Transfert de message(s) vers une AUTRE conversation (menu d'un message ou
  // mode sélection). Les médias ne sont ni retéléchargés ni ré-uploadés : le
  // fichier est copié côté Storage (copy) vers le dossier de la conversation de
  // destination — la policy Storage d'INSERT vérifie déjà le like mutuel et
  // l'absence de blocage avec le destinataire, et le trigger des messages
  // applique les limites Premium comme pour un envoi normal. Envoi séquentiel
  // pour conserver l'ordre. Retourne { sent, failed } (jamais de rejet).
  async function forwardMessages(targetProfile, sourceMessages) {
    const list = (sourceMessages || []).filter((src) => src && !src.deleted_at && src.kind !== "event").slice(0, 10);
    if (!currentUser || !targetProfile || list.length === 0) return { sent: 0, failed: sourceMessages?.length || 0 };
    const targetKey = matchKey(currentUser.id, targetProfile.id);
    let sent = 0;
    let failed = 0;
    let lastError = null;
    for (const src of list) {
      let copiedPath = null;
      try {
        const row = { match_key: targetKey, from_id: currentUser.id, kind: src.kind, text: null, media_path: null, media_meta: null };
        if (src.kind === "text") {
          row.text = src.text;
          row.media_meta = { forwarded: true };
        } else if (src.kind === "sticker") {
          row.media_meta = { ...(src.media_meta || {}), forwarded: true };
        } else {
          if (!src.media_path) throw new Error("Média indisponible");
          const ext = String(src.media_path).split(".").pop() || "bin";
          copiedPath = `${targetKey}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const { error: copyError } = await supabase.storage.from(MEDIA_BUCKET).copy(src.media_path, copiedPath);
          if (copyError) throw copyError;
          row.media_path = copiedPath;
          row.media_meta = { ...(src.media_meta || {}), forwarded: true };
        }
        const { error: insError } = await supabase.from("messages").insert(row);
        if (insError) throw insError;
        sent += 1;
      } catch (e) {
        console.error(e);
        failed += 1;
        lastError = e;
        // Fichier copié mais message refusé : pas de fichier orphelin.
        if (copiedPath) supabase.storage.from(MEDIA_BUCKET).remove([copiedPath]).catch(() => {});
      }
    }
    if (sent > 0) hapticLight();
    if (failed > 0 && sent === 0) setError(friendlyDbError(lastError) || "Impossible de transférer ce message.");
    return { sent, failed };
  }

  // Un sticker n'implique jamais d'upload — la carte affichée dans le
  // sélecteur EST déjà l'aperçu, donc l'envoi est instantané.
  async function sendStickerMessage(sticker) {
    if (!currentUser || !activeMatch) return;
    const key = matchKey(currentUser.id, activeMatch.id);
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const media_meta = { emoji: sticker.emoji, caption: sticker.caption || null, gradient: sticker.gradient };
    // Bug corrigé : un sticker envoyé pendant qu'on répond à un message
    // perdait silencieusement le reply_to_id (jamais transmis à l'insert) et
    // le bandeau "Réponse à…" restait affiché comme si de rien n'était.
    const replyToId = replyingTo?.id || null;
    setMessages((m) => [...m, {
      id: tempId,
      match_key: key,
      from_id: currentUser.id,
      kind: "sticker",
      text: null,
      media_path: null,
      media_meta,
      reply_to_id: replyToId,
      created_at: new Date().toISOString(),
      read_at: null,
      _status: "sending",
    }]);
    setReplyingTo(null);
    await insertMessageRow(
      { match_key: key, from_id: currentUser.id, kind: "sticker", text: null, media_path: null, media_meta, reply_to_id: replyToId },
      tempId
    );
  }

  // Envoie une photo/vidéo/audio/fichier avec progression réelle.
  // tempIdOverride est fourni lors d'un "Réessayer" — dans ce cas le
  // message optimiste existe déjà (avec _file), on ne le recrée pas.
  async function sendMediaMessage(file, kind, tempIdOverride, extraMeta) {
    if (!currentUser || !activeMatch) return;
    const validation = await validateMediaFile(file, kind);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    // Bug corrigé à l'audit (même famille que uploadPhoto ci-dessus) : une
    // photo envoyée en message partait toujours en taille originale, jamais
    // compressée comme les images du fil (PostsFeed.jsx) — les vidéos ne
    // sont volontairement jamais touchées (voir imageCompression.js).
    if (kind === "image") file = await compressImageIfNeeded(file, 1600);
    const key = matchKey(currentUser.id, activeMatch.id);
    const tempId = tempIdOverride || `temp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // Un « Réessayer » reprend les métadonnées du message optimiste (durée et
    // forme d'onde d'un vocal) : les recalculer ici les perdrait, le fichier
    // seul ne les porte pas.
    const previousMeta = tempIdOverride ? messagesRef.current.find((msg) => msg.id === tempIdOverride)?.media_meta : null;
    const media_meta = { ...(previousMeta || {}), ...(extraMeta || {}), original_name: file.name, mime: file.type, size: file.size };
    // Dimensions finales d'une photo (connues quand compressImageIfNeeded l'a
    // réduite) : la bulle réserve la place de l'image avant son chargement
    // (aspect-ratio) au lieu de sauter quand elle arrive.
    const imageSize = kind === "image" ? getProcessedImageSize(file) : null;
    if (imageSize) { media_meta.width = imageSize.width; media_meta.height = imageSize.height; }
    // Bug corrigé (même cause que sendStickerMessage) : un média envoyé en
    // réponse à un message perdait le reply_to_id. Pour un "Réessayer"
    // (tempIdOverride fourni), le message optimiste existe déjà — on reprend
    // son reply_to_id au lieu de le recalculer depuis replyingTo (qui a pu
    // changer ou être vidé entre-temps).
    const replyToId = tempIdOverride
      ? messagesRef.current.find((msg) => msg.id === tempId)?.reply_to_id || null
      : replyingTo?.id || null;

    if (tempIdOverride) {
      setMessages((m) => m.map((msg) => (msg.id === tempId ? { ...msg, _status: "uploading", _progress: 0 } : msg)));
    } else {
      setMessages((m) => [...m, {
        id: tempId,
        match_key: key,
        from_id: currentUser.id,
        kind,
        text: null,
        media_path: null,
        media_meta,
        reply_to_id: replyToId,
        created_at: new Date().toISOString(),
        read_at: null,
        _status: "uploading",
        _progress: 0,
        _file: file, // local uniquement — jamais envoyé à Supabase (voir insertMessageRow)
      }]);
      setReplyingTo(null);
    }

    // Renvoi d'un média dont l'INSERT a échoué de façon incertaine : le fichier
    // est DÉJÀ dans Storage (voir insertMessageRow), on le réutilise au lieu de
    // le ré-uploader (données mobiles) — et l'INSERT ne crée alors jamais de
    // second fichier orphelin ni de doublon (vérification du fantôme d'abord).
    const reusedPath = tempIdOverride ? messagesRef.current.find((msg) => msg.id === tempId)?._uploadedPath : undefined;
    const path = reusedPath || `${key}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extFromMime(file.type)}`;
    if (!reusedPath) {
      try {
        await uploadWithProgress({
          bucket: MEDIA_BUCKET,
          path,
          file,
          onProgress: (pct) => setMessages((m) => m.map((msg) => (msg.id === tempId ? { ...msg, _progress: pct } : msg))),
        });
      } catch (e) {
        console.error(e);
        setMessages((m) => m.map((msg) => (msg.id === tempId ? { ...msg, _status: "failed" } : msg)));
        return;
      }
    }

    const inserted = await insertMessageRow(
      { match_key: key, from_id: currentUser.id, kind, text: null, media_path: path, media_meta, reply_to_id: replyToId },
      tempId
    );
    if (inserted === false) {
      // Upload Storage réussi mais INSERT définitivement refusé : jamais de
      // fichier orphelin. PAS pour un échec "ambiguous" (coupure pendant
      // l'INSERT) : la ligne existe peut-être, supprimer le fichier livrerait
      // un message avec une pièce jointe cassée — le renvoi le réutilise.
      supabase.storage.from(MEDIA_BUCKET).remove([path]).catch(() => {});
    }
  }

  // Retourne la promesse de l'envoi (bug corrigé — audit retrySend) : sans
  // ça, l'effet de reconnexion ci-dessous ne pouvait pas attendre qu'UN
  // renvoi soit terminé avant de déclencher le suivant. Plusieurs messages
  // en échec dans la même conversation étaient donc tous relancés en
  // parallèle : leurs INSERT arrivaient en base dans un ordre dépendant de
  // la course réseau, pas de l'ordre réel de composition — un message tapé
  // en second pouvait recevoir un created_at plus ancien que celui tapé en
  // premier, inversant leur ordre d'affichage pour les DEUX participants dès
  // le prochain rechargement (voir sortMessagesChronologically/
  // refreshMessages, qui trient uniquement sur created_at).
  function retrySend(msg) {
    if (msg._file) {
      return sendMediaMessage(msg._file, msg.kind, msg.id);
    }
    if (msg.kind === "sticker") {
      setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, _status: "sending" } : x)));
      return insertMessageRow(
        { match_key: msg.match_key, from_id: currentUser.id, kind: "sticker", text: null, media_path: null, media_meta: msg.media_meta, reply_to_id: msg.reply_to_id || null },
        msg.id
      );
    }
    setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, _status: "sending" } : x)));
    // Bug corrigé : le reply_to_id du message optimiste n'était jamais
    // repassé ici — réessayer un message-réponse en échec le renvoyait
    // comme un message normal, sans lien vers le message cité.
    return sendMessageText(msg.text, msg.id, msg.reply_to_id);
  }

  // Dégradation propre en cas de connexion instable (Baobab 3.0) : un message
  // resté en "failed" attendait jusqu'ici que l'utilisateur remarque le
  // bouton "Réessayer" et tape dessus. Dès que le navigateur signale un
  // retour en ligne (useOnlineStatus, déjà utilisé par ConnectivityBanner),
  // on relance automatiquement les messages en échec de la conversation
  // ouverte — même mécanisme que retrySend(), juste déclenché tout seul.
  //
  // Bug corrigé : ce même retour en ligne ne resynchronisait que les envois
  // en échec, jamais les messages REÇUS pendant la coupure. Le canal Realtime
  // (postgres_changes) ne rejoue pas les événements manqués pendant que le
  // websocket était déconnecté — Supabase ne garantit aucune livraison
  // différée. Résultat : si la conversation active recevait un message
  // pendant que le wifi/les données étaient coupés, il n'apparaissait jamais
  // tant que l'utilisateur ne rechargeait pas la page ou ne quittait/rouvrait
  // pas la conversation (seul openChat() appelle refreshMessages()). On
  // rappelle donc explicitement refreshMessages() ici pour la conversation
  // ouverte au moment de la reconnexion.
  //
  // Même raisonnement pour resyncSocialGraph() : les canaux "likes-received" /
  // "blocks-passes-own" ne rejouent pas non plus leurs événements manqués — un
  // like/match/blocage/passe reçu hors ligne ne se reflétait dans les listes et
  // compteurs qu'après un rechargement complet (la notification, elle,
  // s'affichait déjà via le resync notifications). Voir resyncSocialGraph().
  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
      return;
    }
    if (!wasOfflineRef.current) return; // pas une vraie reconnexion (ex. montage initial)
    wasOfflineRef.current = false;
    let alive = true;
    // Session utilisable ? (voir lib/sessionGuard.js) : si le jeton expiré n'a pas
    // pu être rafraîchi, les requêtes partiraient en anonyme (listes VIDES sous RLS,
    // refus d'insertion) — on saute ce rattrapage, le suivant réessaiera.
    const sessionReady = hasUsableSession(supabase);
    // _premiumBlocked exclu : un retour de wifi ne change ni la limite
    // gratuite ni le statut Premium, donc relancer ces envois-là échouerait
    // à l'identique (et re-uploaderait un média en pure perte) — voir le
    // commentaire dans insertMessageRow ci-dessus.
    const failed = messagesRef.current.filter((msg) => msg._status === "failed" && !msg._premiumBlocked);
    // Bug corrigé (audit retrySend) : "forEach" ne patiente pas entre deux
    // itérations — tous les messages en échec repartaient donc en parallèle.
    // Si plusieurs messages avaient échoué dans cette conversation pendant
    // la coupure, l'ordre dans lequel leurs INSERT atteignaient réellement
    // la base (et donc leur created_at, seul critère de tri — voir
    // sortMessagesChronologically) dépendait de la course réseau entre ces
    // requêtes concurrentes, pas de l'ordre dans lequel l'utilisateur les
    // avait composés : un message tapé en second pouvait doubler celui tapé
    // en premier, inversant leur ordre d'affichage pour les deux
    // participants dès le rechargement suivant. On les rejoue maintenant
    // un par un, dans l'ordre chronologique déjà garanti par "messages"
    // (retrySend() ne rejette jamais — ses erreurs sont déjà interceptées
    // plus bas et se traduisent par un nouveau "_status: failed" — donc
    // l'échec d'un renvoi n'empêche pas d'enchaîner sur le suivant).
    (async () => {
      if (!(await sessionReady) || !alive) return;
      for (const msg of failed) {
        // try/catch défensif : retrySend()/sendMediaMessage() interceptent
        // déjà leurs erreurs d'envoi, mais une étape non protégée en amont
        // (ex. compressImageIfNeeded sur une image corrompue) pourrait
        // encore rejeter — sans ce filet, ça romprait la boucle "for" et
        // laisserait tous les messages suivants bloqués en "failed" sans
        // même être retentés.
        try {
          await retrySend(msg);
        } catch (e) {
          console.error(e);
        }
      }
    })();
    sessionReady.then((ok) => {
    if (!ok || !alive) return;
    if (activeMatchRef.current) refreshMessages(activeMatchRef.current, { silent: true });
    // Bug corrigé (même famille que e7a7cdd/16d03ee/4fd74c8) : si le
    // chargement initial (loadAll — candidates, matches/likes/passes/
    // blocages, photos) avait échoué, rien ne le rejouait jamais ;
    // profiles/likePairs/passPairs/blockPairs/profilePhotos restaient
    // vides en permanence ("Découvrir" sans candidat, "Aucun match", 0
    // admirateur affichés à tort). On rejoue ici loadAll() en entier au
    // lieu du resync partiel habituel (qui n'aurait de toute façon pas
    // pu recharger candidates/photos), puisque loadAll() couvre déjà
    // lui-même le graphe social (fetchSocialGraph).
    if (session && loadAllFailedRef.current) {
      loadAll();
    } else {
      resyncSocialGraph(() => alive);
    }
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline]);

  // Rattrapage après une reprise (retour d'un onglet/app en veille > 60 s) : le
  // websocket Realtime a pu être coupé par le système SANS évènement `online`
  // (la connexion reste « en ligne »), donc ni les messages de la conversation
  // ouverte, ni les likes/matches/blocages reçus pendant la veille n'étaient
  // rattrapés. Même rattrapage borné que l'effet de reconnexion ci-dessus, sans
  // refaire le chargement initial complet (sauf si celui-ci avait échoué).
  // L'aperçu des conversations et les notifications sont rattrapés par
  // SocialShell.jsx (même signal). Les messages en échec NE sont PAS renvoyés
  // ici : sans coupure détectée, rien n'indique que ça réussirait, et le bouton
  // « Réessayer » reste disponible.
  useEffect(() => {
    if (resumeTick === 0) return;
    if (!session || !currentUserRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return; // l'évènement online prendra le relais
    let alive = true;
    hasUsableSession(supabase).then((ok) => {
      if (!ok || !alive) return;
      if (activeMatchRef.current) refreshMessages(activeMatchRef.current, { silent: true });
      if (loadAllFailedRef.current) loadAll();
      else resyncSocialGraph(() => alive);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeTick]);

  // Messages en direct + indicateur "en train d'écrire" pour la conversation active
  useEffect(() => {
    // on quitte une conversation : nettoyer les anciens canaux
    if (messagesChannelRef.current) {
      supabase.removeChannel(messagesChannelRef.current);
      messagesChannelRef.current = null;
    }
    if (typingChannelRef.current) {
      supabase.removeChannel(typingChannelRef.current);
      typingChannelRef.current = null;
    }
    if (reactionsChannelRef.current) {
      supabase.removeChannel(reactionsChannelRef.current);
      reactionsChannelRef.current = null;
    }
    setOtherTyping(false);
    if (!currentUser || !activeMatch) return;

    const key = matchKey(currentUser.id, activeMatch.id);

    const msgChannel = supabase
      .channel(`messages:${key}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `match_key=eq.${key}` },
        (payload) => {
          // Même correctif d'ordre chronologique qu'insertMessageRow ci-dessus
          // (lib/messageOrdering.js) : un ajout en fin de tableau suffisait
          // tant que les INSERT arrivaient dans l'ordre attendu, mais un
          // média à l'upload lent envoyé par l'AUTRE participant juste avant
          // un texte peut voir son propre événement Realtime INSERT arriver
          // après celui du texte — sans tri, ce média resterait affiché après
          // le texte ici alors qu'un rechargement (refreshMessages, trié par
          // created_at) l'afficherait avant.
          // dropGhostTemps : si cet écho est le vrai message d'un envoi resté en
          // échec « incertain » (coupure pendant l'envoi), on retire la bulle
          // d'échec pour ne pas afficher le même message deux fois.
          setMessages((prev) =>
            prev.some((m) => m.id === payload.new.id) ? prev : sortMessagesChronologically([...dropGhostTemps(prev, payload.new), payload.new])
          );
          if (payload.new.from_id !== currentUser.id) {
            // Le message est arrivé : « en train d'écrire… » n'a plus lieu d'être
            // (sinon il restait affiché jusqu'à 3 s sous un message déjà reçu).
            clearTimeout(typingTimeoutRef.current);
            setOtherTyping(false);
            markConversationRead(activeMatch);
          }
        }
      )
      .on(
        // Propage en direct read_at (coche "Lu") et deleted_at/deleted_for
        // (suppression) — sans ça, ces changements n'apparaissaient qu'après
        // avoir rouvert la conversation.
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "messages", filter: `match_key=eq.${key}` },
        (payload) => {
          setMessages((prev) => prev.map((m) => (m.id === payload.new.id ? { ...m, ...payload.new } : m)));
        }
      )
      .subscribe();
    messagesChannelRef.current = msgChannel;

    const typingChannel = supabase.channel(`typing:${key}`);
    typingChannel
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if (payload.user_id === currentUser.id) return; // ignorer sa propre frappe
        clearTimeout(typingTimeoutRef.current);
        if (payload.state === "idle") { setOtherTyping(false); return; }
        setOtherTyping(payload.state === "recording" ? "recording" : "typing");
        typingTimeoutRef.current = setTimeout(() => setOtherTyping(false), 3000);
      })
      .subscribe();
    typingChannelRef.current = typingChannel;

    // Pas de filtre serveur possible sur message_reactions (pas de colonne
    // match_key) : RLS (message_reactions_select) restreint déjà ce qui est
    // livré à ce qui appartient à mes propres conversations, donc on filtre
    // juste ici sur les messages actuellement chargés.
    const reactionsChannel = supabase
      .channel(`reactions:${key}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "message_reactions" },
        (payload) => {
          setMessages((prevMessages) => {
            if (!prevMessages.some((m) => m.id === payload.new.message_id)) return prevMessages;
            setReactionsByMessageId((prev) => {
              const list = prev[payload.new.message_id] || [];
              if (list.some((r) => r.profile_id === payload.new.profile_id && r.emoji === payload.new.emoji)) return prev;
              return { ...prev, [payload.new.message_id]: [...list, payload.new] };
            });
            return prevMessages;
          });
        }
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "message_reactions" },
        (payload) => {
          setReactionsByMessageId((prev) => {
            const list = prev[payload.old.message_id];
            if (!list) return prev;
            return { ...prev, [payload.old.message_id]: list.filter((r) => !(r.profile_id === payload.old.profile_id && r.emoji === payload.old.emoji)) };
          });
        }
      )
      .subscribe();
    reactionsChannelRef.current = reactionsChannel;

    return () => {
      if (messagesChannelRef.current) supabase.removeChannel(messagesChannelRef.current);
      if (typingChannelRef.current) supabase.removeChannel(typingChannelRef.current);
      if (reactionsChannelRef.current) supabase.removeChannel(reactionsChannelRef.current);
      clearTimeout(typingTimeoutRef.current);
    };
  }, [currentUser, activeMatch]);

  // Détection en direct d'un match "passif" : je t'ai déjà liké, et c'est toi
  // qui viens de me liker en retour pendant que ma session est restée
  // ouverte. handleLike() ne couvre que l'autre sens (je te like alors que tu
  // m'avais déjà liké avant), via une lecture directe en base — voir le
  // commentaire dans handleLike(). Sans cet abonnement, ce match bien réel
  // côté serveur ne se reflétait jamais dans l'UI (ni modale de célébration,
  // ni liste des matches à jour) avant un rechargement complet de la page.
  useEffect(() => {
    if (likesChannelRef.current) {
      supabase.removeChannel(likesChannelRef.current);
      likesChannelRef.current = null;
    }
    if (!currentUser) return;

    const channel = supabase
      .channel(`likes-received:${currentUser.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "likes", filter: `to_id=eq.${currentUser.id}` },
        (payload) => {
          const fromId = payload.new.from_id;
          const isBlocked = blockPairsRef.current.some(
            (b) => (b.from_id === currentUser.id && b.to_id === fromId) || (b.from_id === fromId && b.to_id === currentUser.id)
          );
          if (isBlocked) return; // même logique que getMatches() : un match avec une personne bloquée ne doit pas apparaître
          const alreadyMutual = likePairsRef.current.some((l) => l.from_id === currentUser.id && l.to_id === fromId);
          const isNewIncomingLike = !likePairsRef.current.some((l) => l.from_id === fromId && l.to_id === currentUser.id);
          setLikePairs((prev) =>
            prev.some((l) => l.from_id === fromId && l.to_id === currentUser.id) ? prev : [...prev, { from_id: fromId, to_id: currentUser.id }]
          );
          // Compteur "qui m'a aimé" sans identité (voir admirersCount plus
          // haut) : mis à jour tout de suite même pour un compte gratuit,
          // contrairement au profil complet ci-dessous.
          if (isNewIncomingLike && !alreadyMutual) {
            setAdmirersCount((c) => c + 1);
          }
          // Le profil complet de qui vient de me liker ne doit rejoindre
          // likerProfilesRaw (liste "Qui m'a aimé"/matches) que si le
          // serveur l'autorise — get_liker_profile_reveal() (voir
          // supabase-premium-admirers-reveal-fix.sql) renvoie le profil pour
          // un match mutuel ou un compte Premium, sinon null. Avant ce
          // correctif, un select("*") direct sur "profiles" ici renvoyait
          // toujours le profil complet dès qu'un nouveau like arrivait en
          // direct, peu importe le statut Premium du destinataire — la même
          // fuite que dans loadAll(), juste sur le chemin realtime.
          (async () => {
            const { data: fromProfile } = await supabase.rpc("get_liker_profile_reveal", { p_from_id: fromId });
            if (!fromProfile) return;
            setLikerProfilesRaw((prev) => (prev.some((p) => p.id === fromId) ? prev : [fromProfile, ...prev]));
            if (alreadyMutual) {
              pushMatchNotice(fromProfile);
              trackActivation(currentUser.id, "first_match");
            }
          })();
        }
      )
      // Bug corrigé (audit sessions multiples) : un like ENVOYÉ (handleLike)
      // ou retiré (handleUnlike) ne met à jour likePairs que localement, sur
      // l'onglet/appareil qui a fait l'action — jamais rediffusé. Un même
      // compte ouvert sur deux appareils (ou deux onglets) voyait donc encore
      // un profil déjà liké depuis l'autre appareil comme "pas encore liké"
      // (hasLiked() stale) : il restait proposé dans la pile Découvrir, et un
      // second like dessus échouait silencieusement côté serveur (contrainte
      // unique from_id/to_id) avec juste un message d'erreur générique,
      // laissant l'appareil B durablement désynchronisé sans jamais se
      // corriger avant un rechargement complet. idempotent via les mêmes
      // gardes `.some()`/`.filter()` que handleLike/handleUnlike : sans effet
      // si l'événement provient de CETTE session (déjà appliqué localement).
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "likes", filter: `from_id=eq.${currentUser.id}` },
        (payload) => {
          const toId = payload.new.to_id;
          setLikePairs((prev) =>
            prev.some((l) => l.from_id === currentUser.id && l.to_id === toId) ? prev : [...prev, { from_id: currentUser.id, to_id: toId }]
          );
        }
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "likes", filter: `from_id=eq.${currentUser.id}` },
        (payload) => {
          const toId = payload.old.to_id;
          setLikePairs((prev) => prev.filter((l) => !(l.from_id === currentUser.id && l.to_id === toId)));
          // Bug corrigé (audit unmatch, 30 sept. 2026) : contrairement aux
          // handlers "blocks" ci-dessous (qui appellent déjà
          // setActiveMatch(null) quand la personne affichée vient d'être
          // bloquée), ce handler ne fermait jamais la conversation ouverte
          // quand le match qui la sous-tend vient de se rompre sur CETTE
          // session (autre onglet/appareil ayant appelé confirmUnmatch(), ou
          // handleUnlike() retirant mon propre like). La conversation restait
          // affichée comme active : envoyer un message y échouait ensuite
          // silencieusement (policy INSERT sur "messages" exige un like
          // mutuel encore présent — supabase-audit-fixes.sql), affichant
          // "Impossible d'envoyer le message. Réessayer" en boucle sans que
          // "Réessayer" ne puisse jamais aboutir.
          if (activeMatchRef.current?.id === toId) setActiveMatch(null);
          dismissMatchNoticeFor(toId);
        }
      )
      // Bug corrigé (audit "explication du score"/unlike côté récepteur) :
      // aucun des écouteurs ci-dessus ne couvrait le retrait d'un like REÇU
      // (quelqu'un qui m'avait aimé·e retire son like, ex. via handleUnlike
      // sur son propre appareil) — seul le retrait d'un like ENVOYÉ par moi
      // était répercuté. likePairs gardait donc une entrée fantôme {from:
      // eux, to: moi} jusqu'à un rechargement complet de la page. Deux
      // conséquences concrètes : 1) "Qui m'a aimé" (AdmirersModal) continuait
      // d'afficher cette personne après qu'elle a retiré son like ; 2) si je
      // cliquais "Aimer en retour" dessus (onLikeBack → handleLike), mon like
      // s'ajoutait bien en base mais handleLike() ne trouve alors aucune
      // réciproque côté serveur (déjà supprimée) et ne déclenche donc pas la
      // modale de match — pourtant getMatches()/getMatches()-dépendants
      // (rendus ailleurs) continuaient de lire le likePairs local, où
      // l'entrée fantôme {from: eux, to: moi} rendait la paire "mutuelle" :
      // un faux match apparaissait dans ma liste de conversations alors
      // qu'aucune ligne "likes" réciproque n'existe plus en base.
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "likes", filter: `to_id=eq.${currentUser.id}` },
        (payload) => {
          const fromId = payload.old.from_id;
          const wasMutual = likePairsRef.current.some((l) => l.from_id === currentUser.id && l.to_id === fromId);
          setLikePairs((prev) => prev.filter((l) => !(l.from_id === fromId && l.to_id === currentUser.id)));
          // Symétrique de l'incrément dans le handler INSERT ci-dessus :
          // admirersCount ne compte que les likes à sens unique, donc un
          // match mutuel qui se délite (l'autre personne me retire son
          // like alors que je l'avais aimée aussi) ne doit pas décrémenter
          // ce compteur, qui ne l'incluait déjà pas.
          if (!wasMutual) {
            setAdmirersCount((c) => Math.max(0, c - 1));
          }
          // Bug corrigé (audit unmatch, 30 sept. 2026) : c'est CE handler qui
          // reçoit l'événement quand c'est l'AUTRE personne qui vient de
          // rompre le match (confirmUnmatch() appelé depuis son appareil à
          // elle supprime aussi la ligne "likes" from=elle/to=moi, capturée
          // ici). Sans ce garde, ma conversation avec elle restait affichée
          // comme active de mon côté — même symptôme et même correctif que le
          // handler "from_id=eq.moi" ci-dessus (voir son commentaire), et même
          // principe déjà appliqué à "blocks" juste en dessous
          // (activeMatchRef.current?.id === fromId/toId → setActiveMatch(null)
          // en temps réel des DEUX côtés).
          if (activeMatchRef.current?.id === fromId) setActiveMatch(null);
          dismissMatchNoticeFor(fromId);
        }
      )
      .subscribe();
    likesChannelRef.current = channel;

    return () => {
      if (likesChannelRef.current) {
        supabase.removeChannel(likesChannelRef.current);
        likesChannelRef.current = null;
      }
    };
  }, [currentUser?.id]);

  // Même famille de bug que le canal "likes" ci-dessus (audit sessions
  // multiples), appliquée à "blocks" et "passes" : un blocage/passe fait sur
  // un autre appareil/onglet du même compte ne se répercutait jamais ici —
  // blockPairs/passPairs (et hasBlocked/hasPassed qui en dépendent) ne
  // provenaient que du chargement initial (loadAll) et des mises à jour
  // locales de performBlock/handleUnblock/handlePass. Le blocage est le cas
  // le plus sensible : tant que l'autre session n'était pas rechargée, une
  // personne bloquée depuis l'appareil A restait affichée comme non bloquée
  // sur l'appareil B (toujours proposée dans Découvrir, bouton "Bloquer" au
  // lieu de "Débloquer" dans son profil). Écouteurs idempotents (mêmes
  // gardes `.some()`/suppression que les fonctions locales) : sans effet si
  // l'événement provient de CETTE session.
  useEffect(() => {
    if (!currentUser) return;
    const channel = supabase
      .channel(`blocks-passes-own:${currentUser.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "blocks", filter: `from_id=eq.${currentUser.id}` },
        (payload) => {
          const toId = payload.new.to_id;
          setBlockPairs((prev) => (prev.some((b) => b.from_id === currentUser.id && b.to_id === toId) ? prev : [...prev, { from_id: currentUser.id, to_id: toId }]));
          if (activeMatchRef.current?.id === toId) setActiveMatch(null);
          dismissMatchNoticeFor(toId);
          (async () => {
            // select(OTHER_PROFILE_COLUMNS) et non select("*") (même correctif
            // que loadAll() ci-dessus — voir le commentaire sur
            // OTHER_PROFILE_COLUMNS en haut du fichier) : le profil bloqué ici
            // est TOUJOURS celui d'un autre utilisateur (from_id = moi).
            const { data } = await supabase.from("profiles").select(OTHER_PROFILE_COLUMNS).eq("id", toId).maybeSingle();
            if (!data) return;
            setBlockedProfilesRaw((prev) => (prev.some((p) => p.id === toId) ? prev : [...prev, data]));
          })();
        }
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "blocks", filter: `from_id=eq.${currentUser.id}` },
        (payload) => {
          const toId = payload.old.to_id;
          setBlockPairs((prev) => prev.filter((pair) => !(pair.from_id === currentUser.id && pair.to_id === toId)));
          setBlockedProfilesRaw((prev) => prev.filter((p) => p.id !== toId));
        }
      )
      // Bug corrigé (audit confidentialité/cohérence du blocage, 25 sept.
      // 2026) : les deux écouteurs ci-dessus ne couvrent que MES PROPRES
      // blocages (filter from_id=eq.moi), pour synchroniser mes autres
      // sessions/appareils. Mais quand c'est QUELQU'UN D'AUTRE qui me bloque
      // (ou me débloque), to_id = moi, from_id = son id — aucun des filtres
      // ci-dessus ne matche, donc mon blockPairs local ne l'apprenait jamais
      // avant un rechargement complet de la page. Concrètement : Alice
      // bloque Bob pendant que Bob a encore la conversation ouverte
      // (activeMatch = Alice) → côté Bob, rien ne se passe en direct : la
      // conversation reste affichée comme active, Alice reste visible dans
      // ses matches/Découvrir, et un message envoyé échoue seulement au
      // niveau de la policy RLS (déjà bloquée côté serveur, voir
      // supabase-scale-security.sql), sans que l'UI ne se remette à jour
      // toute seule. hasBlocked()/getMatches()/getAdmirers()/candidates
      // savent déjà lire une ligne {from_id: autre, to_id: moi} dans
      // blockPairs (chargée dans les deux sens par fetchSocialGraph au
      // login) — il ne manquait que sa mise à jour en temps réel ici.
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "blocks", filter: `to_id=eq.${currentUser.id}` },
        (payload) => {
          const fromId = payload.new.from_id;
          setBlockPairs((prev) => (prev.some((b) => b.from_id === fromId && b.to_id === currentUser.id) ? prev : [...prev, { from_id: fromId, to_id: currentUser.id }]));
          if (activeMatchRef.current?.id === fromId) setActiveMatch(null);
          dismissMatchNoticeFor(fromId);
        }
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "blocks", filter: `to_id=eq.${currentUser.id}` },
        (payload) => {
          const fromId = payload.old.from_id;
          setBlockPairs((prev) => prev.filter((pair) => !(pair.from_id === fromId && pair.to_id === currentUser.id)));
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "passes", filter: `from_id=eq.${currentUser.id}` },
        (payload) => {
          const toId = payload.new.to_id;
          setPassPairs((prev) => (prev.some((p) => p.from_id === currentUser.id && p.to_id === toId) ? prev : [...prev, { from_id: currentUser.id, to_id: toId }]));
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [currentUser?.id]);

  // state : "typing" (frappe, défaut) | "recording" (message vocal en cours) |
  // "idle" (arrêt explicite : le correspondant efface l'indicateur tout de suite
  // au lieu d'attendre l'expiration de 3 s). La frappe est limitée à un envoi
  // toutes les 2 s : un événement Realtime PAR TOUCHE saturait le canal
  // (quotas Supabase) pour un indicateur qui dure 3 s de toute façon.
  function broadcastTyping(state = "typing") {
    if (!currentUser || !typingChannelRef.current) return;
    if (currentUser.show_read_receipts === false) return; // même réglage que les indicateurs de lecture
    const now = Date.now();
    if (state === "typing" && now - lastTypingSentRef.current < TYPING_BROADCAST_INTERVAL_MS) return;
    lastTypingSentRef.current = state === "idle" ? 0 : now;
    typingChannelRef.current.send({
      type: "broadcast",
      event: "typing",
      payload: { user_id: currentUser.id, state },
    });
  }

  // Toggle : si je réagis déjà avec cet emoji sur ce message, je le retire.
  async function toggleReaction(message, emoji) {
    if (!currentUser) return;
    // Une seule réaction par personne et par message (voir lib/reactionToggle.js) :
    // choisir un autre emoji REMPLACE la réaction précédente.
    const plan = planReactionToggle(reactionsByMessageId[message.id] || [], currentUser.id, emoji);
    try {
      setReactionsByMessageId((prev) => ({
        ...prev,
        [message.id]: plan.next.map((r) => (r.message_id ? r : { ...r, message_id: message.id })),
      }));
      if (plan.removeEmojis.length) {
        const { error: delError } = await supabase
          .from("message_reactions")
          .delete()
          .eq("message_id", message.id)
          .eq("profile_id", currentUser.id)
          .in("emoji", plan.removeEmojis);
        if (delError) throw delError;
      }
      if (plan.addEmoji) {
        const { error: insError } = await supabase
          .from("message_reactions")
          .insert({ message_id: message.id, profile_id: currentUser.id, emoji: plan.addEmoji });
        if (insError) throw insError;
      }
    } catch (e) {
      console.error(e);
      // Resynchronise depuis la source de vérité en cas d'échec.
      loadReactionsFor([message.id]);
    }
  }

  // "Pour tout le monde" : soft delete, la ligne reste (audit) mais le
  // contenu est masqué à l'affichage pour tous via deleted_at (voir trigger
  // enforce_message_update_rules côté DB — seul l'auteur peut y toucher).
  async function deleteMessageForEveryone(message) {
    if (!currentUser) return;
    // On garde les valeurs précédentes pour pouvoir annuler la mise à jour
    // optimiste si le trigger DB rejette l'UPDATE (sinon le message reste
    // affiché "supprimé" localement alors qu'il ne l'est pas vraiment côté
    // serveur, et l'autre participant continue de le voir intact).
    const prevDeletedAt = message.deleted_at;
    const prevDeletedBy = message.deleted_by;
    setMessages((m) => m.map((x) => (x.id === message.id ? { ...x, deleted_at: new Date().toISOString(), deleted_by: currentUser.id } : x)));
    try {
      const { error: delError } = await supabase
        .from("messages")
        .update({ deleted_at: new Date().toISOString(), deleted_by: currentUser.id })
        .eq("id", message.id);
      if (delError) throw delError;
      // Le serveur a remplacé le contenu (SQL-27) : le fichier d'une pièce jointe, lui, reste dans le
      // bucket privé (SQL ne peut pas supprimer un objet Storage). L'expéditeur y a droit : on le retire
      // au mieux, sans jamais faire échouer la suppression si ça rate.
      if (message.media_path && ["image", "video", "audio", "file"].includes(message.kind)) {
        try {
          Promise.resolve(supabase.storage.from("chat-media").remove([message.media_path])).catch(() => {});
        } catch { /* meilleur effort */ }
      }
    } catch (e) {
      console.error(e);
      setMessages((m) => m.map((x) => (x.id === message.id ? { ...x, deleted_at: prevDeletedAt, deleted_by: prevDeletedBy } : x)));
      // Délai de suppression dépassé (vérifié par le serveur avec sa propre horloge) : message exact.
      const friendly = friendlyDbError(e);
      setError(friendly && /délai/i.test(friendly) ? friendly : "Impossible de supprimer ce message.");
    }
  }

  // "Pour moi" : ajoute mon id à deleted_for, masqué uniquement de mon côté.
  async function deleteMessageForMe(message) {
    if (!currentUser) return;
    const prevDeletedFor = message.deleted_for || [];
    const nextDeletedFor = [...prevDeletedFor, currentUser.id];
    setMessages((m) => m.map((x) => (x.id === message.id ? { ...x, deleted_for: nextDeletedFor } : x)));
    try {
      const { error: delError } = await supabase
        .from("messages")
        .update({ deleted_for: nextDeletedFor })
        .eq("id", message.id);
      if (delError) throw delError;
    } catch (e) {
      console.error(e);
      setMessages((m) => m.map((x) => (x.id === message.id ? { ...x, deleted_for: prevDeletedFor } : x)));
      setError("Impossible de masquer ce message.");
    }
  }

  // ---------------- RENDER ----------------

  if (updateState.mandatory) {
    return <UpdateNotice mandatory info={updateState.info} onReload={handleUpdateReload} />;
  }

  // Page publique « Suppression de compte » (URL à fournir à Google Play, utile à Apple) :
  // affichée quelle que soit la session — contrairement aux autres pages publiques, une
  // personne déjà connectée doit aussi pouvoir la lire (elle n'est donc pas dans
  // PUBLIC_ONLY_PATHS, qui renvoie les comptes connectés vers « / »).
  if (pathname === "/suppression-compte") return lazyScreen(<DeleteAccountPage navigate={navigate} />);

  if (view === "loading" || view === "checking-profile" || session === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "var(--bb-bg)" }}>
        {/* Bandeau hors ligne aussi pendant le chargement initial : sans lui, un lancement sans réseau montrait un simple spinner muet. */}
        <div className="fixed top-0 inset-x-0 z-[95] bb-banner-stack"><ConnectivityBanner /></div>
        <HorizonLoader />
      </div>
    );
  }

  // Voir profileLoadError plus haut : échec réseau de la requête "mon
  // propre profil", distinct d'un compte réellement inexistant — on
  // n'envoie jamais ce cas vers l'onboarding.
  if (view === "profile-load-error") {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "var(--bb-bg)" }}>
        <div className="fixed top-0 inset-x-0 z-[95] bb-banner-stack"><ConnectivityBanner /></div>
        <div className="bb-card p-8 max-w-sm w-full text-center">
          <div className="text-4xl mb-3">⚠️</div>
          <h1 className="text-lg font-black" style={{ color: "var(--bb-text)" }}>Impossible de charger ton profil</h1>
          <p className="text-sm mt-3" style={{ color: "rgba(var(--bb-text-rgb),0.7)" }}>
            {profileLoadError || "Une erreur réseau est survenue."} Ton compte est intact, réessaie dans un instant.
          </p>
          <button onClick={handleRetryProfileLoad} className="w-full mt-6 py-3 rounded-full text-sm font-bold text-white" style={{ background: C.navy }}>
            Réessayer
          </button>
          <button onClick={() => handleSignOut().then(() => navigate("/connexion"))} className="w-full mt-2 py-3 rounded-full text-sm font-bold" style={{ color: "var(--bb-text-faint)" }}>
            Se déconnecter
          </button>
        </div>
      </div>
    );
  }

  if (view === "auth") {
    // sessionExpired (voir sa déclaration plus haut) force l'affichage direct
    // du formulaire plutôt que la page vitrine : sans ça, un décrochage de
    // session survenu pendant l'utilisation de l'app (pathname toujours "/",
    // aucune route interne ne le change) retomberait sur LandingPage sans
    // aucune explication.
    const showAuthForm = justVerified || authLinkError || sessionExpired || pathname === "/connexion" || pathname === "/inscription";
    if (!showAuthForm) {
      if (pathname === "/a-propos") return lazyScreen(<AboutPage navigate={navigate} />);
      if (pathname === "/confidentialite") return lazyScreen(<PrivacyPage navigate={navigate} />);
      if (pathname === "/conditions") return lazyScreen(<TermsPage navigate={navigate} />);
      return <LandingPage onLogin={() => navigate("/connexion")} onSignup={() => navigate("/inscription")} navigate={navigate} />;
    }
    return lazyScreen(
      <Auth
        initialMode={pathname === "/inscription" ? "signup" : "signin"}
        onGoHome={() => navigate("/")}
        justVerified={justVerified}
        onAcknowledgeVerified={() => setJustVerified(false)}
        sessionExpired={sessionExpired}
        onDismissSessionExpired={() => setSessionExpired(false)}
        authLinkError={authLinkError}
        onDismissLinkError={() => setAuthLinkError(null)}
      />
    );
  }

  if (view === "update-password") {
    return lazyScreen(<UpdatePasswordScreen onDone={() => setView("checking-profile")} onSignOut={signOutWithoutExpiredBanner} />);
  }

  if (view === "banned" || view === "suspended") {
    const isBanned = view === "banned";
    const reason = isBanned ? currentUser?.ban_reason : currentUser?.suspend_reason;
    const until = currentUser?.suspended_until ? new Date(currentUser.suspended_until) : null;
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "var(--bb-bg)" }}>
        <div className="bb-card p-8 max-w-sm w-full text-center">
          <div className="text-4xl mb-3">{isBanned ? "🚫" : "⏸️"}</div>
          <h1 className="text-lg font-black" style={{ color: "var(--bb-text)" }}>
            {isBanned ? "Compte banni" : "Compte suspendu"}
          </h1>
          <p className="text-sm mt-3" style={{ color: "rgba(var(--bb-text-rgb),0.7)" }}>
            {isBanned
              ? "Ton compte a été banni de Baobab suite à une violation des règles de la communauté."
              : `Ton compte est temporairement suspendu${until ? ` jusqu'au ${formatLongDate(currentUser.suspended_until)} à ${until.toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" })}` : ""}.`}
          </p>
          {reason && (
            <p className="text-sm mt-2 rounded-xl p-3" style={{ background: "rgba(var(--bb-text-rgb),0.05)", color: "var(--bb-text-faint)" }}>
              Motif : {reason}
            </p>
          )}
          <AppealPanel />
          <button onClick={() => handleSignOut().then(() => navigate("/connexion"))} className="w-full mt-6 py-3 rounded-full text-sm font-bold text-white" style={{ background: C.navy }}>
            Se déconnecter
          </button>
        </div>
      </div>
    );
  }

  if (locationGateBlocked) {
    return (
      <LocationRequiredGate
        onRetry={handleRetryLocationGate}
        retrying={locationGateRetrying}
        error={locationGateError}
        onSignOut={() => handleSignOut().then(() => navigate("/connexion"))}
      />
    );
  }

  if (currentUser && ["feed", "stories", "profile", "discover", "matches"].includes(view)) {
    return (
      <>
        <div className="sticky top-0 z-[95] flex flex-col bb-banner-stack">
          <ConnectivityBanner />
          <AccountDeletionBanner currentUser={currentUser} onCancelled={handleCancelAccountDeletion} />
        </div>
        <UpdateNotice recommended={updateState.recommended} info={updateState.info} onReload={handleUpdateReload} onDismiss={handleUpdateDismiss} />
        <SocialShell
          updateAvailable={updateState.mandatory || updateState.recommended}
          initialTab={initialSocialTab}
          deepLink={pendingDeepLink}
          onDeepLinkHandled={() => setPendingDeepLink(null)}
          justSubscribed={justSubscribed}
          onJustSubscribedHandled={() => setJustSubscribed(false)}
          currentUser={currentUser}
          setView={setView}
          handleSignOut={handleSignOut}
          onError={setError}
          myLocation={myLocation}
          discoverGateBlocked={discoverGateBlocked}
          myPlatformRole={myPlatformRole}
          candidates={candidates}
          getMatches={getMatches}
          getAdmirers={getAdmirers}
          admirersCount={admirersCount}
          openChat={openChat}
          closeChat={closeChat}
          handleLike={handleLike}
          handleUnlike={handleUnlike}
          hasLiked={hasLiked}
          handlePass={handlePass}
          profilePhotos={profilePhotos}
          openEditProfile={openEditProfile}
          setReportTarget={setReportTarget}
          handleBlock={requestBlock}
          handleUnmatch={handleUnmatch}
          blockedIds={blockedIds}
          profiles={profiles}
          handleSavePreferences={handleSavePreferences}
          activeMatch={activeMatch}
          messages={messages}
          hasMoreHistory={hasMoreHistory}
          loadingOlder={loadingOlder}
          onLoadOlder={loadOlderMessages}
          messageDraft={messageDraft}
          setMessageDraft={changeMessageDraft}
          broadcastTyping={broadcastTyping}
          sendMessage={sendMessage}
          sendMessageTo={sendMessageTo}
          sendStickerMessage={sendStickerMessage}
          sendMediaMessage={sendMediaMessage}
          retrySend={retrySend}
          otherTyping={otherTyping}
          setSettingsOpen={setSettingsOpen}
          replyingTo={replyingTo}
          setReplyingTo={setReplyingTo}
          reactionsByMessageId={reactionsByMessageId}
          toggleReaction={toggleReaction}
          deleteMessageForMe={deleteMessageForMe}
          deleteMessageForEveryone={deleteMessageForEveryone}
          forwardMessages={forwardMessages}
          showSuccessNotice={showSuccessNotice}
        />
        {matchNotice && (
          <ChunkErrorBoundary>
            <Suspense fallback={null}>
              <MatchCelebrationModal
                match={matchNotice}
                currentUser={currentUser}
                onStartChat={() => { const m = matchNotice; setMatchNoticeQueue((q) => q.slice(1)); openChat(m); }}
                onDismiss={() => setMatchNoticeQueue((q) => q.slice(1))}
              />
            </Suspense>
          </ChunkErrorBoundary>
        )}
        {successNotice && (
          <div className="fixed left-1/2 -translate-x-1/2 z-[95] px-4 py-3 rounded-2xl text-sm font-semibold text-white shadow-xl" style={{ background: C.primary, bottom: "calc(6rem + env(safe-area-inset-bottom, 0px))" }}>
            {successNotice}
          </div>
        )}
        {error && (
          <div role="alert" className="fixed left-1/2 -translate-x-1/2 z-[95] flex items-center gap-3 px-4 py-3 rounded-2xl text-sm font-semibold shadow-xl max-w-[92vw]" style={{ top: "calc(1rem + env(safe-area-inset-top, 0px))", background: "var(--bb-surface-2)", border: "1px solid var(--bb-border)", color: C.coralText }}>
            <span>{error}</span>
            <button onClick={() => setError("")} aria-label="Fermer le message d'erreur" className="bb-hit text-xs font-bold underline flex-shrink-0">Fermer</button>
          </div>
        )}
        <AppModals
          reportTarget={reportTarget}
          setReportTarget={setReportTarget}
          reportReason={reportReason}
          setReportReason={setReportReason}
          reportCategory={reportCategory}
          setReportCategory={setReportCategory}
          reportSending={reportSending}
          reportSubmitted={reportSubmitted}
          submitReport={submitReport}
          cancelReport={cancelReport}
          dismissReportAfterSubmit={dismissReportAfterSubmit}
          blockTarget={blockTarget}
          setBlockTarget={setBlockTarget}
          confirmBlock={confirmBlock}
          unmatchTarget={unmatchTarget}
          setUnmatchTarget={setUnmatchTarget}
          confirmUnmatch={confirmUnmatch}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
          currentUser={currentUser}
          onToggleOnlineStatus={handleToggleOnlineStatus}
          onToggleDating={handleToggleDating}
          onToggleField={handleToggleField}
          onUpdateNotificationPreference={handleUpdateNotificationPreference}
          blockedProfiles={blockedProfiles}
          onUnblock={handleUnblock}
          privacyOpen={privacyOpen}
          setPrivacyOpen={setPrivacyOpen}
          termsOpen={termsOpen}
          setTermsOpen={setTermsOpen}
          aboutOpen={aboutOpen}
          setAboutOpen={setAboutOpen}
          myLocation={myLocation}
          onEnableLocation={handleEnableLocation}
          onDisableLocation={handleDisableLocation}
          onUpdateLocationPref={handleUpdateLocationPref}
          onAccountDeletionRequested={handleAccountDeletionRequested}
          onExportData={handleExportData}
        />
      </>
    );
  }

  return (
    <div className="bb-app min-h-screen flex flex-col relative" style={{ fontFamily: "var(--bb-font-body)", color: "var(--bb-text)" }}>
      <div className="sticky top-0 z-[95] flex flex-col bb-banner-stack">
        <ConnectivityBanner />
        <AccountDeletionBanner currentUser={currentUser} onCancelled={handleCancelAccountDeletion} />
      </div>
      <UpdateNotice recommended={updateState.recommended} info={updateState.info} onReload={handleUpdateReload} onDismiss={handleUpdateDismiss} />
      <style>{`
        @keyframes bbGenericDrift { from { transform: scale(1.02); } to { transform: scale(1.06) translate3d(-1%, -1%, 0); } }
        .bb-generic-bg { animation: bbGenericDrift 26s ease-in-out alternate infinite; }
        .bb-generic-glass { background: rgba(var(--bb-surface-rgb),.78) !important; backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); }
        @media (prefers-reduced-motion: reduce) { .bb-app * { animation: none !important; transition: none !important; } }
      `}</style>
      <HorizonBackdrop />
      {/* Header */}
      <div className="relative z-20 flex items-center justify-between px-5 py-4 bb-generic-glass" style={{ borderBottom: `1px solid rgba(var(--bb-ink-rgb-static),0.08)`, boxShadow: "0 1px 0 rgba(8,20,14,0.06)", position: "sticky", top: 0, zIndex: 10, paddingTop: "calc(1rem + env(safe-area-inset-top, 0px))" }}>
        <div className="flex items-center gap-2">
          <span style={{ fontFamily: "var(--bb-font-title)", fontWeight: 800, fontSize: 20, color: C.primary }}>
            Baobab
          </span>
          <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: C.ochre, color: C.indigoDeep, fontWeight: 700 }}>
            prototype
          </span>
        </div>
      </div>

      {error && (
        <div className="relative z-20 mx-5 mt-3 text-sm px-3 py-2 rounded-lg" style={{ background: C.dangerBg, color: C.coralTextStatic }}>
          {error}
        </div>
      )}

      <div className="relative z-10 flex-1 flex flex-col">
        {/* ---------- ONBOARDING (Phase 3) — remplace l'ancien formulaire unique ---------- */}
        {view === "onboarding" && lazyScreen(
          <OnboardingWizard
            session={session}
            currentUser={currentUser}
            setCurrentUser={setCurrentUser}
            setProfiles={setProfiles}
            setProfilePhotos={setProfilePhotos}
            photoFiles={photoFiles}
            photoPreviews={photoPreviews}
            handlePhotosSelected={handlePhotosSelected}
            photosPreparing={photosPreparing}
            removePhotoFile={removePhotoFile}
            setPhotoFiles={setPhotoFiles}
            setPhotoPreviews={setPhotoPreviews}
            uploadPhoto={uploadPhoto}
            setView={setView}
          />
        )}

        {/* ---------- ÉDITION DE PROFIL ---------- */}
        {view === "editProfile" && editForm && lazyScreen(
          <EditProfileForm
            setView={setView}
            editForm={editForm}
            setEditForm={setEditForm}
            coverPreview={coverPreview}
            currentUser={currentUser}
            setCoverFile={setCoverFile}
            setCoverPreview={setCoverPreview}
            coverRemoved={coverRemoved}
            setCoverRemoved={setCoverRemoved}
            existingPhotos={existingPhotos}
            removeExistingPhoto={removeExistingPhoto}
            moveExistingPhoto={moveExistingPhoto}
            setPrimaryPhoto={setPrimaryPhoto}
            newPhotoPreviews={newPhotoPreviews}
            removeNewPhotoFile={removeNewPhotoFile}
            handleNewPhotosSelected={handleNewPhotosSelected}
            photosPreparing={photosPreparing}
            savingProfile={savingProfile}
            handleSaveProfile={handleSaveProfile}
            onError={setError}
          />
        )}

      </div>

      <AppModals
        reportTarget={reportTarget}
        setReportTarget={setReportTarget}
        reportReason={reportReason}
        setReportReason={setReportReason}
        reportCategory={reportCategory}
        setReportCategory={setReportCategory}
        reportSending={reportSending}
        reportSubmitted={reportSubmitted}
        submitReport={submitReport}
        cancelReport={cancelReport}
        dismissReportAfterSubmit={dismissReportAfterSubmit}
        blockTarget={blockTarget}
        setBlockTarget={setBlockTarget}
        confirmBlock={confirmBlock}
        unmatchTarget={unmatchTarget}
        setUnmatchTarget={setUnmatchTarget}
        confirmUnmatch={confirmUnmatch}
        settingsOpen={settingsOpen}
        setSettingsOpen={setSettingsOpen}
        currentUser={currentUser}
        onToggleOnlineStatus={handleToggleOnlineStatus}
        onToggleDating={handleToggleDating}
        onToggleField={handleToggleField}
        onUpdateNotificationPreference={handleUpdateNotificationPreference}
        blockedProfiles={blockedProfiles}
        onUnblock={handleUnblock}
        privacyOpen={privacyOpen}
        setPrivacyOpen={setPrivacyOpen}
        termsOpen={termsOpen}
        setTermsOpen={setTermsOpen}
        aboutOpen={aboutOpen}
        setAboutOpen={setAboutOpen}
        myLocation={myLocation}
        onEnableLocation={handleEnableLocation}
        onDisableLocation={handleDisableLocation}
        onUpdateLocationPref={handleUpdateLocationPref}
        onAccountDeletionRequested={handleAccountDeletionRequested}
        onExportData={handleExportData}
      />
      {/* Bug corrigé ci-dessus : cette deuxième instance d'AppModals (rendue pour
          les écrans Onboarding/Édition de profil) ne recevait pas myLocation/
          onEnableLocation/onDisableLocation/onUpdateLocationPref, contrairement à
          l'instance principale plus haut. Sans elles, LocationSettingsModal recevait
          location=undefined et des callbacks undefined : les cases à cocher restaient
          figées et les changements n'étaient jamais persistés si cette modale
          s'affichait depuis ces écrans. */}

    </div>
  );
}
