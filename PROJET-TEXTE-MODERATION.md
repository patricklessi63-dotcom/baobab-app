# Projet de texte : modération automatique (à relire avant publication)

Rédigé le 10 décembre 2026. **PUBLIÉ le 10 décembre** (accord du propriétaire, commit `fbf3e48`, `src/legalContent.jsx`) : le texte
en ligne fait foi et diffère sur quelques points de ce projet. Document conservé pour les points « Hors de ce texte ».
Ce n'est pas un avis juridique ; faites relire ce texte par une personne qualifiée en droit québécois.

## À décider avant de publier

1. **Adresse de contact** (obligatoire pour ce texte) : c'est le seul recours d'une personne bannie, qui ne peut
   plus se connecter pour contester dans l'application. Elle remplace `[ADRESSE]` ci-dessous.
2. **Responsable des renseignements personnels** : nom ou titre à publier. Il remplace `[RESPONSABLE]`.
3. **Conservation** : le texte décrit le fonctionnement actuel (les infractions restent tant que le compte existe,
   aucune purge automatique). Une limite de 12 mois serait plus protectrice ; elle demande un petit script SQL.
4. **Empreinte des adresses bannies** : elle reste après la suppression du compte, tant que le bannissement n'est
   pas levé. À confirmer.

---

## A. Politique de confidentialité : nouvelle section 12 (« Contact » devient la section 13)

### 12. Modération automatique des textes

Pour protéger les membres, Baobab vérifie automatiquement certains textes au moment où vous les envoyez : messages
privés, publications, commentaires, statuts, publications de communauté, textes de profil (nom, biographie,
métier), et les titres, descriptions, lieux et règles des événements et des communautés. La vérification compare le
texte à une liste de mots et d'expressions (insultes, racisme, homophobie, menaces, harcèlement). Elle se fait dans
l'application puis sur nos serveurs, sans intelligence artificielle ni service de modération externe. Les images, les
vidéos et les messages vocaux ne sont pas analysés automatiquement.

**Résultat possible.** Un texte contenant un terme interdit est refusé. Un texte contenant un mot ambigu est accepté
et, sauf s'il s'agit d'un message privé, placé dans une file de relecture humaine.

**Ce que nous enregistrons** quand un texte est refusé ou à relire : la date, le type de contenu, la catégorie, le
terme détecté, une empreinte technique du texte et un extrait d'au plus 200 caractères. **Pour un message privé,
nous ne conservons ni le texte ni d'extrait.** Les membres de l'équipe de modération consultent ces
enregistrements ; l'application ne leur donne pas accès à vos conversations privées.

**Sanctions automatiques.** Seuls les refus certains et les cas confirmés par un modérateur sont comptés, sur les
365 derniers jours. À la date de cette politique : les quatre premières infractions donnent un avertissement ; la
cinquième suspend le compte 24 heures ; le décompte continue, la dixième entraîne une nouvelle suspension et la
quinzième le bannissement. Un même texte renvoyé dans les dix minutes ne compte qu'une fois.

**Votre recours.** Une décision automatique peut être erronée. Vous pouvez contester une suspension depuis l'écran
du compte suspendu ; un modérateur l'examine. Pour un avertissement, un bannissement, ou pour connaître les
renseignements et les raisons à l'origine d'une décision, les faire corriger ou présenter vos observations, écrivez
à [ADRESSE]. Une personne examine alors votre demande.

**Conservation.** Les infractions et les sanctions sont conservées tant que votre compte existe, puis supprimées avec
lui. Le journal des décisions de modération est conservé sans lien direct avec votre compte. En cas de
bannissement, nous gardons une empreinte à sens unique (hachage) de votre adresse courriel, jamais l'adresse en
clair, pour empêcher une réinscription, jusqu'à la levée du bannissement, même si le compte est supprimé.

**Signalement d'images.** Une image signalée par trois membres différents peut être masquée temporairement, en
attendant la décision d'un modérateur.

## B. Politique de confidentialité : retouches ailleurs

- **Section 3 (finalités)**, après « modérer les contenus signalés » : « et filtrer automatiquement les textes
  interdits (voir la section 12) ».
- **Section 6 (vos droits)**, ajouter à la liste des lois : « et à la Loi sur la protection des renseignements
  personnels dans le secteur privé (Loi 25) pour les résidents du Québec ».
- **Section 13 (contact)**, ajouter : « Responsable de la protection des renseignements personnels :
  [RESPONSABLE], [ADRESSE]. »
- **Date de mise à jour** : celle du jour de la publication.

## C. Conditions d'utilisation : à ajouter à la section 8

Le message de refus affiché dans l'application renvoie aux Conditions d'utilisation, qui ne décrivent pas ces
sanctions. Ajouter :

> Certains textes sont vérifiés automatiquement à l'envoi. Un texte interdit est refusé et compte comme une
> infraction. Sur 365 jours : avertissements pour les quatre premières, suspension de 24 heures à la cinquième puis
> à la dixième, bannissement à la quinzième. Vous pouvez contester une suspension dans l'application ou écrire à
> [ADRESSE] pour toute décision. Le fonctionnement et les données conservées sont décrits dans la Politique de
> confidentialité.

---

## Hors de ce texte, à signaler à la personne qui le relira

- La Loi 25 demande aussi une évaluation écrite des facteurs relatifs à la vie privée quand des renseignements sont
  communiqués hors du Québec (hébergement Supabase et Vercel). Aucune n'existe dans le dépôt.
- La Loi 25 demande d'informer la personne qu'une décision est automatisée au moment de la décision. L'écran de
  suspension affiche le motif « Moderation automatique » (sans accents), mais le message de refus et d'avertissement
  ne dit pas que la décision est automatique : une phrase à ajouter dans l'application.
