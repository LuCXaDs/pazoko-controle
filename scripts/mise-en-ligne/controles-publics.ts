/**
 * Contrôles des six modes du dépôt public `LuCXaDs/pazoko-controle` (issue 989), lus à l'identique par son lanceur (`outils/controle-public/lanceur.ts`).
 * Fichier copié dans le dépôt public (`FICHIERS_COPIES`) : rien ici ne lit le code, la base ni un secret du site. Ce que le site seul sait (pages à lire,
 * largeurs d'images du code) arrive en entrées du workflow, écrites par le Workflow de mise en ligne.
 * Seuils : aucun neuf. Les temps suivent `refusGoogle` (sondes.ts, `PALIERS_GOOGLE`, `PART_NOIRES_MAX`) ; les photos suivent `src/lib/surveillance/photos.ts` et
 * l'erreur de page de PageSpeed suit `outils/pagespeed` ; un test (src/__tests__/mise-en-ligne/controlesPublics.test.ts) compare leurs constantes.
 */
import { DELAI_APPEL_MS, adresseAppel, classerReponse } from '../../outils/pagespeed/api'
import { MOTIF_ERREUR_PAGE, extraireMesure } from '../../outils/pagespeed/analyse'
import { DELAI_SONDE_MS, UA_GOOGLEBOT, controleGoogle, observer, refusGoogle, sonder, type Sonde } from './sondes'
import { MODES_PUBLICS, type ModePublic } from './verdict-public'

export type Entrees = { mode: ModePublic, adresse: string, version: string, pages: readonly string[], largeurs: readonly number[] }
export type Resultat = { sondes: Sonde[], refus: string | null, notes: string[] }
export type ReponseImage = { statut: number, type: string }
/** Ce que les contrôles lisent sur le réseau : injecté, pour des tests sans réseau. */
export type Reseau = {
  texte: (url: string) => Promise<string>
  image: (url: string) => Promise<ReponseImage>
  pagespeed: (url: string) => Promise<{ statut: number, corps: unknown }>
  pause: (ms: number) => Promise<void>
}

/** Séparateur des listes données au workflow (pages, largeurs). */
export const SEPARATEUR_LISTE = ','
/** Variables d'environnement du lanceur, une par entrée du workflow. */
export const ENV = { mode: 'MODE', adresse: 'ADRESSE', version: 'VERSION', pages: 'PAGES', largeurs: 'LARGEURS' } as const

/** Lit les entrées du workflow ; une entrée invalide lève (un contrôle qui ne sait pas quoi lire ne prouve rien). */
export function lireEntrees(env: Readonly<Record<string, string | undefined>>): Entrees {
  const mode = env[ENV.mode] ?? ''
  const adresse = env[ENV.adresse] ?? ''
  if (!MODES_PUBLICS.some(m => m === mode)) throw new Error(`mode inconnu : « ${mode} »`)
  if (!/^https:\/\/[^/\s]+$/.test(adresse)) throw new Error(`adresse invalide : « ${adresse} » (https://hôte, sans chemin)`)
  const liste = (cle: string): string[] => (env[cle] ?? '').split(SEPARATEUR_LISTE).map(x => x.trim()).filter(Boolean)
  const pages = liste(ENV.pages)
  if (pages.some(p => !p.startsWith('/'))) throw new Error(`page invalide dans ${ENV.pages} : un chemin commence par /`)
  const largeurs = liste(ENV.largeurs).map(Number)
  if (largeurs.some(l => !Number.isInteger(l) || l <= 0)) throw new Error(`largeur invalide dans ${ENV.largeurs}`)
  const version = env[ENV.version] ?? ''
  if (mode === 'observation' && !/^[0-9a-f-]{36}$/.test(version)) throw new Error(`${ENV.version} : identifiant de version attendu pour l'observation`)
  return { mode: mode as ModePublic, adresse, version, pages, largeurs }
}

// --- Photos (règle de src/lib/surveillance/photos.ts : chaque largeur et l'original répondent 200 en image) ---
export const ROUTE_PROXY_IMAGE = '/api/image'
export const PARAM_URL_IMAGE = 'u'
export const PARAM_LARGEUR_IMAGE = 'w'
export const CANDIDATES_MAX = 12
export const PHOTOS_VIVANTES_MIN = 3
export const PAUSE_RELECTURE_MS = 15_000
const STATUT_OK = 200
const STATUTS_MORTS: readonly number[] = [404, 410, 502]
const STATUTS_ABSENTS: readonly number[] = [404, 410]
const TYPE_IMAGE = /^image\//i

export type PhotoProxy = { adresse: string, hote: string, largeurs: readonly number[] }
type Largeur = number | null

const ENTITES: readonly (readonly [string, string])[] = [['&amp;', '&'], ['&quot;', '"'], ['&#x27;', "'"], ['&#39;', "'"]]
const decoder = (texte: string): string => ENTITES.reduce((resultat, [entite, valeur]) => resultat.split(entite).join(valeur), texte)
const MOTIF_IMG = /<img\b[^>]*>/gi
const MOTIF_ATTRIBUT = /\b(src|srcset)=(?:"([^"]*)"|'([^']*)')/gi
const MOTIF_CANDIDAT = /^(\S+)\s+\d+w$/

/** Photos du proxy d'un HTML (une même adresse une fois), avec les largeurs que leur `srcset` annonce. */
export function photosProxy(html: string, base: string): PhotoProxy[] {
  const vues = new Set<string>()
  const photos: PhotoProxy[] = []
  for (const [balise] of html.matchAll(MOTIF_IMG)) {
    const attributs = new Map<string, string>()
    for (const [, nom, double, simple] of balise.matchAll(MOTIF_ATTRIBUT)) attributs.set((nom ?? '').toLowerCase(), decoder(double ?? simple ?? ''))
    const src = attributs.get('src')
    if (!src?.startsWith(ROUTE_PROXY_IMAGE) || vues.has(src)) continue
    vues.add(src)
    const url = new URL(src, base)
    url.searchParams.delete(PARAM_LARGEUR_IMAGE)
    const largeurs = (attributs.get('srcset') ?? '').split(',').flatMap(brut => {
      const candidat = MOTIF_CANDIDAT.exec(brut.trim())?.[1]
      return candidat ? new URL(candidat, base).searchParams.getAll(PARAM_LARGEUR_IMAGE).map(Number) : []
    })
    let hote = ''
    try { hote = new URL(url.searchParams.get(PARAM_URL_IMAGE) ?? '').hostname } catch { /* adresse d'origine illisible : hôte vide */ }
    photos.push({ adresse: url.href, hote, largeurs })
  }
  return photos
}

export const largeursAnnoncees = (photos: readonly PhotoProxy[]): number[] => [...new Set(photos.flatMap(p => p.largeurs))].sort((a, b) => a - b)

/** Refus si les pages annoncent une largeur que la version à mettre en ligne (`servies`, lues dans son code) ne sert plus. */
export function refusLargeursRetirees(photos: readonly PhotoProxy[], servies: readonly number[]): string | null {
  const retirees = largeursAnnoncees(photos).filter(l => !servies.includes(l))
  return retirees.length === 0 ? null
    : `largeur(s) ${retirees.join(', ')} annoncée(s) par les pages en ligne et retirée(s) du code : une version doit d'abord cesser de les annoncer en continuant de les servir`
}

const urlALargeur = (photo: PhotoProxy, largeur: Largeur): string => {
  const url = new URL(photo.adresse)
  if (largeur !== null) url.searchParams.set(PARAM_LARGEUR_IMAGE, String(largeur))
  return url.href
}
const estBonne = (r: ReponseImage): boolean => r.statut === STATUT_OK && TYPE_IMAGE.test(r.type)
const nomLargeur = (largeur: Largeur): string => largeur === null ? 'original' : `${largeur} px`

/** `n` photos au plus : d'abord une par marchand, puis les suivantes dans l'ordre de la page. */
function choisirPhotos(photos: readonly PhotoProxy[], n: number): PhotoProxy[] {
  const uniques = photos.filter((p, i) => photos.findIndex(q => q.adresse === p.adresse) === i)
  const unParHote = uniques.filter((p, i) => uniques.findIndex(q => q.hote === p.hote) === i)
  return [...unParHote, ...uniques.filter(p => !unParHote.includes(p))].slice(0, n)
}

type Bilan = { vivantes: number, ecartees: string[], fautes: string[] }

/** Examine les candidates jusqu'à `PHOTOS_VIVANTES_MIN` photos vivantes, chacune lue à toutes les largeurs ; une photo morte ou absente chez le marchand est écartée. */
async function examiner(candidates: readonly PhotoProxy[], largeurs: readonly Largeur[], lire: Reseau['image']): Promise<Bilan> {
  const bilan: Bilan = { vivantes: 0, ecartees: [], fautes: [] }
  for (const photo of candidates) {
    if (bilan.vivantes >= PHOTOS_VIVANTES_MIN) break
    const originale = await lire(urlALargeur(photo, null))
    if (STATUTS_MORTS.includes(originale.statut)) { bilan.ecartees.push(photo.adresse); continue }
    const lues = new Map<Largeur, ReponseImage>([[null, originale]])
    for (const largeur of largeurs) if (!lues.has(largeur)) lues.set(largeur, await lire(urlALargeur(photo, largeur)))
    const mauvaises = [...lues].filter(([, r]) => !estBonne(r))
    if (mauvaises.length > 0 && mauvaises.every(([, r]) => STATUTS_ABSENTS.includes(r.statut))) { bilan.ecartees.push(photo.adresse); continue }
    bilan.vivantes++
    bilan.fautes.push(...mauvaises.filter(([, r]) => !STATUTS_ABSENTS.includes(r.statut))
      .map(([largeur, r]) => `${nomLargeur(largeur)} : ${r.statut || 'sans réponse'} ${r.type} ${urlALargeur(photo, largeur)}`))
  }
  return bilan
}

const bilanRefuse = (b: Bilan): boolean => b.fautes.length > 0 || b.vivantes < PHOTOS_VIVANTES_MIN

/** Refus des photos ; null = passe. Un bilan qui refuse est refait une fois après une pause, seul le second compte. Aucune photo lue refuse. */
export async function refusPhotos(photos: readonly PhotoProxy[], servies: readonly number[], lire: Reseau['image'], pause: () => Promise<void>): Promise<string | null> {
  if (photos.length === 0) return 'aucune photo du proxy dans les pages lues'
  const largeurs: Largeur[] = [...[...new Set([...servies, ...largeursAnnoncees(photos)])].sort((a, b) => a - b), null]
  const candidates = choisirPhotos(photos, CANDIDATES_MAX)
  let bilan = await examiner(candidates, largeurs, lire)
  if (bilanRefuse(bilan)) { await pause(); bilan = await examiner(candidates, largeurs, lire) }
  if (bilan.fautes.length > 0) return [`${bilan.fautes.length} réponse(s) en erreur (une seule refuse) :`, ...bilan.fautes.map(f => `  ${f}`)].join('\n')
  return bilanRefuse(bilan)
    ? `${bilan.vivantes} photo(s) vivante(s) sur ${bilan.vivantes + bilan.ecartees.length} candidate(s), ${PHOTOS_VIVANTES_MIN} exigées ; mortes : ${bilan.ecartees.join(' ; ')}` : null
}

async function photosDesPages(e: Entrees, reseau: Reseau): Promise<PhotoProxy[]> {
  const photos: PhotoProxy[] = []
  for (const page of e.pages) photos.push(...photosProxy(await reseau.texte(`${e.adresse}${page}`), e.adresse))
  return photos
}

// --- PageSpeed (sans clé : le dépôt public n'a aucun secret) ---
/** Stratégie lue : celle des téléphones, la plus lente. */
const STRATEGIE_PAGESPEED = 'mobile'
const CATEGORIES_PAGESPEED = ['PERFORMANCE'] as const
const LANGUE_PAGESPEED = 'fr'

/**
 * PageSpeed de l'aperçu, comme `--sans-blocage` de outils/pagespeed : seule une page en erreur refuse. Une mesure refusée par Google (quota, accès sans clé) est dite en
 * clair dans `notes`, sans refuser : le rapport complet, avec clé, reste celui de `outils/pagespeed/pagespeed.ts`.
 */
export async function pagespeed(e: Entrees, reseau: Reseau): Promise<Resultat> {
  const notes: string[] = []
  const erreurs: string[] = []
  for (const page of e.pages) {
    const url = `${e.adresse}${page}`
    const { statut, corps } = await reseau.pagespeed(url)
    const verdict = classerReponse(statut, corps)
    if (verdict.genre === 'ok') {
      const { anomalies, scores } = extraireMesure(corps)
      if (anomalies.erreurPage) erreurs.push(`${url} : ${anomalies.erreurPage}`)
      else notes.push(`PageSpeed ${url} : performance ${scores.performance ?? '?'} (${STRATEGIE_PAGESPEED})`)
    } else if (verdict.genre === 'page-en-echec' && MOTIF_ERREUR_PAGE.test(verdict.message)) {
      erreurs.push(`${url} : ${verdict.message}`)
    } else {
      notes.push(`PageSpeed ${url} non mesuré (${verdict.genre}) : ${verdict.message}. Sans clé d'API, Google peut refuser ; une clé est à fournir pour une mesure sûre.`)
    }
  }
  return { sondes: [], refus: erreurs.length === 0 ? null : `PAGE EN ERREUR : ${erreurs.join(' ; ')}`, notes }
}

/** Temps de la mise en ligne finie : les adresses du plan lues par le contrôle comme Google, plus les pages données, jugées par la même règle (`refusGoogle`). */
async function vitesse(e: Entrees): Promise<Resultat> {
  const { sondes } = await controleGoogle(e.adresse)
  for (const page of e.pages) sondes.push(await sonder(`${e.adresse}${page}`))
  return { sondes, refus: refusGoogle(sondes), notes: ['vitesse : temps du premier octet seulement (même règle que le contrôle comme Google) ; le poids des photos et le cache restent mesurés par controle:vitesse'] }
}

export const reseauReel: Reseau = {
  async texte(url) {
    const reponse = await fetch(url, { headers: { 'user-agent': UA_GOOGLEBOT }, signal: AbortSignal.timeout(DELAI_SONDE_MS) })
    if (!reponse.ok) throw new Error(`${url} : ${reponse.status}`)
    return reponse.text()
  },
  async image(url) {
    try {
      const reponse = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA_GOOGLEBOT }, signal: AbortSignal.timeout(DELAI_SONDE_MS) })
      await reponse.body?.cancel()
      return { statut: reponse.status, type: reponse.headers.get('content-type') ?? '' }
    } catch {
      return { statut: 0, type: '' }
    }
  },
  async pagespeed(url) {
    try {
      const reponse = await fetch(adresseAppel(url, STRATEGIE_PAGESPEED, CATEGORIES_PAGESPEED, LANGUE_PAGESPEED), { headers: { 'user-agent': UA_GOOGLEBOT }, signal: AbortSignal.timeout(DELAI_APPEL_MS) })
      return { statut: reponse.status, corps: await reponse.json().catch(() => null) }
    } catch (erreur) {
      return { statut: 0, corps: { error: { message: erreur instanceof Error ? erreur.message : String(erreur) } } }
    }
  },
  pause: ms => new Promise(fin => setTimeout(fin, ms)),
}

/** Contrôle du mode demandé. Une page illisible ou une panne lève : le lanceur l'écrit au verdict comme un refus. */
export async function controler(e: Entrees, reseau: Reseau = reseauReel): Promise<Resultat> {
  switch (e.mode) {
    case 'google': return { ...(await controleGoogle(e.adresse)), notes: [] }
    case 'observation': return { ...(await observer(e.adresse, e.version, e.pages)), notes: [] }
    case 'vitesse': return vitesse(e)
    case 'pagespeed': return pagespeed(e, reseau)
    case 'largeurs': return { sondes: [], refus: refusLargeursRetirees(await photosDesPages(e, reseau), e.largeurs), notes: [] }
    case 'photos': return { sondes: [], refus: await refusPhotos(await photosDesPages(e, reseau), e.largeurs, reseau.image, () => reseau.pause(PAUSE_RELECTURE_MS)), notes: [] }
  }
}
