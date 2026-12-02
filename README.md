# pazoko-controle

Contrôle « comme Google » de la mise en ligne de pazoko.com, lancé depuis les machines américaines de GitHub (minutes gratuites des dépôts publics).

Il lit 20 pages du plan du site de l'aperçu, jamais lues avant, avec l'en-tête Googlebot, et classe chaque page par couleur (PALIERS_GOOGLE de sondes.ts). Il refuse si une page est noire : plus de 3 s, 5xx ou sans réponse.

- `scripts/mise-en-ligne/sondes.ts` et `scripts/vitesse/seuils.ts` : copies à l'identique des fichiers de Pazoko. Ne se modifient pas ici : la mise en ligne compare leur empreinte sha256 à celle de Pazoko et refuse le verdict si elle diffère.
- `scripts/controle.ts` : lance le contrôle et écrit `verdict.json` (adresse, jeton, pays vu par Cloudflare, empreintes, pages lues, refus).
- `.github/workflows/controle.yml` : déclenché à la main par la mise en ligne, sans secret.

Ce dépôt ne contient aucun secret ni code du site.
