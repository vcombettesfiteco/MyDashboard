# MyDashboard

Tableau de bord personnel servi en local sur http://localhost:3100. Il affiche dans une seule page :

- les tickets Jira du sprint, avec une tuile par statut ;
- l'état des MEP et de la recette (RE7) ;
- les assistances GestInfo et la Supervision ;
- les congés, l'agenda Outlook et l'usage de Claude Code ;
- un mot de japonais du jour et une liste de rappels (ToDo) ;
- une barre « Rechercher » qui cherche à la fois dans les notes Obsidian et la documentation, et qui passe en mode raccourci quand la saisie commence par « : » (`:ut:`, `:soc:`, `:site:`, `:start:`, `:open:`, `:note:`, `:to:`, `:help` pour la liste des touches raccourci) ;
- un mode JARVIS (Ctrl+Shift+Espace ou « :jarvis: » dans la barre Rechercher) : thème HUD cyan, tuiles disposées autour du noyau de JARVIS (anneaux façon loader, iris qui suit la souris) ;
- un mode blanc pour le thème normal (Ctrl+Shift+L ou « :white: » dans la barre Rechercher) ;
- les données des tuiles sont mises à jour à heures fixes : 8h, 10h30, 14h et 16h (la page se recharge toute seule quelques minutes après). Ouvrir un onglet ou appuyer sur F5 affiche les dernières données sans rappeler Jira, GestInfo, Outlook… (seul l'usage Claude, lu dans des fichiers locaux, reste en direct).

Le serveur ne dépend que de Node.js (version 22 ou plus) et de quelques paquets npm. Il n'y a ni framework ni étape de build.

## Installation

```powershell
npm install
copy .env.example .env    # puis remplir .env (identifiants, URL, chemins)
npm start
```

`npm start` lance le serveur en mode surveillance : il redémarre tout seul quand `server.js`, `src\`, `public\` ou `.env` changent, et la page ouverte se recharge d'elle-même.

### Démarrage automatique sous Windows

`scripts\start-hidden.vbs` démarre le serveur sans fenêtre et le relance s'il ne répond plus. Pour le lancer à l'ouverture de session, mettre un raccourci vers ce script dans le dossier `shell:startup`. Les journaux vont dans `logs\` :

- `server.log` : journal du serveur ;
- `server.previous.log` : journal du lancement précédent ;
- `supervisor.log` : relances faites par le script.

Pour relancer à la main : arrêter les processus `wscript.exe` (start-hidden.vbs) et `node.exe` du dashboard, puis double-cliquer sur le script.

### Icône JARVIS dans la barre des tâches

`start-hidden.vbs` lance aussi `scripts\jarvis-tray.vbs` (PowerShell + `jarvis-tray.cs`, sans dépendance) : une icône d'anneau cyan dans la zone de notification (parmi les icônes cachées, flèche ^ près de l'horloge ; l'épingler dans la barre via Paramètres > Personnalisation > Barre des tâches si besoin). **Ctrl+Maj+Alt+J** (raccourci global) ou un clic sur l'icône affiche l'œil de JARVIS au centre de l'écran (transparent, toujours au premier plan, les clics passent au travers) ; la même combinaison le cache. L'anneau est vif quand l'œil est affiché, terne sinon. Clic droit : menu, avec « Quitter ».

Dès que l'œil est affiché, le micro écoute (`scripts\jarvis-voice.cs`) ; ce qui est dit est transcrit au fil de la parole, en local, par [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (rien n'est envoyé sur internet), jusqu'à **1,5 s de silence** ; le texte s'affiche dans une bulle en haut à droite de l'œil (« Ouverture du micro… » le temps que le micro démarre, souvent près d'une seconde : attendre « Je t'écoute… » pour parler ; « Transcription… » pendant le calcul, quelques secondes ; la bulle disparaît au bout de 20 s). Pendant l'écoute, l'œil suit la voix : il gonfle et brille plus fort avec le volume, des ondes partent du noyau à chaque syllabe appuyée, son halo passe du bleu profond (voix grave) au blanc (voix aiguë) selon l'intonation, et la pupille se resserre sur les aigus.

Une **question** (phrase finissant par « ? » ou commençant comme une question : quel, comment, pourquoi, combien…) reçoit une réponse de JARVIS dans une seconde bulle, sous la transcription (`scripts\jarvis-answer.cs`, environ 2 s). Elle passe par Claude Code en ligne de commande (`claude -p`, modèle Haiku, avec ton compte Claude : la question est envoyée à Anthropic), avec seulement les réglages locaux (`--setting-sources local` : ni plugins ni hooks, d'où un démarrage rapide). Chaque question est posée seule (sans historique : les réponses précédentes ne sont pas renvoyées), et rien n'est gardé après la réponse : la photo du dashboard est supprimée, Claude Code n'enregistre pas la session (`--no-session-persistence`) et le dossier vide qu'il crée est effacé. L'enregistrement vocal est lui aussi supprimé juste après la transcription.

Pour répondre, JARVIS n'a **pas d'accès à internet** ni aux commandes : seulement la lecture de fichiers (outils Read, Grep, Glob), et uniquement dans :
- les données du dashboard : avant chaque question, les tuiles (sprint, tickets, assistances, releases, congés, agenda, supervision, rappels, usage Claude) sont lues sur `http://localhost:3100` et écrites dans `%USERPROFILE%\.mydashboard\jarvis\dashboard.json`, supprimé après la réponse ;
- les dossiers de `C:\Fiteco`, **sauf `PRIVE` et `ZIPDocs`**. Chaque dossier autorisé est ouvert séparément (un nouveau dossier est pris en compte tout seul), et `PRIVE` et `ZIPDocs` sont en plus interdits par des règles de refus.

Compter environ 2 s pour une question générale, 4 à 8 s quand il faut chercher dans les fichiers. Après une réponse, **Maj+Espace** (œil affiché) lance une nouvelle session d'écoute, qui remplace les bulles et abandonne la demande précédente ; si rien n'a été compris, JARVIS se remet à écouter tout seul. Le micro est fermé entre la fin d'une écoute et la suivante, et quand l'œil est masqué. Tant que l'œil est affiché, Maj+Espace est réservé à JARVIS ; Espace seul fonctionne normalement dans les autres applications. Whisper s'installe dans `%USERPROFILE%\.mydashboard\whisper` :

- `bin\Release\whisper-cli.exe` : contenu de `whisper-bin-x64.zip` (releases GitHub de whisper.cpp) ;
- un modèle `ggml-*.bin` de [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) : `ggml-large-v3-turbo-q5_0.bin` (547 Mo, le meilleur en français), pris en priorité s'il y en a plusieurs.

### Extension « Nouvel onglet »

`newtab-extension\` est une extension Chrome qui affiche le dashboard dans chaque nouvel onglet. Pour l'installer : `chrome://extensions`, activer le Mode développeur, puis « Charger l'extension non empaquetée » et choisir ce dossier.

## Organisation du code

```
server.js                 Serveur HTTP : routes, fichiers statiques, compression, démarrage
src/
  config.js               Toutes les variables de .env, avec leurs valeurs par défaut
  cache.js                Cache des sources (renvoie la dernière valeur tout de suite ; heures de mise à jour REFRESH_TIMES)
  page.js                 HTML de la page (tuiles, icônes)
  launcher.js             Raccourcis start: (Windows Terminal) et open: (dossiers)
  backup.js               Sauvegardes automatiques du code (OneDrive) et de .env (profil)
  lib/                    Outils partagés : HTTPS interne, MongoDB, texte et durées
  sources/                Une source de données par fichier, chacune renvoie des données simples (JSON)
    jira.js               Tuiles par statut, résumé du sprint, « Mes tickets »
    releases.js           Tuiles MEP et RE7 (Assistant MEP, Azure DevOps, tests auto)
    assistances.js        Assistances GestInfo (MySQL)
    supervision.js        Blocs et indicateurs de Supervision (MongoDB et API)
    conges.js             Planning des congés (Excel) et soldes
    calendar.js           Agenda (calendrier Outlook publié en ICS)
    docs.js               Index et recherche de la documentation
    obsidian.js           Notes Obsidian (recherche, création)
    lookups.js            Recherches ut:, site:, soc: (GestInfo, AD, MongoDB)
    todos.js              Rappels de la tuile ToDo
    claude-usage.js       Estimation de l'usage Claude Code (journaux locaux)
  data/japanese-words.js  Liste des mots du jour
public/                   Fichiers envoyés au navigateur
  style.css               Tout le style de la page
  live-reload.js          Rechargement de la page quand le serveur redémarre
  core.js                 Bases : horloge, outils DOM, copie dans le presse-papiers
  tiles.js                Chargement et affichage des tuiles
  search.js               Recherches, formulaire de note, raccourcis (« : » dans la barre Rechercher), raccourcis clavier
  layout.js               Déplacement et redimensionnement des tuiles, rechargements programmés
  theme.js, light.css     Mode blanc du thème normal (Ctrl+Shift+L ou « :white: » dans Rechercher)
  jarvis.js, jarvis.css   Mode JARVIS (Ctrl+Shift+Espace ou « :jarvis: » dans Rechercher) : thème HUD, tuiles autour du noyau, transitions
scripts/start-hidden.vbs  Démarrage automatique sous Windows
scripts/jarvis-tray.*     Icône JARVIS (zone de notification) et œil affiché par Ctrl+Maj+Alt+J ; jarvis-voice.cs : micro + Whisper ; jarvis-answer.cs : réponses (Claude)
newtab-extension/         Extension Chrome « Nouvel onglet »
```

Les scripts de `public\` sont des scripts classiques qui partagent la portée globale de la page. Ils sont chargés dans l'ordre indiqué ci-dessus, défini dans `src/page.js`. Le serveur les envoie avec une version (`?v=…`) : le navigateur les garde en cache tant qu'ils ne changent pas.

## Données et données stockées

| Donnée | Emplacement |
|---|---|
| Cache des sources (redémarrage instantané) | `%TEMP%\mydashboard-cache.json` |
| Index de la documentation | `%TEMP%\mydashboard-docs-index.json` |
| Rappels ToDo | `%USERPROFILE%\.mydashboard\todos.json` |
| Disposition des tuiles | stockage local du navigateur (clé `tile-layout`) |
| Sauvegardes du code (une par jour de changement, 30 gardées) | `OneDrive\Documents\MyDashboard-sauvegardes\aaaa-mm-jj` (`BACKUP_DIR`, `BACKUP_KEEP`) |
| Sauvegarde de `.env` (jamais sur OneDrive) | `%USERPROFILE%\.mydashboard\env-backup\.env` |
| Journal de JARVIS | `logs\jarvis.log` |

## Restaurer après une perte de fichiers

Le dashboard ne dépend pas de Claude : seuls Node.js et les scripts de `scripts\` le font tourner. Seules les réponses vocales de JARVIS utilisent la commande `claude` ; sans elle, JARVIS affiche « Pas de réponse » et le reste marche.

Le serveur sauvegarde ses propres fichiers (`src/backup.js`) au démarrage et aux heures de mise à jour, seulement s'ils ont changé.

Si des fichiers manquent :
1. Copier le dernier dossier de `MyDashboard-sauvegardes` vers `C:\Fiteco\Autres\MyDashboard` (sans le fichier `.fingerprint`), puis copier `%USERPROFILE%\.mydashboard\env-backup\.env` dans le dossier.
2. `npm install`, puis lancer `scripts\start-hidden.vbs` (ou `npm start`).

Les rappels sont volontairement hors du dossier du projet. S'ils y étaient, chaque écriture relancerait le serveur surveillé et rechargerait la page.

## Ajouter une tuile

1. **Source** : créer `src/sources/ma-source.js`, qui exporte une fonction `async getMaDonnee()` renvoyant un objet JSON. Les réglages vont dans `src/config.js` et `.env.example`.
2. **Route** : dans `server.js`, ajouter la tuile à `DATA_ROUTES`, par exemple :
   ```js
   '/api/ma-donnee': () => cached('ma-donnee', SCHEDULED, getMaDonnee),
   ```
   Les données sont mises en cache et mises à jour en arrière-plan aux heures de `REFRESH_TIMES` (`src/cache.js`). Une durée en millisecondes à la place de `SCHEDULED` les rafraîchit plutôt dès qu'elles sont plus vieilles que cette durée.
3. **HTML** : dans `src/page.js`, ajouter la tuile dans `<main>`, sur le modèle des autres :
   ```html
   <div class="card" id="ma-tuile"><div class="card-title">MA TUILE</div>…</div>
   ```
   Le mot-clé de la tuile vient de son `id` (ou de `data-tile`).
4. **Code client** : dans `public/tiles.js`, ajouter une fonction `loadMaDonnee()` qui appelle `fetch('/api/ma-donnee')` et remplit la tuile (utiliser `el()` de `core.js`). L'appeler au chargement, et dans un `setInterval` si besoin.
5. **Style et place** : dans `public/style.css`, la place par défaut se règle avec `#ma-tuile { grid-row: …; grid-column: …; }`. La grille fait 5 colonnes : la rangée 1 est le bandeau du haut, les tuiles commencent à la rangée 2. Une fois en place, chacun peut déplacer ou redimensionner la tuile à la souris.

## Points d'attention

- **Secrets** : `.env` contient des identifiants. Il ne doit jamais être partagé ni ajouté à git (il est dans `.gitignore`).
- **Lecture seule** : les sources lisent les bases (GestInfo, MongoDB, AD) avec des comptes en lecture seule, et seulement les champs listés dans le code. Les mots de passe, jetons et IBAN ne sont jamais lus.
- **Actions protégées** : les requêtes qui agissent (POST : ouvrir un terminal, écrire une note ou un rappel…) doivent porter l'en-tête `X-MyDashboard: 1`. Une autre page web ne peut donc pas les déclencher.
- **Calibrage de la tuile Usage Claude** : les limites (`CLAUDE_LIMIT_*`) sont calibrées à la main d'après les pourcentages affichés dans l'application Claude. Si elles valent 0, la tuile affiche « ? » au lieu des pourcentages. `CLAUDE_WEEKLY_RESET` doit rester une date ISO valide.
