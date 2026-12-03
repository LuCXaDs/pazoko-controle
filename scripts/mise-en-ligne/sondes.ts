/**
 * Sondes HTTP de la mise en ligne et de la surveillance (issue 923) : premier octet et statut d'une adresse, lue comme Googlebot.
 * Contrôle « comme Google » (règle devops-web §2) : des adresses du plan du site jamais lues sur l'aperçu, chacune classée par
 * couleur (`PALIERS_GOOGLE`), refus au premier 5xx ou au-dessus de `PART_NOIRES_MAX` pages noires (trop lentes). Observation à 10 %, même refus : la nouvelle version lue sur le domaine de
 * production par l'en-tête `Cloudflare-Workers-Version-Overrides` (versions du déploiement en cours seulement, doc Cloudflare « gradual deployments »).
 */
export const UA_GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
/** Adresses du plan du site lues par le contrôle comme Google. */
export const ADRESSES_CONTROLE_GOOGLE = 20
/** Plans lus pour les tirer : fiches et marques (une page de rayon à froid lit jusqu'à 371 k lignes D1, mesuré le 01/12 : jamais tirée). */
export const MOTIF_PLANS_TIRES = /\/sitemaps\/(brands|cited-products)\//
export const PLANS_LUS_MAX = 4
export const DELAI_SONDE_MS = 30_000
/**
 * Couleurs d'une page du contrôle comme Google (Lucas, 2026-12-02, issue 989), chaque `maxMs` inclus ; au-delà du dernier palier : noir.
 * Vert, orange et rouge passent ; noir passe jusqu'à `PART_NOIRES_MAX` des pages lues ; tout ce qui n'est pas vert est à retravailler ensuite.
 * Seule source de ces seuils : `controle:vitesse` refuse d'après eux aussi (`refusGoogle`, sur le temps total).
 */
export const PALIERS_GOOGLE = [
  { couleur: 'vert', maxMs: 2_000 },
  { couleur: 'orange', maxMs: 2_500 },
  { couleur: 'rouge', maxMs: 3_000 },
] as const
export const COULEUR_NOIRE = 'noir'
/** Part maximale, incluse, de pages noires par lenteur (Lucas, 2026-12-02) : au-dessus, refus. Un 5xx ou une absence de réponse refuse à lui seul. */
export const PART_NOIRES_MAX = 0.2
export type CouleurGoogle = typeof PALIERS_GOOGLE[number]['couleur'] | typeof COULEUR_NOIRE
/** Observation à 10 % : durée, pause entre deux tours. */
export const OBSERVATION = { dureeMs: 5 * 60_000, pauseMs: 30_000 } as const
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

/** Couleur d'une page du contrôle comme Google ; un 5xx ou une absence de réponse est noir, quel que soit son temps. */
export function couleurGoogle(sonde: Sonde): CouleurGoogle {
  const palier = PALIERS_GOOGLE.find(p => sonde.premierOctetMs <= p.maxMs)
  return estErreurServeur(sonde) || !palier ? COULEUR_NOIRE : palier.couleur
}

/** Rapport du contrôle comme Google : une ligne par page lue, refusée ou non (couleur, durée, statut, adresse). */
export const lignesGoogle = (sondes: readonly Sonde[]): string[] => sondes.map(s => `  ${couleurGoogle(s)}  ${s.premierOctetMs} ms  ${s.statut}  ${s.url}`)

/** Page qui passe sans être verte : à retravailler après la mise en ligne de `version`. */
export type ARetravailler = { url: string, premierOctetMs: number, couleur: CouleurGoogle, version: string }

export const pagesARetravailler = (sondes: readonly Sonde[], version: string): ARetravailler[] => sondes
  .map(s => ({ url: s.url, premierOctetMs: s.premierOctetMs, couleur: couleurGoogle(s), version }))
  .filter(p => p.couleur !== PALIERS_GOOGLE[0].couleur)

/**
 * Refus des sondes ; null = passe. Règle unique du contrôle comme Google (aperçu) et de l'observation à 10 % : aucune page lue, un seul 5xx ou
 * une seule absence de réponse refuse ; les pages noires par lenteur ne refusent qu'au-dessus de `PART_NOIRES_MAX`.
 */
export function refusGoogle(sondes: readonly Sonde[]): string | null {
  if (sondes.length === 0) return 'aucune adresse lue'
  const liste = (pages: readonly Sonde[]): string => pages.map(s => `${s.url} ${s.statut} ${s.premierOctetMs} ms`).join(' ; ')
  const erreurs = sondes.filter(estErreurServeur)
  if (erreurs.length > 0) return `${erreurs.length}/${sondes.length} adresses en 5xx ou sans réponse (une seule refuse) : ${liste(erreurs)}`
  const noires = sondes.filter(s => couleurGoogle(s) === COULEUR_NOIRE)
  const part = noires.length / sondes.length
  return part <= PART_NOIRES_MAX ? null
    : `${noires.length}/${sondes.length} adresses noires, soit ${(part * 100).toFixed(1)} % (plus de ${PALIERS_GOOGLE[PALIERS_GOOGLE.length - 1].maxMs} ms ; maximum admis : ${PART_NOIRES_MAX * 100} %) : ${liste(noires)}`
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
    if (sondes.some(estErreurServeur)) break
    await new Promise(r => setTimeout(r, OBSERVATION.pauseMs))
  } while (Date.now() < fin)
  return { sondes, refus: refusGoogle(sondes) }
}
