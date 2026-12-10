# Validation de l'inscription : plan

**Conception :** `docs/superpowers/specs/2026-12-10-validation-inscription-design.md` (approuvée).
**Exécution :** dans la session, sans pause supplémentaire (accord « vas-y » du propriétaire).

**Contraintes :** design inchangé ; aucun nouveau renseignement personnel ; valeurs existantes non modifiées
toujours acceptées ; aucun SQL exécuté en production ; `src/config/contact.json` et pages légales intouchés ;
`npm run lint` à 0 erreur ; tests avant tout push.

## Tâches (test d'abord à chaque fois)

1. **Données** : `scripts/gen-signup-validation.mjs <csv> <iso3166.tab>` produit `src/data/geo/provinces.json`,
   `countries.json`, `places/<CODE>.json` et `supabase-signup-validation-1-reference.sql`.
2. **Règles pures** : `src/lib/validation/geo.js` (`geoKey`, `findProvince`, `findCountry`, `loadPlaces`,
   `matchPlace`, `suggestPlaces`) et `identity.js` (`validatePersonName`, `validateBirthDate`, `validateEmail`).
   Chaque contrôle renvoie `{ status: "idle"|"checking"|"valid"|"invalid", message }`.
3. **Serveur** : `supabase-signup-validation-2-rules.sql` + `-rollback.sql` ; test PGlite
   `src/native/signupValidation.test.js` (scénarios demandés, anciennes valeurs, parité JS/SQL, appel direct).
4. **Écrans** : composants `FieldStatus`, `ProvinceSelect`, `CountrySelect`, `CityField` ; `Step1Identity`,
   `Step3Location`, `Step4CanadaJourney`, `OnboardingWizard`, `EditProfileForm`, `App.jsx` (message d'erreur),
   `Auth.jsx` (courriel, message identique pour une adresse déjà inscrite).
5. **Vérification** : suite complète, lint, build, essai à l'écran ; `LANCEMENT.md`, `JOURNAL-TRAVAUX.md`.

## Points à surveiller

1. Compte en cours d'inscription avec une ancienne province libre : renvoyé à l'étape fautive, pas bloqué sans message.
2. Liste des villes non chargée (hors ligne) : message clair et nouvel essai, jamais « ville incorrecte ».
3. Nom accentué, composé ou non latin (« Marie-Ève », « N'Golo », « Nguyễn », arabe, devanagari) : accepté.
4. Saisie sans accents (« Montreal », « quebec ») : acceptée et remplacée par la graphie officielle.
5. Changement de province après la ville : la ville reste affichée, en rouge.
