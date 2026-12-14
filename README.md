# Ultra Forge

![Ultra Forge : le noyau lumineux qui représente le modèle, entre le panneau de réflexion et celui du shader](docs/screenshot.jpg)

> **English.** Describe a world in one sentence. NVIDIA's **Nemotron 3 Ultra** reasons about the scene, writes a GLSL raymarching shader, and your GPU compiles and renders it full screen, live. You watch the model's reasoning stream on the left and its code on the right. If the shader fails to compile, renders black, or runs too slowly, Ultra Forge measures it on your GPU and sends the compiler log or the measurements back to the model, which fixes its own code (up to 3 times). No dependencies: Node.js 22+ and a free API key from build.nvidia.com. The interface is in French; `npm run mock` replays canned answers so you can try it without a key.

Tu décris un monde en une phrase. **Nemotron 3 Ultra** (NVIDIA, 550 milliards de paramètres dont 55 milliards actifs par jeton) réfléchit à la scène, écrit un shader GLSL de raymarching, et ton GPU le compile et l'affiche en plein écran, en direct.

Ce que la démo montre du modèle :

- **Le raisonnement en direct.** Le panneau de gauche affiche la réflexion du modèle mot par mot : composition, éclairage, budget de calcul, pièges du langage GLSL.
- **Du code exécutable.** Le shader s'écrit dans le panneau de droite, puis il est compilé par ton GPU et tourne à 60 images par seconde.
- **L'auto-correction.** Si le compilateur refuse le shader, son journal d'erreurs est renvoyé au modèle, qui corrige son propre code. La boucle s'affiche en magenta. Les erreurs les plus fréquentes sont d'abord corrigées sur place en quelques millisecondes, sans aller-retour avec le modèle : un nombre entier écrit là où il faut un décimal (`float x = 0;`) ou sans le suffixe `u` dans un calcul non signé, un tableau initialisé avec des accolades, une variable qui porte le nom d'une fonction de GLSL (`float floor = …`). La retouche n'est gardée que si le shader compile ensuite entièrement, et elle est signalée dans le panneau de réflexion.
- **La vérification de l'image.** Un shader peut compiler et ne rien montrer. Avant de l'afficher, Ultra Forge le rend hors écran à trois instants et mesure sur ton GPU sa luminosité, son contraste et son temps de rendu. Si l'image est presque noire, uniforme, vide de toute forme ou surexposée, ou si le rendu est trop lent, ces mesures sont renvoyées au modèle, qui corrige son shader. Compilation et vérification partagent un maximum de 3 corrections par création.
- **La mémoire de la conversation.** Le mode « Faire évoluer » modifie la scène en cours (« plus de brume », « passe en hiver ») au lieu de repartir de zéro.
- **Les chiffres.** Le délai avant le premier jeton, le débit en jetons par seconde, le nombre de jetons de réflexion et de code, et la durée de chaque création.

## Lancer

Il faut Node.js 22 ou plus récent (aucune dépendance à installer).

1. Crée une clé API gratuite sur [la page du modèle sur build.nvidia.com](https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b).
2. Copie `.env.example` en `.env` et colle la clé après `NVIDIA_API_KEY=`.
3. Lance le serveur :

```powershell
npm start
```

4. Ouvre http://127.0.0.1:5177 dans Chrome ou Edge.

Pour tester l'interface sans clé, `npm run mock` rejoue des réponses préenregistrées. Ce mode n'appelle pas le modèle et l'affiche en permanence dans l'en-tête. Une nouvelle scène y passe par les deux corrections : le premier shader ne compile pas, la réparation compile mais noie la scène dans un brouillard trop dense, et la vérification le renvoie corriger.

Pour lancer un second serveur à côté du premier, ajoute un port : `node server.mjs --mock --port=5178`.

## Utiliser

| Action | Effet |
| --- | --- |
| Entrée | Lance la création |
| Échap | Arrête la génération |
| H | Masque l'interface (mode cinéma) |
| F | Plein écran |
| Clic-glisser sur la scène | Bouge la caméra (si le shader l'utilise) |

Les sélecteurs sous la zone de texte règlent la profondeur de réflexion :

- **Réflexion profonde** : le modèle raisonne longuement, ce qui donne les meilleurs résultats.
- **Réflexion rapide** : un effort moyen, plus rapide.
- **Sans réflexion** : le modèle écrit le code directement.

Chaque scène réussie est gardée dans la galerie en bas à gauche, même après fermeture du navigateur. Le panneau de code permet de copier le shader, de le télécharger (format Shadertoy, il se colle tel quel sur shadertoy.com) ou de faire une capture PNG.

## Confort visuel

Les scènes sont faites pour être regardées en plein écran, sans flash :

- **Un garde-fou anti-flash** s'applique à chaque scène générée. Il limite la vitesse à laquelle la luminosité de l'image peut changer : un passage du noir au blanc prend au moins une seconde. Un éclair devient une lueur douce, un stroboscope une légère ondulation. Les objets en mouvement passent sans traînée, parce qu'ils ne changent presque pas la luminosité d'ensemble.
- **Le noyau lumineux** qui représente le modèle pendant qu'il travaille suit le débit de jetons lissé sur plus d'une seconde. Il ne réagit pas à chaque rafale de jetons.
- **Les transitions** sont un fondu organique lent, sans bandes ni scintillement.
- **Le mode visionnage.** Une fois la scène prête, les panneaux de réflexion et de code s'effacent pour lui laisser tout l'écran. Les onglets « Réflexion » et « Shader » sur les côtés les rouvrent, Échap ou « Masquer » les referment, et ils reviennent d'eux-mêmes dès qu'une nouvelle création démarre. Le modèle est aussi invité à cadrer large, sujet entier et décor visible.
- **Les textes restent lisibles sur n'importe quelle scène.** Ceux qui sont posés sur l'image (mesures, état, étiquettes, onglets) ont leur propre fond sombre, et le titre d'une nouvelle scène apparaît sur un halo sombre diffus. Même devant une scène entièrement blanche, leur contraste reste au-dessus des seuils d'accessibilité WCAG.
- **Le réglage système « réduire les animations »** remplace le fondu par un simple fondu enchaîné court.
- **Les consignes données au modèle** interdisent les stroboscopes, les flashs plein écran et le bruit qui change à chaque image.

## Configuration

Toutes les options se règlent dans `.env` :

| Variable | Rôle |
| --- | --- |
| `NVIDIA_API_KEY` | Clé de l'API NVIDIA (prioritaire) |
| `AI_GATEWAY_API_KEY` | Alternative : Vercel AI Gateway |
| `NEMOTRON_MODEL` | Identifiant du modèle, `nvidia/nemotron-3-ultra-550b-a55b` par défaut |
| `NEMOTRON_BASE_URL` / `NEMOTRON_API_KEY` | Endpoint auto-hébergé compatible OpenAI (vLLM, SGLang, NIM) |
| `MAX_TOKENS` | Longueur maximale d'une réponse (réflexion comprise), 32000 par défaut |
| `PORT` | Port local, 5177 par défaut (l'option `--port=` en ligne de commande est prioritaire) |

## En cas de problème

- **HTTP 401 ou 403** : la clé est refusée. Vérifie qu'elle est complète dans `.env`, puis relance `npm start`.
- **HTTP 404** : le modèle n'est pas accessible avec cette clé, ou son identifiant a changé. Vérifie l'identifiant sur build.nvidia.com et règle `NEMOTRON_MODEL`.
- **HTTP 429** : la limite de requêtes de l'offre gratuite est atteinte. Attends une minute.
- **« Image presque noire » ou « rendu trop lent » pendant la vérification** : ce n'est pas une panne. Ultra Forge a mesuré un problème et demande au modèle de corriger son shader. Après 3 corrections, une scène encore sombre ou lente s'affiche quand même, avec un avertissement dans la ligne d'état.
- **« Trop lourd pour ce GPU »** : le rendu estimé dépasse 3 secondes par image en 1080p. La scène n'est pas affichée, pour éviter que le pilote graphique ne réinitialise l'écran. Relance la demande, ou demande une version plus légère.
- **L'écran se fige puis la scène disparaît** : le pilote graphique a réinitialisé le rendu. Relance la demande ou demande au modèle une version plus légère.
- **La scène saccade** : la résolution de départ est choisie d'après le temps de rendu mesuré, puis elle s'ajuste automatiquement entre 40 % et 100 % pour rester fluide. Le pourcentage s'affiche au survol de la mesure « Rendu ».

## Structure

```
server.mjs          serveur local : fichiers statiques et relais vers le modèle (la clé reste côté serveur)
lib/prompt.mjs      consignes données au modèle (format de sortie, contraintes GLSL, sécurité visuelle)
lib/skeleton.mjs    squelettes de shader éprouvés que le modèle prend pour base (scènes ouvertes, espaces fermés)
lib/recipes.mjs     recettes testées pour les sujets difficiles (cristaux facettés, objets lumineux)
lib/mock.mjs        réponse préenregistrée pour npm run mock
public/js/app.js    déroulé : réflexion, écriture, compilation, vérification, corrections, rendu
public/js/renderer.js  moteur WebGL2 : noyau lumineux, transitions, garde-fou anti-flash, résolution adaptative, mesure hors écran
public/js/shaders.js   shaders de l'interface et enveloppe des shaders générés
public/js/forge.js     flux du modèle, lecture de sa réponse, messages de réparation et de vérification
public/js/autofix.js   retouche locale des erreurs de compilation les plus fréquentes
```

Le serveur n'écoute que sur 127.0.0.1 et refuse les requêtes venant d'autres sites, pour que personne d'autre ne puisse consommer ta clé.

## Licence

[MIT](LICENSE).
