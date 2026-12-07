# Ouragan.sn — L'info en live

Site d'actualités sénégalaises : **Next.js 16** (App Router) avec **Payload CMS 3** intégré (administration sur `/admin`).

- Conception **mobile first** : les styles de base visent le téléphone, puis s'enrichissent à 640 px (tablette) et 1024 px (ordinateur, avec colonne latérale).
- Base de données : **PostgreSQL (Supabase)** en production, **SQLite** en local.
- Images : **Supabase Storage** (compatible S3) en production, dossier `media/` en local.

## Contenu (administration)

| Collection | Rôle |
|---|---|
| **Articles** | Titre, surtitre, chapô, image, contenu riche, rubrique, auteur, date, cases « À la une » et « Flash info ». Brouillons et historique des versions. |
| **Rubriques** | Nom, couleur, ordre, affichage dans le menu et sur l'accueil. Par défaut : Politique, Économie, Société, Culture, Sports, Vidéos. |
| **Auteurs** | Nom, fonction, photo, biographie. |
| **Médias** | Images (redimensionnées automatiquement : vignette, carte, grand format). |
| **Utilisateurs** | Comptes de connexion à l'administration. |

## Pages publiques

- `/` : bandeau « En direct » (articles « Flash info »), bloc « À la une », un bloc par rubrique, colonne « Dernières infos ».
- `/rubrique/[slug]` : articles d'une rubrique, paginés.
- `/direct/[slug]` : **mode Live** d'un grand événement (élections, match, Magal…). Les messages apparaissent sans recharger : la page interroge `/direct/[slug]/flux` toutes les 10 s (réponse mise en cache 5 s par Cloudflare, hors `/api`). Un direct « En cours » s'affiche en bandeau rouge en haut de l'accueil et dans le menu. Côté admin : *Directs* → ouvrir le direct → bloc « Publier dans le direct ».
- `/direct` : liste des directs.
- `/article/[slug]` : article complet, partage WhatsApp / Facebook / X, « À lire aussi », données structurées `NewsArticle` pour Google.

## Démarrer en local

Prérequis : Node.js 22+ et pnpm.

```bash
cp .env.example .env      # SQLite par défaut, rien d'autre à installer
pnpm install
pnpm dev                  # les 6 rubriques sont créées automatiquement au premier démarrage
                          # http://localhost:3000 — admin : http://localhost:3000/admin
```

Au premier passage sur `/admin`, Payload demande de créer le compte administrateur.

## Mise en production

### 1. Supabase (base de données + images)

1. Créer un projet sur [supabase.com](https://supabase.com) (région la plus proche : Europe).
2. **Base** : *Project Settings → Database → Connection string → Session pooler* → c'est `DATABASE_URL`.
3. **Images** : *Storage* → créer un bucket **public** nommé `media`, puis *Storage → S3 Connection* → créer une clé d'accès. On obtient `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.

### 2. Hostinger (application Node.js)

- Déployer depuis GitHub (dépôt `layesamake/ouragan`, branche `main`) en application **Node.js 22**.
- Commande de build : `pnpm install && pnpm build` — commande de démarrage : `pnpm start`.
- Variables d'environnement : `DATABASE_URL`, `PAYLOAD_SECRET` (longue chaîne aléatoire), `NEXT_PUBLIC_SERVER_URL=https://ouragan.sn`, `S3_BUCKET=media`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
- Les migrations de la base s'appliquent **automatiquement au démarrage**.
- Au premier démarrage, les 6 rubriques (Politique, Économie, Société, Culture, Sports, Vidéos) sont créées automatiquement si la base est vide.

### 3. Cloudflare (DNS)

Pointer `ouragan.sn` et `www` vers l'adresse fournie par Hostinger pour le site, puis activer le SSL.

### 4. Rédaction IA (deux éditions par jour, facultatif)

Chaque jour à **9 h 00 et 18 h 00 GMT** (heure de Dakar), GitHub Actions (`.github/workflows/daily-news-cron.yml`) appelle `GET /api/cron/generate-news?group=…&publish=1`. À chaque édition, la route recherche et **publie 2 articles par rubrique** (Politique, Économie, Société, Culture, Sports, Afrique, International ; la rubrique Vidéos n'est pas alimentée). Elle traite d'abord les articles **à la une** des médias (rubrique « À la une » du flux, haut de la page d'accueil, sujet repris par plusieurs médias), écarte les doublons (même adresse, ou même événement qu'un article des 3 derniers jours), les faits divers et la presse people, puis les fait **réécrire par Claude** en citant le média d'origine, avec la **photo d'origine de l'article**, créditée « Photo : <média> ». À défaut, une photo libre est prise sur Wikimedia Commons, puis sur Pexels. Chaque article se termine par un lien « Source ». Lancé à la main avec le mode `draft`, le workflow crée des brouillons à relire au lieu de publier.

Quatre groupes de médias, un appel chacun (Cloudflare coupe chaque requête à 100 s) :

| Groupe | Médias | Rubriques (2 articles chacune) |
| --- | --- | --- |
| `senegal` | Le Soleil, APS, Seneweb, SeneNews, PressAfrik | Politique, Économie, Société, Culture (choisie par l'IA) |
| `sport` | wiwsport, DSPORTS | Sports |
| `afrique` | Jeune Afrique, BBC Afrique, RFI, Sputnik Afrique | Afrique |
| `international` | La Presse, BFMTV, TASS, IRNA | International |

Le quota se compte par édition, en GMT : tous les articles créés par l'IA depuis 9 h 00 (édition du matin) ou depuis 18 h 00 (édition du soir, jusqu'à 9 h le lendemain) en font partie. Un lancement en retard, une relance ou un second déclencheur (GitHub et cron-job.org) ne publie donc jamais de deuxième série : il complète seulement les rubriques encore incomplètes (le workflow relance seul un groupe interrompu faute de temps).

Économie de crédits : consigne mise en cache, réflexion désactivée, texte source limité à 4 000 caractères, seuls les titres récents proches du sujet sont envoyés, et les doublons évidents sont écartés sans appel à l'IA. Le rapport JSON donne `aiCalls`, les jetons consommés (`usage`) et `estimatedCostUsd`.

- **Hostinger** (variables d'environnement) : `ANTHROPIC_API_KEY`, `CRON_SECRET` (longue chaîne aléatoire), et facultativement `ANTHROPIC_MODEL` (par défaut `claude-haiku-5-5`) et `PEXELS_API_KEY` (clé gratuite sur pexels.com/api, dernier secours pour la photo).
- **GitHub** (*Settings → Secrets and variables → Actions*) : secret `CRON_SECRET`, même valeur que sur Hostinger. Variable facultative `SITE_URL` (par défaut `https://ouragan.sn`).
- Lancer à la main : onglet *Actions* → *Rédaction IA quotidienne* → *Run workflow*, ou :
  `curl -H "Authorization: Bearer $CRON_SECRET" "https://ouragan.sn/api/cron/generate-news?group=sport&publish=1"`
- Au plus 3 articles par média sénégalais généraliste et 2 par autre média à chaque passage, 30 appels à l'IA au plus. Un même événement couvert par plusieurs médias ne donne qu'un seul article (l'IA compare avec les articles des 3 derniers jours). Les articles récents restés sans photo la reçoivent au passage suivant. Le rapport JSON détaille chaque article (créé, doublon, filtré, trop court, erreur) et l'état des quotas (`quotas`).

## Modifier le schéma (ajouter un champ…)

Après une modification dans `src/collections/`, générer une migration avec une base PostgreSQL :

```bash
DATABASE_URL=postgresql://… pnpm payload migrate:create nom-du-changement
pnpm generate:types
```

## Scripts utiles

| Commande | Effet |
|---|---|
| `pnpm dev` | Serveur de développement |
| `pnpm build` / `pnpm start` | Build et démarrage en production |
| `pnpm seed` | Recrée les rubriques manquantes |
| `pnpm generate:types` | Régénère `src/payload-types.ts` |
| `pnpm lint` | Vérifie le code |
