# pazoko-controle

Contrôle « comme Google » de la mise en ligne de pazoko.com, lancé depuis les machines américaines de GitHub (minutes gratuites des dépôts publics).

Il lit 20 pages du plan du site de l'aperçu, jamais lues avant, avec l'en-tête Googlebot, et classe chaque page par couleur (PALIERS_GOOGLE de sondes.ts). Il refuse si plus de 20 % des pages sont noires (plus de 3 s), ou dès qu'une seule page est en 5xx ou sans réponse.

- `scripts/mise-en-ligne/sondes.ts` : copie à l'identique du fichier de Pazoko. Ne se modifie pas ici : la mise en ligne compare son empreinte sha256 à celle de Pazoko et refuse le verdict si elle diffère.
- `scripts/controle.ts` : lance le contrôle et écrit `verdict.json` (adresse, jeton, pays vu par Cloudflare, empreintes, pages lues, refus).
- `.github/workflows/controle.yml` : déclenché à la main par la mise en ligne, sans secret.

Ce dépôt ne contient aucun secret ni code du site.
