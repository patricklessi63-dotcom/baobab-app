# Validation des informations à l'inscription : conception

Approuvée par le propriétaire le 10 décembre 2026.

## But

Aucune inscription ne peut se terminer avec une information incohérente (ville prise pour une province,
ville d'une autre province, nom avec chiffres, date impossible), y compris par un appel direct à Supabase.

## Hors périmètre

Aucun nouveau renseignement personnel : ni téléphone, ni code postal, ni adresse, ni genre.
Aucune vérification de disponibilité du courriel (elle révélerait qui est inscrit). Pages légales et
`src/config/contact.json` non modifiés.

## Approches considérées

1. **Retenue : une source officielle, deux sorties.** Un script lit la base des noms géographiques du Canada
   (Ressources naturelles Canada, licence du gouvernement ouvert) et produit des listes par province chargées à la
   demande par l'application, plus un fichier SQL de référence. L'inscription fonctionne avant même l'exécution du SQL.
2. Lire les villes dans Supabase : une seule copie, mais l'inscription dépendrait du SQL avant de fonctionner.
3. Liste de villes écrite à la main : contraire à la demande de données fiables.

## Données

- Villes : entrées « Lieu habité », plus les municipalités et réserves (« Région administrative » MUN1, MUN2, CITY,
  TOWN, VILG, UNP, IR). Cantons géographiques et parcs exclus.
- Pays d'origine : codes ISO 3166-1 de la table `iso3166.tab` (IANA, domaine public), noms français d'ICU.
- Choix à options (statut, études, intérêts…) : tirés de `src/constants.js` par le même script.
- Comparaison des noms : sans casse, accents, traits d'union ni apostrophes ; « St » = « Saint ». La valeur
  enregistrée est toujours la graphie officielle.

## Écrans (design inchangé)

- Province : liste déroulante. Ville : champ avec suggestions de la province. Pays d'origine : liste déroulante.
- Repère sous le champ : gris (pas encore vérifié), vert (valide), rouge (message précis). Rien n'est effacé.
- « Continuer » reste inactif tant qu'une erreur bloquante subsiste. Mêmes règles dans « Modifier mon profil »
  (une ancienne valeur non modifiée n'y bloque pas l'enregistrement).
- Courriel déjà inscrit : même écran et même message que pour une nouvelle adresse.

## Serveur

- Un déclencheur sur `profiles` contrôle **seulement les valeurs modifiées** par un utilisateur de l'application
  (les comptes existants restent valides) et refuse de terminer une inscription incomplète ou incohérente.
- L'âge est recalculé à partir de la date de naissance.
- Messages `P0001` préfixés `VALIDATION_…:`, déjà lisibles par `friendlyDbError`.
- Fichiers SQL additifs, avec retour arrière. Exécutés seulement si le propriétaire les nomme, après le
  déploiement du client.

## Limites connues

- Les règles de mot de passe côté serveur se règlent dans le tableau de bord Supabase.
- Les applications natives déjà construites gardent l'ancien formulaire : les reconstruire avant le SQL.
- Un lieu absent de la base officielle bloque l'inscription ; le message renvoie au support.
