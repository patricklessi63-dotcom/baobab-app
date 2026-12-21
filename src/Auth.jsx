import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mail, ArrowLeft, MapPin, X, ShieldCheck, FileText, CheckCircle2, AlertTriangle, MailCheck } from "lucide-react";
import { supabase } from "./supabaseClient";
import { linkOrigin } from "./lib/publicOrigin";
import { getCurrentPositionSafe } from "./lib/geolocation";
import { isNative } from "./lib/platform";
import HorizonTree from "./components/horizon/HorizonTree";
import HorizonStage from "./components/horizon/HorizonStage";
import { HorizonMark } from "./components/horizon/HorizonBrand";
import { loadHorizonFonts } from "./components/horizon/loadHorizonFonts";
import { useReduceMotion } from "./components/horizon/useReduceMotion";
import { PrivacyPolicyContent, TermsOfServiceContent } from "./legalContent";
import { useEscapeKey } from "./hooks/useEscapeKey";
import { useFocusTrap } from "./hooks/useFocusTrap";
import { useCountdown } from "./hooks/useCountdown";
import { C } from "./components/auth/authTheme";
import PasswordField from "./components/auth/PasswordField";
import PasswordStrengthMeter from "./components/auth/PasswordStrengthMeter";
import { scorePassword, passwordMeetsMinimum } from "./lib/passwordStrength";
import { traduireAuthErreur } from "./lib/authErrors";
import { hapticError } from "./lib/haptics";
import { validateEmail } from "./lib/validation/identity";

const RESEND_COOLDOWN_S = 45;
const RESET_COOLDOWN_S = 45;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return EMAIL_RE.test(value.trim());
}

// Amène le focus sur le champ en erreur (validation JS qui passe après la
// validation native du navigateur, ex. "a@b" accepté par type="email" mais
// refusé par EMAIL_RE) : sans cela le focus restait sur le bouton de
// soumission, loin du champ à corriger — surtout pénible clavier ouvert sur
// mobile et pour les lecteurs d'écran.
function focusField(id) {
  document.getElementById(id)?.focus();
}

function isAlreadyRegistered(err) {
  return err?.code === "user_already_exists" || (err?.message || "").includes("User already registered");
}

function isEmailNotConfirmed(err) {
  return err?.code === "email_not_confirmed" || (err?.message || "").toLowerCase().includes("email not confirmed");
}

// Traduction déplacée dans lib/authErrors.js (traduireAuthErreur) — partagée
// avec UpdatePasswordScreen.jsx, qui affichait auparavant le message anglais
// brut de Supabase sur les erreurs updateUser().
const traduireErreur = traduireAuthErreur;

// Écran unique d'authentification (inscription/connexion/reset), étendu
// avec les nouveaux modes du parcours de vérification email — un seul
// composant, pas un deuxième système. justVerified/authLinkError arrivent
// de App.jsx, qui détecte le retour d'un lien de confirmation/reset
// (voir la détection dans App.jsx : ni un routeur ni un backend n'existent
// dans ce projet, donc c'est le seul point d'entrée possible).
export default function Auth({ justVerified = false, onAcknowledgeVerified = () => {}, authLinkError = null, onDismissLinkError = () => {}, sessionExpired = false, onDismissSessionExpired = () => {}, initialMode = "signin", onGoHome = () => {} }) {
  const [mode, setMode] = useState(initialMode); // signin | signup | reset | check-email | unverified | link-error
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [legalView, setLegalView] = useState(null); // "privacy" | "terms" | null
  const [resendLoading, setResendLoading] = useState(false);
  // Le courriel n'est signalé en rouge qu'après avoir quitté le champ (pas pendant la frappe).
  const [emailTouched, setEmailTouched] = useState(false);
  // Bug corrigé (audit vérification d'âge minimum) : l'inscription ne
  // proposait AUCUNE case à cocher d'acceptation des Conditions
  // d'utilisation / Politique de confidentialité — seulement deux boutons
  // ouvrant ces textes en lecture, jamais reliés à une condition bloquante
  // ni à une trace enregistrée. Sur une app de rencontre, l'acceptation des
  // CGU (qui rappellent notamment la règle des 18 ans) doit être un geste
  // explicite et prouvable, pas une simple disponibilité du texte. Case
  // cochée par défaut à false, gate signupReady ci-dessous (bouton "Créer
  // mon compte" désactivé tant qu'elle n'est pas cochée) et son horodatage
  // est transmis à signUp() (voir plus bas) pour être stocké dans les
  // métadonnées auth.users — preuve de conformité consultable côté admin.
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [verifyLoading, setVerifyLoading] = useState(false);
  // Panneau de la modale légale (Confidentialité/Conditions) — sans ce ref +
  // useFocusTrap, Tab depuis le bouton qui l'ouvre continuait tout droit
  // dans la carte d'authentification restée en arrière-plan (email, mot de
  // passe, bouton "Créer mon compte"...) : invisible sous l'overlay mais
  // toujours focusable/activable au clavier pendant que la modale semblait
  // occuper tout l'écran. Vérifié en tabulant manuellement : le focus
  // sortait bien de la modale et rebouclait dans la page derrière elle.
  const legalPanelRef = useRef(null);
  // Deux cooldowns distincts (reset password vs renvoi de confirmation sont
  // deux flux séparés) mais un seul mécanisme de compte à rebours partagé.
  const [resendCooldown, setResendCooldown] = useCountdown();
  const [resetCooldown, setResetCooldown] = useCountdown();
  useEscapeKey(Boolean(legalView), () => setLegalView(null));
  useFocusTrap(Boolean(legalView), legalPanelRef);

  useEffect(() => {
    if (authLinkError) setMode("link-error");
  }, [authLinkError]);

  // L'annonce est gardée ici : App oublie aussitôt `justVerified` (pour ne pas la
  // remontrer plus tard), ce qui effaçait le bandeau dès son affichage.
  const [verifiedNotice, setVerifiedNotice] = useState(justVerified);
  useEffect(() => {
    if (!justVerified) return;
    setVerifiedNotice(true);
    onAcknowledgeVerified();
  }, [justVerified]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSubmit(e) {
    e.preventDefault();
    // Garde-fou double-soumission : le bouton se désactive via `loading`,
    // mais un onSubmit peut encore être redéclenché avant le prochain rendu
    // (Enter répété, double-tap tactile). Sans ce retour anticipé, un signup
    // pouvait partir deux fois (deux appels signUp() concurrents).
    if (loading) return;
    setError("");
    setNotice("");
    // Normalisation (item 2 du cahier des charges) : espaces + casse ne
    // doivent jamais créer deux comptes distincts pour la même adresse —
    // Patrick@Email.com et patrick@email.com sont la même personne.
    const cleanEmail = email.trim().toLowerCase();

    // Inscription : format contrôlé strictement ; connexion et réinitialisation restent tolérantes pour ne
    // jamais enfermer dehors un compte existant.
    if (mode === "signup" ? validateEmail(cleanEmail).status !== "valid" : !isValidEmail(cleanEmail)) {
      setError("Entre une adresse email valide.");
      hapticError(); // no-op sur le web
      focusField("email");
      return;
    }

    if (mode === "signup") {
      if (!passwordMeetsMinimum(scorePassword(password).checks)) {
        setError("Ton mot de passe ne respecte pas encore toutes les règles minimales.");
        hapticError();
        focusField("password");
        return;
      }
      if (password !== passwordConfirm) {
        setError("Les deux mots de passe ne correspondent pas.");
        hapticError();
        focusField("password-confirm");
        return;
      }
      // Double vérification (le bouton "Créer mon compte" est déjà désactivé
      // tant qu'elle n'est pas cochée — voir signupReady) : même filet que
      // les autres règles ci-dessus, au cas où le bouton serait déclenché
      // via Entrée avant le prochain rendu.
      if (!acceptedTerms) {
        setError("Tu dois accepter les Conditions d'utilisation et la Politique de confidentialité pour créer un compte.");
        return;
      }
    }

    // Coupe-circuit local (en plus du rate limit serveur de Supabase) :
    // un clic répété sur "Envoyer le lien" pendant le cooldown ne doit
    // jamais déclencher un nouvel envoi.
    if (mode === "reset" && resetCooldown > 0) return;

    setLoading(true);
    try {
      if (mode === "signup") {
        // Localisation obligatoire à la création du compte (item 2 des specs
        // navigation/auth) : condition d'accès au bêta privé, demandée une
        // seule fois ici via la popup native, jamais à chaque lancement.
        // Aucune session n'existe encore à ce stade (email pas confirmé),
        // donc impossible d'écrire dans user_locations (RLS = auth.uid()) —
        // les coordonnées sont stashées et persistées par App.jsx dès que la
        // session s'établit après vérification.
        // localStorage (pas sessionStorage) : le lien de confirmation reçu
        // par email s'ouvre presque toujours dans un NOUVEL onglet (parfois
        // même une autre fenêtre du même navigateur) — sessionStorage est
        // scopé à l'onglet qui a rempli le formulaire, donc App.jsx ne le
        // retrouvait jamais dans l'onglet ouvert depuis l'email et la
        // localisation restait vide en base après vérification.
        const locResult = await getCurrentPositionSafe();
        if (!locResult.ok) {
          setError("La localisation est obligatoire pour créer un compte sur Baobab. " + (locResult.message || ""));
          setLoading(false);
          return;
        }
        try {
          localStorage.setItem("bb-pending-location", JSON.stringify({ latitude: locResult.latitude, longitude: locResult.longitude, savedAt: Date.now() }));
        } catch (_) {}

        const { error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          // terms_accepted_at dans les métadonnées auth.users (aucune ligne
          // "profiles" n'existe encore à ce stade — elle n'est créée qu'à la
          // première étape de l'onboarding) : preuve horodatée, côté serveur
          // Supabase, que la case d'acceptation des CGU était bien cochée au
          // moment de l'appel signUp(), consultable depuis le dashboard Auth.
          options: { emailRedirectTo: `${linkOrigin()}/?verified=1`, data: { terms_accepted_at: new Date().toISOString() } },
        });
        // Adresse déjà inscrite : MÊME écran et MÊME message qu'une nouvelle adresse. Dire « ce courriel a
        // un compte » révélerait qui est inscrit sur un service de rencontres, et Supabase n'envoie rien à un
        // compte confirmé (il renvoie un faux utilisateur, ou « already registered » selon les réglages).
        if (signUpError && !isAlreadyRegistered(signUpError)) throw signUpError;
        setMode("check-email");
        setResendCooldown(RESEND_COOLDOWN_S);
      } else if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: cleanEmail, password,
        });
        if (signInError) throw signInError;
      } else if (mode === "reset") {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: `${linkOrigin()}/update-password`,
        });
        if (resetError) throw resetError;
        setNotice("Email de réinitialisation envoyé, si ce compte existe.");
        setResetCooldown(RESET_COOLDOWN_S);
        setMode("signin");
      }
    } catch (err) {
      if (mode === "signin" && isEmailNotConfirmed(err)) {
        setMode("unverified");
      } else {
        setError(traduireErreur(err));
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResend() {
    if (resendCooldown > 0 || resendLoading) return;
    if (!isValidEmail(email)) {
      setError("Entre une adresse email valide.");
      return;
    }
    setResendLoading(true);
    setError("");
    try {
      // Bug corrigé (audit confirmation email) : sans `options.emailRedirectTo`
      // ici, supabase-js envoie `redirectTo: undefined` au endpoint /resend
      // (voir node_modules/@supabase/auth-js GoTrueClient.js#resend) — le
      // serveur retombe alors sur le Site URL par défaut du projet Supabase,
      // SANS le marqueur "?verified=1" ajouté ci-dessus dans signUp(). Un
      // lien de confirmation RENVOYÉ (bouton "Renvoyer") atterrissait donc
      // sur l'app avec une session déjà établie mais sans que
      // pendingVerifiedRef ne soit armé côté App.jsx : onAuthStateChange
      // traitait alors ce SIGNED_IN comme une connexion normale et laissait
      // l'utilisateur connecté directement, sans repasser par mot de passe —
      // à l'inverse du premier email de confirmation, qui déconnecte
      // volontairement (voir le commentaire "Ne JAMAIS laisser une
      // confirmation d'email connecter automatiquement" dans App.jsx). Le
      // lien renvoyé se comportait donc différemment du lien original pour
      // la même action, et contournait cette règle de sécurité voulue.
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: email.trim().toLowerCase(),
        options: { emailRedirectTo: `${linkOrigin()}/?verified=1` },
      });
      if (resendError) throw resendError;
      setNotice("Un nouveau lien vient d'être envoyé.");
      setResendCooldown(RESEND_COOLDOWN_S);
      // Depuis l'écran « lien expiré » : on passe à l'écran « Vérifie ton email » (lien ou code).
      if (mode === "link-error") { setMode("check-email"); onDismissLinkError(); }
    } catch (err) {
      setError(traduireErreur(err));
    } finally {
      setResendLoading(false);
    }
  }

  // Vérification par code (item 4 des specs navigation/auth) — utilise
  // l'OTP natif de Supabase Auth (type "signup") plutôt qu'une
  // infrastructure d'envoi d'email custom : le même email de confirmation
  // envoyé par signUp() contient ce code si le modèle d'email Supabase
  // inclut {{ .Token }} (réglage du tableau de bord Supabase, hors de ce
  // dépôt). Succès = session établie normalement, comme une connexion
  // classique — contrairement au lien (voir App.jsx), rien ne la referme
  // ici : l'utilisateur vient de saisir son mot de passe puis ce code sur
  // le même appareil, l'auto-connexion est donc légitime.
  async function handleVerifyCode(e) {
    e.preventDefault();
    if (verifyLoading) return;
    const cleanCode = otpCode.trim();
    if (!cleanCode) {
      setError("Entre le code reçu par email.");
      return;
    }
    setVerifyLoading(true);
    setError("");
    setNotice("");
    try {
      // Même normalisation que dans handleSubmit/handleResend (email.trim()
      // seul ne suffit pas) : le state `email` garde la casse telle que
      // tapée par l'utilisateur, alors que signUp() envoie déjà l'email en
      // minuscule. Un email tapé "Nom@Domaine.com" faisait échouer la
      // vérification du code ("code invalide") car il ne correspondait plus
      // à l'adresse réellement enregistrée par signUp().
      const { error: verifyError } = await supabase.auth.verifyOtp({
        email: email.trim().toLowerCase(), token: cleanCode, type: "signup",
      });
      if (verifyError) throw verifyError;
      // Pas de setMode ici : onAuthStateChange (App.jsx) détecte la session
      // et fait sortir l'utilisateur de l'écran d'authentification.
    } catch (err) {
      setError(traduireErreur(err) || "Code invalide ou expiré. Réessaie ou demande un nouveau code.");
    } finally {
      setVerifyLoading(false);
    }
  }

  function switchMode(next) {
    setMode(next);
    setError("");
    setNotice("");
    setEmailTouched(false);
    setPassword("");
    setPasswordConfirm("");
    setAcceptedTerms(false);
    // Sans ce reset, un code OTP partiellement saisi restait dans le champ
    // au prochain passage par l'écran "vérifie ton email" (ex. inscription
    // abandonnée puis retentée) — code d'une tentative précédente affiché
    // comme si valide pour la nouvelle.
    setOtpCode("");
    if (authLinkError) onDismissLinkError();
    if (sessionExpired) onDismissSessionExpired();
  }

  const title = mode === "signup" ? "Crée ton compte"
    : mode === "reset" ? "Réinitialise ton mot de passe"
    : mode === "check-email" ? "Vérifie ton email"
    : mode === "unverified" ? "Email non vérifié"
    : mode === "link-error" ? (authLinkError === "otp_expired" ? "Lien expiré" : "Lien invalide")
    : "Bienvenue sur Baobab";

  const subtitle = mode === "signup" ? "Rejoins une communauté d'immigrants au Canada."
    : mode === "reset" ? "Entre ton adresse email pour recevoir un nouveau lien."
    : mode === "check-email" ? "Ouvre ta boîte courriel pour continuer."
    : mode === "unverified" ? "Confirme ton adresse avant de te connecter."
    : mode === "link-error" ? "Pas d'inquiétude, on peut t'en envoyer un autre."
    : "Rencontre, échange et crée des connexions avec des immigrants partout au Canada.";

  const { reduce: reduceMotion } = useReduceMotion();
  const [isWide, setIsWide] = useState(() => {
    try { return typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1024px)").matches; } catch { return false; }
  });
  useEffect(() => {
    let mq;
    try { mq = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 1024px)") : null; } catch { mq = null; }
    if (!mq) return undefined;
    const onChange = () => setIsWide(mq.matches);
    onChange();
    if (mq.addEventListener) { mq.addEventListener("change", onChange); return () => mq.removeEventListener("change", onChange); }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);
  useEffect(() => { loadHorizonFonts(); }, []);
  const passwordCheckResult = scorePassword(password);
  const confirmMatches = passwordConfirm.length > 0 && password === passwordConfirm;
  const confirmMismatch = passwordConfirm.length > 0 && password !== passwordConfirm;
  const emailCheck = validateEmail(email);
  const showEmailCheck = mode === "signup" && (emailCheck.status === "valid" || (emailTouched && emailCheck.status === "invalid"));
  const signupReady = emailCheck.status === "valid" && passwordMeetsMinimum(passwordCheckResult.checks) && password === passwordConfirm && acceptedTerms;

  return (
    <main className="bb-auth min-h-screen relative flex items-center justify-center overflow-hidden px-4 py-6 sm:px-6"
      style={{ fontFamily: "var(--bb-font-body)", color: C.sand, background: C.dusk,
        paddingTop: "max(1.5rem, env(safe-area-inset-top))", paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}>
      <style>{`
        @keyframes bbKenBurns { from { transform: scale(1.04); } to { transform: scale(1.12); } }
        @keyframes bbRise { from { opacity: 0; transform: translateY(22px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes bbWord { from { opacity: 0; transform: translateY(34px) rotateX(60deg) scale(.94); filter: blur(6px); } 60% { filter: blur(0); } to { opacity: 1; transform: translateY(0) rotateX(0) scale(1); filter: blur(0); } }
        @keyframes bbGradientMove { 0%,100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }
        @keyframes bbGlow { 0%,100% { box-shadow: 0 0 0 0 rgba(98,240,186,.16); } 50% { box-shadow: 0 0 0 14px rgba(98,240,186,0); } }
        @keyframes bbFloat { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }
        @keyframes bbShimmer { 0% { transform: translateX(-120%); } 100% { transform: translateX(220%); } }
        @keyframes bbCaret { 0%,45% { opacity: 1; } 50%,95% { opacity: 0; } 100% { opacity: 1; } }
        @keyframes bbCheckPop { 0% { transform: scale(.5); opacity: 0; } 60% { transform: scale(1.12); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
        @keyframes bbHaloPulse { 0% { box-shadow: 0 0 0 0 rgba(143,174,134,.35); } 100% { box-shadow: 0 0 0 22px rgba(143,174,134,0); } }
        @keyframes bbShake { 10%,90% { transform: translateX(-1px); } 20%,80% { transform: translateX(2px); } 30%,50%,70% { transform: translateX(-4px); } 40%,60% { transform: translateX(4px); } }
        @keyframes bbParticle { 0% { transform: translateY(0) translateX(0); opacity: 0; } 10% { opacity: .5; } 90% { opacity: .5; } 100% { transform: translateY(-70px) translateX(12px); opacity: 0; } }
        .bb-auth .bb-bg { animation: bbKenBurns 22s ease-in-out alternate infinite; }
        .bb-auth .bb-hero { animation: bbRise .8s cubic-bezier(.22,1,.36,1) both; }
        .bb-auth .bb-card { animation: bbRise .9s .12s cubic-bezier(.22,1,.36,1) both; }
        .bb-auth .bb-word { display:inline-block; animation: bbWord .75s cubic-bezier(.22,1,.36,1) backwards; transform-origin: 50% 100%; }
        .bb-auth .bb-word-gradient { background: linear-gradient(100deg, #F2A33A, #EA5F4B 45%, #F2A33A 90%); background-size: 200% auto; -webkit-background-clip: text; background-clip: text; color: transparent; animation: bbWord .75s cubic-bezier(.22,1,.36,1) backwards, bbGradientMove 4s ease-in-out .9s infinite; }
        .bb-auth .bb-caret { display:inline-block; width: 2px; margin-left: 2px; animation: bbCaret 1.1s step-end infinite; }
        .bb-auth .bb-badge { animation: bbFloat 5s ease-in-out infinite; }
        .bb-auth .bb-brand-icon { animation: bbGlow 3s ease-in-out infinite; }
        .bb-auth .bb-submit { position:relative; overflow:hidden; }
        .bb-auth .bb-submit::after { content:""; position:absolute; inset:0 auto 0 -40%; width:35%; background:linear-gradient(90deg,transparent,rgba(255,255,255,.28),transparent); transform:skewX(-18deg); animation:bbShimmer 3.8s ease-in-out infinite; }
        .bb-auth .bb-field { transition: transform .25s ease, border-color .25s ease, box-shadow .25s ease, background .25s ease; }
        .bb-auth .bb-field:focus-within { transform: translateY(-1px); border-color: rgba(98,240,186,.6) !important; box-shadow: 0 10px 30px rgba(0,0,0,.2), 0 0 0 3px rgba(98,240,186,.10); background: rgba(15,34,25,.94) !important; }
        .bb-auth .bb-check-pop { animation: bbCheckPop .5s cubic-bezier(.22,1.4,.36,1) both, bbHaloPulse 1.6s ease-out .3s; }
        .bb-auth .bb-alert-shake { animation: bbShake .4s linear; }
        .bb-auth .bb-particle { position:absolute; border-radius:9999px; background:${C.ochre}; animation: bbParticle linear infinite; }
        .bb-auth .bb-auth-tree { position: absolute; left: 30%; top: 0; bottom: 0; width: 52%; z-index: 0; }
        .bb-auth .bb-auth-shade { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(90deg, rgba(6,11,9,0.55) 0%, rgba(6,11,9,0.2) 26%, rgba(6,11,9,0) 40%, rgba(6,11,9,0.55) 72%, #060B09 100%); }
        .bb-auth input { font-size: 16px; }
        .bb-auth .bb-tap { min-height: 44px; }
        @media (prefers-reduced-motion: reduce) { .bb-auth * { animation: none !important; transition: none !important; } }
      `}</style>

      <div aria-hidden="true" className="absolute inset-0"
        style={{ background: "radial-gradient(70% 45% at 85% 0%, rgba(31,122,90,0.24), transparent 70%), radial-gradient(60% 40% at 0% 55%, rgba(242,163,58,0.10), transparent 70%)" }} />

      {/* L'arbre vivant de la page d'accueil Horizon : bandeau en haut sur mobile,
          colonne de gauche sur grand écran. Décoratif (aria-hidden), mis en pause
          hors écran / onglet caché, image fixe avec « Réduire les animations ». */}
      {isWide && (
        <>
          <div aria-hidden="true" className="bb-auth-tree"><HorizonTree reduceMotion={reduceMotion} lite={isNative()} /></div>
          <div aria-hidden="true" className="bb-auth-shade" />
        </>
      )}

      {/* Halo discret + particules très légères — décor uniquement, jamais lourd. */}
      <div aria-hidden="true" className="absolute -top-32 right-[12%] h-72 w-72 rounded-full pointer-events-none hidden md:block"
        style={{ background: `radial-gradient(circle, rgba(242,163,58,.16), transparent 70%)`, filter: "blur(10px)" }} />
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none overflow-hidden hidden lg:block">
        {[18, 34, 52, 68, 81].map((left, i) => (
          <span key={left} className="bb-particle" style={{ left: `${left}%`, bottom: "-10px", width: 3, height: 3, animationDuration: `${9 + i}s`, animationDelay: `${i * 1.6}s` }} />
        ))}
      </div>

      {/* Bug corrigé : le bloc hero (texte "Nouvelle vie...") apparaissait dès
          md (768px), largeur à laquelle il chevauchait visuellement la carte
          d'authentification (absolument positionnée à droite dès md aussi) —
          jusqu'à ~1075px de large, le texte "Nouvelles connexions." et le
          paragraphe étaient tronqués sous la carte. On aligne l'apparition du
          hero sur lg (1024px) et on réduit sa largeur max pour garantir que
          les deux blocs ne se touchent plus à la largeur lg minimale. */}
      <div className="bb-hero relative z-10 hidden lg:block w-full max-w-6xl mr-auto">
        <div className="max-w-md pl-4 lg:pl-10">
          <div className="bb-badge inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold"
            style={{ background: "rgba(11,21,17,0.52)", border: "1px solid rgba(242,233,220,0.16)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
            <MapPin size={14} color={C.ochre} /> Une communauté partout au Canada
          </div>
          <h2 className="mt-5 text-3xl lg:text-5xl leading-[1.08]" style={{ fontFamily: "var(--bb-font-display)", fontWeight: 700, perspective: "700px" }}>
            <span className="bb-word" style={{ animationDelay: ".12s" }}>Nouvelle</span> <span className="bb-word" style={{ animationDelay: ".2s" }}>vie.</span><br />
            <span className="bb-word bb-word-gradient" style={{ animationDelay: ".34s" }}>Nouvelles</span> <span className="bb-word bb-word-gradient" style={{ animationDelay: ".42s" }}>connexions.</span><span className="bb-caret" style={{ height: "0.85em", background: C.ochre, verticalAlign: "-0.1em" }} />
          </h2>
          <p className="mt-5 max-w-md text-base lg:text-lg leading-7" style={{ color: C.sandDim }}>
            Baobab rapproche les immigrants au Canada pour l'amour, l'amitié, les rencontres et les nouvelles communautés.
          </p>
        </div>
      </div>

      <section className="relative z-20 w-full max-w-md lg:absolute lg:right-[7vw]" aria-label="Authentification Baobab">
        {!isWide && (
          <div aria-hidden="true">
            <HorizonStage className="mb-4" style={{ height: 190 }} hudTop="Baobab · réseau" hudBottom="Chaque point est un lien" />
          </div>
        )}
        <div className="bb-card rounded-[30px] p-5 sm:p-7 md:p-8"
          style={{ background: "rgba(11,21,17,0.82)", border: "1px solid rgba(243,238,228,0.16)",
            boxShadow: "0 30px 90px rgba(0,0,0,0.6), 0 0 0 1px rgba(98,240,186,0.04)", backdropFilter: "blur(22px)", WebkitBackdropFilter: "blur(22px)" }}>

          <button type="button" onClick={onGoHome} aria-label="Baobab : retour à l'accueil" className="flex items-center gap-3 mb-6 text-left">
            <div className="bb-brand-icon h-12 w-12 rounded-2xl overflow-hidden flex items-center justify-center"
              style={{ background: "#060B09", border: "1px solid rgba(98,240,186,0.35)" }}>
              <HorizonMark size={32} />
            </div>
            <div>
              <div style={{ fontFamily: "var(--bb-font-display)", fontWeight: 800, fontSize: 22, letterSpacing: "0.18em", lineHeight: 1 }}>BAOBAB</div>
              <div className="mt-1.5" style={{ fontFamily: "var(--bb-font-mono)", fontSize: 9, letterSpacing: "0.22em", color: C.sandDim }}>BY LESSI PATRICK</div>
            </div>
          </button>

          {/* Bandeau "email vérifié" — uniquement en mode signin, jamais après une connexion normale. */}
          {mode === "signin" && verifiedNotice && (
            <div className="mb-5 rounded-2xl px-4 py-4 flex items-center gap-3" style={{ background: "rgba(143,174,134,0.14)", border: "1px solid rgba(143,174,134,0.28)" }}>
              <span className="bb-check-pop flex-shrink-0 h-9 w-9 rounded-full flex items-center justify-center" style={{ background: "rgba(143,174,134,0.25)" }}>
                <CheckCircle2 size={19} color={C.acacia} />
              </span>
              <div>
                <div className="text-sm font-bold" style={{ color: C.acacia }}>Email vérifié</div>
                <p className="text-xs mt-0.5" style={{ color: C.sandDim }}>Ton adresse a bien été vérifiée. Entre ton mot de passe pour continuer.</p>
              </div>
            </div>
          )}

          {/* Bandeau "session expirée" (audit rafraîchissement de session) :
              affiché quand Supabase a lui-même mis fin à la session en cours
              (jeton de rafraîchissement révoqué à distance après un
              changement de mot de passe sur un autre appareil, ou impossible
              à renouveler après une longue coupure réseau) — jamais après une
              déconnexion volontaire via "Déconnexion" (voir manualSignOutRef
              dans App.jsx). */}
          {mode === "signin" && sessionExpired && (
            <div role="status" className="mb-5 rounded-2xl px-4 py-4 flex items-center gap-3" style={{ background: "rgba(242,163,58,0.14)", border: "1px solid rgba(242,163,58,0.28)" }}>
              <span className="flex-shrink-0 h-9 w-9 rounded-full flex items-center justify-center" style={{ background: "rgba(242,163,58,0.25)" }}>
                <AlertTriangle size={19} color={C.ochre} />
              </span>
              <div>
                <div className="text-sm font-bold" style={{ color: C.ochre }}>Ta session a expiré</div>
                <p className="text-xs mt-0.5" style={{ color: C.sandDim }}>Reconnecte-toi pour continuer. Si tu avais commencé à écrire un message ou remplir un formulaire, il n'a pas pu être conservé.</p>
              </div>
            </div>
          )}

          {mode !== "check-email" && mode !== "link-error" && (
            <>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                {title.split(" ").map((word, i) => <span key={`${word}-${i}`} className="bb-word mr-[.28em]" style={{ animationDelay: `${.28 + i * .055}s` }}>{word}</span>)}
              </h1>
              <p className="bb-hero mt-2 text-sm leading-6" style={{ color: C.sandDim }}>{subtitle}</p>
            </>
          )}

          {error && <div id="auth-error" role="alert" className="bb-alert-shake mt-5 rounded-2xl px-4 py-3 text-sm"
            style={{ background: "rgba(229,107,93,0.15)", color: "#F4A48C", border: "1px solid rgba(229,107,93,0.30)" }}>{error}</div>}

          {notice && <div role="status" className="mt-5 rounded-2xl px-4 py-3 text-sm"
            style={{ background: "rgba(143,174,134,0.15)", color: "#B9D5B2", border: "1px solid rgba(143,174,134,0.25)" }}>{notice}</div>}

          {/* ---------- Lien mort (confirmation ou reset expiré/invalide) ---------- */}
          {mode === "link-error" && (
            <div className="mt-1">
              <div className="flex items-center gap-3 mb-4">
                <span className="flex-shrink-0 h-11 w-11 rounded-full flex items-center justify-center" style={{ background: "rgba(229,107,93,0.16)" }}>
                  <AlertTriangle size={20} color="#F4A48C" />
                </span>
                <div>
                  <h1 className="text-xl font-bold">{title}</h1>
                  <p className="text-sm mt-0.5" style={{ color: C.sandDim }}>{subtitle}</p>
                </div>
              </div>
              <div className="flex flex-col gap-2.5">
                <label htmlFor="email-link" className="block text-xs font-semibold" style={{ color: C.sandDim }}>Adresse email de ton compte</label>
                <input id="email-link" type="email" placeholder="Ton adresse email" value={email} onChange={(e) => setEmail(e.target.value)}
                  required autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  className="bb-field rounded-2xl px-4 py-4 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hz-signal)]"
                  style={{ background: "rgba(26,54,38,0.78)", border: "1px solid rgba(242,233,220,0.11)", color: C.sand }} />
                <button onClick={handleResend} disabled={resendCooldown > 0 || resendLoading} className="bb-tap py-3.5 rounded-2xl text-sm font-bold text-white disabled:opacity-60" style={{ background: "var(--bb-leaf)" }}>
                  {resendLoading ? "Envoi..." : resendCooldown > 0 ? `Renvoyer (${resendCooldown}s)` : "Renvoyer le lien de confirmation"}
                </button>
                <button onClick={() => switchMode("reset")} className="bb-tap py-3 rounded-2xl text-sm font-semibold" style={{ color: C.ochre, border: "1px solid rgba(242,163,58,0.3)" }}>
                  J'ai oublié mon mot de passe
                </button>
                <button onClick={() => switchMode("signin")} className="bb-tap py-3 rounded-2xl text-sm font-semibold" style={{ color: C.sandDim }}>
                  Retour à la connexion
                </button>
              </div>
            </div>
          )}

          {/* ---------- Vérifie ton email (juste après inscription) ---------- */}
          {mode === "check-email" && (
            <div className="mt-1">
              <div className="flex items-center gap-3 mb-4">
                <span className="flex-shrink-0 h-11 w-11 rounded-full flex items-center justify-center" style={{ background: "rgba(242,163,58,0.14)" }}>
                  <MailCheck size={20} color={C.ochre} />
                </span>
                <div>
                  <h1 className="text-xl font-bold">{title}</h1>
                  <p className="text-sm mt-0.5" style={{ color: C.sandDim }}><b style={{ color: C.sand }}>{email.trim()}</b></p>
                </div>
              </div>
              <p className="text-sm leading-6" style={{ color: C.sandDim }}>
                Ouvre l'email : clique sur le lien de confirmation, ou entre ci-dessous le code qu'il contient.
              </p>
              <form onSubmit={handleVerifyCode} className="mt-4 flex flex-col gap-2.5">
                <label htmlFor="otp-code" className="block text-xs font-semibold" style={{ color: C.sandDim }}>Code de vérification</label>
                <input
                  id="otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\s+/g, ""))}
                  maxLength={8}
                  className="bb-field rounded-2xl px-4 py-4 text-center text-lg tracking-[0.3em] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hz-signal)]"
                  style={{ background: "rgba(26,54,38,0.78)", border: "1px solid rgba(242,233,220,0.11)", color: C.sand }}
                />
                <button type="submit" disabled={verifyLoading || !otpCode.trim()} className="bb-tap py-3.5 rounded-2xl text-sm font-bold text-white disabled:opacity-60 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2" style={{ background: "var(--bb-leaf)" }}>
                  {verifyLoading ? "Vérification..." : "Vérifier le code"}
                </button>
              </form>
              <div className="mt-5 text-center text-xs" style={{ color: C.sandDim }}>
                Tu n'as rien reçu ?{" "}
                <button onClick={handleResend} disabled={resendCooldown > 0 || resendLoading} className="bb-tap font-bold disabled:opacity-50" style={{ color: C.ochre }}>
                  {resendLoading ? "Envoi..." : resendCooldown > 0 ? `Renvoyer (${resendCooldown}s)` : "Renvoyer le code"}
                </button>
              </div>
              <p className="mt-3 text-center text-xs leading-5" style={{ color: C.sandDim }}>
                Si tu as déjà un compte avec cette adresse, connecte-toi ou{" "}
                <button type="button" onClick={() => switchMode("reset")} className="bb-tap underline font-semibold" style={{ color: C.ochre }}>réinitialise ton mot de passe</button>.
              </p>
              <button onClick={() => switchMode("signin")} className="bb-tap mt-4 w-full inline-flex items-center justify-center gap-1 text-xs font-semibold" style={{ color: C.sandDim }}>
                <ArrowLeft size={14} /> Retour à la connexion
              </button>
            </div>
          )}

          {/* ---------- Email non vérifié (tentative de connexion bloquée) ---------- */}
          {mode === "unverified" && (
            <div className="mt-1">
              <p className="text-sm leading-6" style={{ color: C.sandDim }}>
                Confirme <b style={{ color: C.sand }}>{email.trim()}</b> avant de te connecter — clique sur le lien reçu par email, ou entre le code qu'il contient ci-dessous.
              </p>
              <form onSubmit={handleVerifyCode} className="mt-4 flex flex-col gap-2.5">
                <label htmlFor="otp-code-unverified" className="block text-xs font-semibold" style={{ color: C.sandDim }}>Code de vérification</label>
                <input
                  id="otp-code-unverified"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\s+/g, ""))}
                  maxLength={8}
                  className="bb-field rounded-2xl px-4 py-4 text-center text-lg tracking-[0.3em] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hz-signal)]"
                  style={{ background: "rgba(26,54,38,0.78)", border: "1px solid rgba(242,233,220,0.11)", color: C.sand }}
                />
                <button type="submit" disabled={verifyLoading || !otpCode.trim()} className="bb-tap py-3.5 rounded-2xl text-sm font-bold text-white disabled:opacity-60 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2" style={{ background: "var(--bb-leaf)" }}>
                  {verifyLoading ? "Vérification..." : "Vérifier le code"}
                </button>
              </form>
              <div className="mt-5 flex flex-col gap-2.5">
                <button onClick={handleResend} disabled={resendCooldown > 0 || resendLoading} className="bb-tap py-3 rounded-2xl text-sm font-semibold disabled:opacity-50" style={{ color: C.ochre, border: "1px solid rgba(242,163,58,0.3)" }}>
                  {resendLoading ? "Envoi..." : resendCooldown > 0 ? `Renvoyer (${resendCooldown}s)` : "Renvoyer l'email"}
                </button>
                <button onClick={() => switchMode("signup")} className="bb-tap py-3 rounded-2xl text-sm font-semibold" style={{ color: C.sandDim }}>
                  Modifier mon email
                </button>
              </div>
            </div>
          )}

          {/* ---------- Formulaire signin / signup / reset ---------- */}
          {(mode === "signin" || mode === "signup" || mode === "reset") && (
            <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
              <div>
                <label htmlFor="email" className="mb-2 block text-xs font-semibold" style={{ color: C.sandDim }}>Adresse email</label>
                <div className="bb-field flex items-center gap-3 rounded-2xl px-4"
                  style={{ background: "rgba(26,54,38,0.78)", border: `1px solid ${!showEmailCheck ? "rgba(242,233,220,0.11)" : emailCheck.status === "valid" ? "rgba(98,240,186,0.55)" : "rgba(229,107,93,0.65)"}` }}>
                  <Mail size={17} color={C.sandDim} />
                  <input id="email" name="email" type="email" placeholder="Ton adresse email" value={email}
                    onChange={(e) => setEmail(e.target.value)} onBlur={() => setEmailTouched(Boolean(email.trim()))} required autoComplete="email" inputMode="email"
                    autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    aria-invalid={(showEmailCheck && emailCheck.status === "invalid") || undefined}
                    aria-describedby={[showEmailCheck && emailCheck.message ? "email-hint" : "", error ? "auth-error" : ""].filter(Boolean).join(" ") || undefined}
                    className="min-w-0 flex-1 bg-transparent py-4 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hz-signal)]" style={{ color: C.sand }} />
                </div>
                {showEmailCheck && emailCheck.message && (
                  <p id="email-hint" role="status" className="mt-1.5 text-xs font-semibold" style={{ color: "#F4A48C" }}>{emailCheck.message}</p>
                )}
              </div>

              {mode === "signin" && (
                <PasswordField
                  id="password"
                  label="Mot de passe"
                  labelRight={<button type="button" onClick={() => switchMode("reset")} className="bb-tap text-xs font-semibold flex items-center" style={{ color: C.ochre }}>Mot de passe oublié ?</button>}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  describedBy={error ? "auth-error" : undefined}
                />
              )}

              {mode === "signup" && (
                <>
                  <PasswordField
                    id="password"
                    label="Mot de passe"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    describedBy={["password-strength", error ? "auth-error" : ""].filter(Boolean).join(" ")}
                  />
                  <PasswordStrengthMeter id="password-strength" password={password} />
                  <PasswordField
                    id="password-confirm"
                    label="Confirmer le mot de passe"
                    value={passwordConfirm}
                    onChange={(e) => setPasswordConfirm(e.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    invalid={confirmMismatch}
                    describedBy={confirmMatches || confirmMismatch ? "password-confirm-hint" : undefined}
                  />
                  {(confirmMatches || confirmMismatch) && (
                    <p id="password-confirm-hint" role="status" className="-mt-2.5 text-xs font-semibold flex items-center gap-1.5" style={{ color: confirmMatches ? C.acacia : "#F4A48C" }}>
                      {confirmMatches ? "✓ Les mots de passe correspondent" : "⚠ Les deux mots de passe ne correspondent pas"}
                    </p>
                  )}
                  <label htmlFor="accept-terms" className="flex items-start gap-2.5 text-xs leading-5 cursor-pointer" style={{ color: C.sandDim }}>
                    <input
                      id="accept-terms"
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      required
                      className="mt-0.5 h-4 w-4 flex-shrink-0"
                    />
                    <span>
                      J'ai lu et j'accepte les{" "}
                      <button type="button" onClick={() => setLegalView("terms")} className="bb-tap underline decoration-dotted underline-offset-2 font-semibold" style={{ color: C.ochre }}>Conditions d'utilisation</button>
                      {" "}et la{" "}
                      <button type="button" onClick={() => setLegalView("privacy")} className="bb-tap underline decoration-dotted underline-offset-2 font-semibold" style={{ color: C.ochre }}>Politique de confidentialité</button>
                      {" "}de Baobab, y compris la condition d'âge minimum de 18 ans.
                    </span>
                  </label>
                  {/* App native uniquement : explication AVANT la fenêtre système de
                      permission (déclenchée au clic sur « Créer mon compte »). Le web garde
                      l'invite du navigateur telle quelle (comportement inchangé). */}
                  {isNative() && (
                    <p id="signup-location-note" className="flex items-start gap-2 text-xs leading-5" style={{ color: C.sandDim }}>
                      <MapPin size={14} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
                      <span>
                        Pour créer ton compte, Baobab te demandera ta position <strong>approximative</strong> (arrondie à environ 1 km).
                        Elle sert uniquement à te proposer des personnes, événements et communautés près de toi, et n'est jamais montrée telle quelle aux autres membres.
                      </span>
                    </p>
                  )}
                </>
              )}

              <button type="submit" disabled={loading || (mode === "signup" && !signupReady) || (mode === "reset" && resetCooldown > 0)}
                className="bb-submit bb-tap mt-1 flex items-center justify-center gap-2 rounded-2xl py-4 text-sm font-bold transition-transform duration-200 active:scale-[0.98] hover:scale-[1.01] disabled:opacity-60 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2"
                style={{ background: "var(--bb-leaf)", color: "#FFF8EF", boxShadow: "0 14px 32px -10px rgba(31,122,90,.6)" }}>
                {loading && <Loader2 size={17} className="animate-spin" />}
                {loading ? (mode === "signup" ? "Création..." : mode === "reset" ? "Envoi..." : "Connexion...")
                  : mode === "signup" ? "Créer mon compte"
                  : mode === "reset" ? (resetCooldown > 0 ? `Renvoyer (${resetCooldown}s)` : "Envoyer le lien")
                  : "Se connecter"}
              </button>
              {mode === "reset" && resetCooldown > 0 && (
                <p className="-mt-1.5 text-center text-xs" style={{ color: C.sandDim }}>
                  Un nouvel email pourra être envoyé dans {resetCooldown}s.
                </p>
              )}
            </form>
          )}

          {(mode === "signin" || mode === "signup" || mode === "reset") && (
            <div className="mt-6 text-center text-xs" style={{ color: C.sandDim }}>
              {mode === "signin" && <span>Pas encore de compte ?{" "}
                <button onClick={() => switchMode("signup")} className="bb-tap font-bold" style={{ color: C.ochre }}>Inscris-toi</button>
              </span>}
              {mode !== "signin" && <button onClick={() => switchMode("signin")} className="bb-tap inline-flex items-center gap-1 font-semibold" style={{ color: C.ochre }}>
                <ArrowLeft size={14} /> Retour à la connexion
              </button>}
            </div>
          )}

          <div className="mt-7 border-t pt-5 text-center text-[10px]"
            style={{ borderColor: "rgba(242,233,220,0.10)", color: "rgba(243,238,228,0.62)" }}>
            <div className="flex justify-center flex-wrap gap-x-4 gap-y-2">
              <button type="button" onClick={() => setLegalView("privacy")} className="bb-tap underline decoration-dotted underline-offset-2">Confidentialité</button>
              <span>•</span>
              <button type="button" onClick={() => setLegalView("terms")} className="bb-tap underline decoration-dotted underline-offset-2">Conditions</button>
            </div>
            <div className="mt-3" style={{ fontFamily: "var(--bb-font-mono)", letterSpacing: "0.08em" }}>BAOBAB — BY LESSI PATRICK</div>
          </div>
        </div>
      </section>

      {legalView && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-6" style={{ background: "rgba(6,11,9,0.72)" }} onClick={() => setLegalView(null)} role="dialog" aria-modal="true" aria-label={legalView === "privacy" ? "Politique de confidentialité" : "Conditions d'utilisation"}>
          <div ref={legalPanelRef} tabIndex={-1} className="w-full sm:max-w-lg max-h-[88vh] sm:max-h-[80vh] flex flex-col rounded-t-[28px] sm:rounded-[24px] overflow-hidden"
            style={{ background: C.dusk3, color: C.sand, paddingBottom: "env(safe-area-inset-bottom)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b flex-shrink-0" style={{ borderColor: "rgba(242,233,220,0.12)" }}>
              <div className="flex items-center gap-2 font-bold text-sm">
                {legalView === "privacy" ? <ShieldCheck size={16} color={C.ochre} /> : <FileText size={16} color={C.ochre} />}
                {legalView === "privacy" ? "Politique de confidentialité" : "Conditions d'utilisation"}
              </div>
              <button onClick={() => setLegalView(null)} aria-label="Fermer" className="bb-tap h-9 w-9 flex items-center justify-center rounded-full" style={{ background: "rgba(242,233,220,0.1)" }}><X size={16} /></button>
            </div>
            <div className="overflow-y-auto px-5 py-4 text-xs leading-6" style={{ color: C.sandDim }}>
              {legalView === "privacy" ? <PrivacyPolicyContent /> : <TermsOfServiceContent />}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
