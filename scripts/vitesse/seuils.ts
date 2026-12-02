/**
 * Seuils et bornes du contrôle de vitesse (`npm run controle:vitesse`, issue 658). Seul fichier qui porte ces valeurs : le script, le rapport et
 * les tests les importent, aucun seuil n'est écrit ailleurs. Un dépassement se corrige à sa cause, jamais en relevant un seuil (CLAUDE.md, « Vitesse »).
 */

const MS_PAR_SECONDE = 1000
const OCTETS_PAR_MO = 1024 * 1024

/**
 * Paliers du temps total d'un passage (Lucas, 2026-11-25 : « dans le vert, c'est 0,5 seconde ; dans le orange, 1 seconde ; 2 secondes, c'est vraiment le max »),
 * à froid comme en cache, navigation au clic comprise. Chaque `maxMs` est inclus dans son palier ; au-delà du dernier, le passage est hors budget.
 * Du plus rapide au plus lent : le premier palier dont la borne couvre le temps est celui du passage.
 */
export const PALIERS = [
  { nom: 'vert', maxMs: 0.5 * MS_PAR_SECONDE },
  { nom: 'orange', maxMs: 1 * MS_PAR_SECONDE },
  { nom: 'rouge', maxMs: 2 * MS_PAR_SECONDE },
] as const

export type NomPalier = typeof PALIERS[number]['nom']

/** Budget de chaque page : le dernier palier est le maximum (Lucas, 2026-11-24), à froid comme en cache, navigation au clic comprise. */
export const BUDGET = {
  /** Au-delà, la page est un dépassement : vaut pour le délai du premier octet et pour le temps total (borne du palier rouge). */
  delaiMaxMs: PALIERS[2].maxMs,
  /** Photos de produit d'une page (toutes celles du HTML, y compris celles qui ne se chargent qu'au défilement). Plafond choisi par Lucas le 2026-11-25, juste au-dessus du pire mesuré ce jour-là (66 photos, page de genre). */
  photosNombreMax: 80,
  /** Poids estimé de ces photos à `LARGEUR_PHOTO_MESUREE_PX` (moyenne de l'échantillon pesé, multipliée par le nombre de photos du proxy). Plafond choisi par Lucas le 2026-11-25 (pire mesuré : 3,1 Mo, recherche). */
  photosPoidsMaxOctets: 4 * OCTETS_PAR_MO,
  /** Photos affichées depuis un autre domaine que le nôtre : toutes doivent passer par `/api/image` (hôte à ajouter à `HOTES_IMAGES_MARCHANDS`). */
  photosHorsProxyMax: 0,
  /** Photos pesées qui ne répondent pas en image. */
  photosEnErreurMax: 0,
} as const

/** Bornes d'un passage : le contrôle ne boucle pas, ne dépasse pas ce nombre de requêtes et s'arrête à sa durée maximale. */
export const LIMITES_PASSAGE = {
  /** Requêtes envoyées au plus, reprises et photos comprises (mesuré : ~64 pour un passage complet). */
  requetesMax: 80,
  /** Durée maximale du passage entier. */
  dureeMaxMs: 240 * MS_PAR_SECONDE,
  /** Attente entre la mesure à froid et la mesure en cache : le Worker range la copie après sa réponse (une relecture trop vite est encore un MISS). */
  pauseCacheMs: 2 * MS_PAR_SECONDE,
  /** Attente avant de remesurer une réponse 5xx ou sans réponse (un 503 isolé, une surcharge passagère) : une seule reprise. */
  pauseRepriseMs: 1.5 * MS_PAR_SECONDE,
  /** Photos pesées par famille (au plus) ; les autres ne sont que comptées. */
  photosEchantillon: 3,
} as const

/** Largeur à laquelle les photos sont pesées : celle de `srcset` que choisit un téléphone sur une grille à deux colonnes. */
export const LARGEUR_PHOTO_MESUREE_PX = 800

/** Recherches essayées (une tirée au sort par passage) : des requêtes courantes de la niche mode, pour que la page soit une vraie page de résultats. */
export const REQUETES_RECHERCHE: readonly string[] = ['robe noire', 'baskets blanches', 'manteau laine', 'sac cuir', 'jean droit', 'pull cachemire']

/** Profondeur minimale (segments après l'édition) d'une adresse du plan statique qui est un rayon (`/fr-fr/mode/femme/vetements` : 3). */
export const RAYON_PROFONDEUR_MIN = 3
