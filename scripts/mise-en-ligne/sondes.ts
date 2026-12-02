/**
 * Sondes HTTP de la mise en ligne et de la surveillance (issue 923) : premier octet et statut d'une adresse, lue comme Googlebot.
 * Contrôle « comme Google » (règle devops-web §2) : des adresses du plan du site jamais lues sur l'aperçu, refus au-delà du budget du
 * projet (`BUDGET.delaiMaxMs`, scripts/vitesse/seuils.ts) ou au premier 5xx. Observation à 10 % : la nouvelle version lue sur le domaine de
 * production par l'en-tête `Cloudflare-Workers-Version-Overrides` (versions du déploiement en cours seulement, doc Cloudflare « gradual deployments »).
 */
import { BUDGET } from '../vitesse/seuils'

export const UA_GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
/** Adresses du plan du site lues par le contrôle comme Google. */
export const ADRESSES_CONTROLE_GOOGLE = 20
/** Plans lus pour les tirer : fiches et marques (une page de rayon à froid lit jusqu'à 371 k lignes D1, mesuré le 01/12 : jamais tirée). */
export const MOTIF_PLANS_TIRES = /\/sitemaps\/(brands|cited-products)\//
export const PLANS_LUS_MAX = 4
export const DELAI_SONDE_MS = 30_000
/** Observation à 10 % : durée, pause entre deux tours, part maximale de 5xx. */
export const OBSERVATION = { dureeMs: 5 * 60_000, pauseMs: 30_000, taux5xxMax: 0 } as const
/** Nom du Worker (wrangler.jsonc), pour l'en-tête de version forcée. */
export const NOM_WORKER = 'pazoko'
const STATUT_ERREUR_SERVEUR = 500
const CENTILE_TEMPS = 0.9

export type Sonde = { url: string, statut: number, premierOctetMs: number }

/** Lit `url` sans suivre les redirections ; statut 0 = pas de réponse dans le délai (compté comme un 5xx). */
export async function sonder(url: string, entetes: Readonly<Record<string, string>> = {}): Promise<Sonde> {
  const debut = performance.now()
  try {
    const reponse = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA_GOOGLEBOT, ...entetes }, signal: AbortSignal.timeout(DELAI_SONDE_MS) })
    const premierOctetMs = Math.round(performance.now() - debut)
    await reponse.body?.cancel()
    return { url, statut: reponse.status, premierOctetMs }
  } catch {
    return { url, statut: 0, premierOctetMs: DELAI_SONDE_MS }
  }
}

export const estErreurServeur = (sonde: Sonde): boolean => sonde.statut === 0 || sonde.statut >= STATUT_ERREUR_SERVEUR

/** Centile 90 des premiers octets (0 sans sonde). */
export function centile90(sondes: readonly Sonde[]): number {
  const tries = sondes.map(s => s.premierOctetMs).sort((a, b) => a - b)
  return tries.length === 0 ? 0 : tries[Math.min(tries.length - 1, Math.ceil(CENTILE_TEMPS * tries.length) - 1)] ?? 0
}

/** Refus du contrôle comme Google : chaque adresse sous le budget, aucun 5xx ; null = vert. */
export function refusGoogle(sondes: readonly Sonde[], budgetMs: number = BUDGET.delaiMaxMs): string | null {
  if (sondes.length === 0) return 'aucune adresse lue dans le plan du site'
  const fautes = sondes.filter(s => estErreurServeur(s) || s.premierOctetMs > budgetMs)
  return fautes.length === 0 ? null
    : `${fautes.length}/${sondes.length} adresses hors budget (${budgetMs} ms) ou en 5xx : ${fautes.map(s => `${s.url} ${s.statut} ${s.premierOctetMs} ms`).join(' ; ')}`
}

/** Refus de l'observation : part de 5xx au-dessus du maximum, ou centile 90 du premier octet au-dessus du budget ; null = vert. */
export function refusObservation(sondes: readonly Sonde[], budgetMs: number = BUDGET.delaiMaxMs, taux5xxMax: number = OBSERVATION.taux5xxMax): string | null {
  if (sondes.length === 0) return 'aucune sonde'
  const erreurs = sondes.filter(estErreurServeur).length
  if (erreurs / sondes.length > taux5xxMax) return `${erreurs}/${sondes.length} réponses en 5xx ou sans réponse`
  const p90 = centile90(sondes)
  return p90 > budgetMs ? `premier octet p90 ${p90} ms au-dessus du budget ${budgetMs} ms` : null
}

/** Adresses `<loc>` d'un plan du site (index ou plan). */
export const locsDuPlan = (xml: string): string[] => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1] ?? '').filter(Boolean)

/** `n` éléments distincts tirés au hasard (`hasard` injectable pour les tests). */
export function tirer<T>(liste: readonly T[], n: number, hasard: () => number = Math.random): T[] {
  const reste = [...liste]
  const tires: T[] = []
  while (tires.length < n && reste.length > 0) tires.push(...reste.splice(Math.floor(hasard() * reste.length), 1))
  return tires
}

/** Même chemin, servi par `base` (le plan donne les adresses de production). */
export const surLaBase = (adresse: string, base: string): string => { const u = new URL(adresse); return `${base}${u.pathname}${u.search}` }

async function lireTexte(url: string): Promise<string> {
  const reponse = await fetch(url, { headers: { 'user-agent': UA_GOOGLEBOT }, signal: AbortSignal.timeout(DELAI_SONDE_MS) })
  if (!reponse.ok) throw new Error(`${url} : ${reponse.status}`)
  return reponse.text()
}

/** Contrôle comme Google sur `base` : plans tirés dans l'index, `ADRESSES_CONTROLE_GOOGLE` adresses tirées, lues une par une. */
export async function controleGoogle(base: string, n: number = ADRESSES_CONTROLE_GOOGLE): Promise<{ sondes: Sonde[], refus: string | null }> {
  const plans = tirer(locsDuPlan(await lireTexte(`${base}/sitemap.xml`)).filter(loc => MOTIF_PLANS_TIRES.test(loc)), PLANS_LUS_MAX)
  const adresses: string[] = []
  for (const plan of plans) adresses.push(...locsDuPlan(await lireTexte(surLaBase(plan, base))))
  const sondes: Sonde[] = []
  for (const adresse of tirer(adresses, n)) sondes.push(await sonder(surLaBase(adresse, base)))
  return { sondes, refus: refusGoogle(sondes) }
}

/** Observation de la version `id` sur le site de production pendant `OBSERVATION.dureeMs` : tours de sondes sur `chemins`, version forcée. */
export async function observer(site: string, id: string, chemins: readonly string[]): Promise<{ sondes: Sonde[], refus: string | null }> {
  const entetes = { 'Cloudflare-Workers-Version-Overrides': `${NOM_WORKER}="${id}"` }
  const fin = Date.now() + OBSERVATION.dureeMs
  const sondes: Sonde[] = []
  do {
    for (const chemin of chemins) sondes.push(await sonder(`${site}${chemin}`, entetes))
    if (refusObservation(sondes) && sondes.some(estErreurServeur)) break
    await new Promise(r => setTimeout(r, OBSERVATION.pauseMs))
  } while (Date.now() < fin)
  return { sondes, refus: refusObservation(sondes) }
}
