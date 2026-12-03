/**
 * Appel de l'API PageSpeed Insights v5 (`pagespeedonline.googleapis.com`), jeton OAuth du compte de service Google (scripts/google-auth.ts),
 * et règles de cadence. Ni la clé ni le jeton ne sont affichés ni écrits.
 * Quotas de l'API (console Google Cloud, non confirmés par la doc publique qui n'en donne aucun) : 25 000 requêtes par jour, 240 par minute.
 */
import type { Strategie } from './analyse'

export const POINT_ENTREE = 'https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed'
/** Portées du jeton : celles qui ont donné un 200 (cloud-platform pour facturer le projet, openid listé par la découverte de l'API). */
export const SCOPE_PAGESPEED = 'https://www.googleapis.com/auth/cloud-platform openid'
/** Catégories demandées (énumération de l'API ; la navigation agentique est dans la découverte de l'API, PWA est dépréciée). */
export const CATEGORIES_API = ['PERFORMANCE', 'ACCESSIBILITY', 'BEST_PRACTICES', 'SEO', 'AGENTIC_BROWSING'] as const
export const CATEGORIE_AGENTIQUE = 'AGENTIC_BROWSING'
export const QUOTA_JOUR = 25_000
export const QUOTA_MINUTE = 240
/** Délai d'un appel : une analyse Lighthouse dure 10 à 60 s. */
export const DELAI_APPEL_MS = 150_000
export const TENTATIVES_MAX = 3
const PAUSE_REPRISE_MS = 20_000
const MS_PAR_MINUTE = 60_000
const STATUT_INTERDIT = 403
const STATUT_NON_AUTORISE = 401
const STATUT_TROP_DE_REQUETES = 429
const STATUT_MAUVAISE_REQUETE = 400
const STATUT_SERVEUR = 500

export type Verdict =
  | { genre: 'ok' }
  | { genre: 'api-desactivee' | 'auth' | 'quota-jour' | 'navigateur' | 'outil', arret: true, message: string }
  | { genre: 'categorie-refusee' | 'quota-minute' | 'serveur' | 'page-en-echec', arret: false, message: string }

const objet = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? v as Record<string, unknown> : {})

/** Ce que dit une réponse de l'API : une erreur d'arrêt (API non activée, jeton refusé, quota du jour) ne se réessaie pas. */
export function classerReponse(statut: number, corps: unknown): Verdict {
  if (statut >= 200 && statut < 300) return { genre: 'ok' }
  const erreur = objet(objet(corps).error)
  const message = typeof erreur.message === 'string' ? erreur.message : `HTTP ${statut}`
  const raison = JSON.stringify(erreur.details ?? '') + String(erreur.status ?? '')
  if (statut === STATUT_INTERDIT && (/SERVICE_DISABLED|accessNotConfigured/i.test(raison) || /has not been used|is disabled|not enabled/i.test(message))) {
    return { genre: 'api-desactivee', arret: true, message: `API PageSpeed Insights non activée sur le projet Google du compte de service : activer « PageSpeed Insights API » (pagespeedonline.googleapis.com) dans la console Google Cloud. Réponse : ${message}` }
  }
  if (statut === STATUT_INTERDIT || statut === STATUT_NON_AUTORISE) return { genre: 'auth', arret: true, message: `accès refusé par l'API (HTTP ${statut}) : ${message}` }
  if (statut === STATUT_TROP_DE_REQUETES) {
    return /per day|daily|jour/i.test(message) ? { genre: 'quota-jour', arret: true, message: `quota du jour atteint : ${message}` } : { genre: 'quota-minute', arret: false, message }
  }
  if (statut === STATUT_MAUVAISE_REQUETE && /categor/i.test(message)) return { genre: 'categorie-refusee', arret: false, message }
  if (statut >= STATUT_SERVEUR) return { genre: 'serveur', arret: false, message }
  return { genre: 'page-en-echec', arret: false, message }
}

/** Adresse d'appel : une analyse d'une page, `category` répété. */
export function adresseAppel(url: string, strategie: Strategie, categories: readonly string[], langue: string): string {
  const q = new URLSearchParams({ url, strategy: strategie.toUpperCase(), locale: langue })
  for (const categorie of categories) q.append('category', categorie)
  return `${POINT_ENTREE}?${q}`
}

export type ReponseApi = { statut: number, corps: unknown }

/** Un appel, sans nouvelle tentative ; un échec réseau ou un délai donne le statut 0. */
export async function appelerApi(url: string, strategie: Strategie, categories: readonly string[], langue: string, jeton: string, appeler: typeof fetch = fetch): Promise<ReponseApi> {
  try {
    const reponse = await appeler(adresseAppel(url, strategie, categories, langue), { headers: { authorization: `Bearer ${jeton}`, 'user-agent': 'Pazoko-pagespeed/1.0' }, signal: AbortSignal.timeout(DELAI_APPEL_MS) })
    return { statut: reponse.status, corps: await reponse.json().catch(() => null) }
  } catch (erreur) {
    return { statut: 0, corps: { error: { message: erreur instanceof Error ? erreur.message : String(erreur) } } }
  }
}

/** Pause avant la nouvelle tentative n (1 = première reprise) : croissante. */
export const pauseReprise = (tentative: number): number => PAUSE_REPRISE_MS * tentative

/** Délai à attendre avant de lancer un appel : 0 hors minutes évitées, sinon jusqu'au début de la première minute libre (minutes de l'heure, 0 à 59). */
export function attenteMinutes(maintenant: Date, interdites: ReadonlySet<number>): number {
  if (!interdites.has(maintenant.getMinutes())) return 0
  const debutMinute = maintenant.getTime() - (maintenant.getSeconds() * 1000 + maintenant.getMilliseconds())
  let decalage = 1
  while (decalage < 60 && interdites.has((maintenant.getMinutes() + decalage) % 60)) decalage++
  return debutMinute + decalage * MS_PAR_MINUTE - maintenant.getTime()
}
