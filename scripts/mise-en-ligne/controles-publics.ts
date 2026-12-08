/**
 * Contrôles des six modes du dépôt public `LuCXaDs/pazoko-controle` (issue 989), lus à l'identique par son lanceur (`outils/controle-public/lanceur.ts`).
 * Fichier copié dans le dépôt public (`FICHIERS_COPIES`) : rien ici ne lit le code, la base ni un secret du site. Ce que le site seul sait (pages à lire,
 * largeurs d'images du code) arrive en entrées du workflow, écrites par le Workflow de mise en ligne.
 * Seuils : aucun neuf. Les temps suivent `refusGoogle` (sondes.ts, `PALIERS_GOOGLE`, `PART_NOIRES_MAX`) ; les photos suivent `src/lib/surveillance/photos.ts` ;
 * un test (src/__tests__/mise-en-ligne/controlesPublics.test.ts) compare leurs constantes. PageSpeed n'est pas un mode d'ici : il demande un secret, que seul
 * le Worker de mise en ligne détient (cloudflare/mise-en-ligne/pagespeed.ts).
 * Règle : un contrôle ne passe jamais sans avoir mesuré (`Resultat.mesures` > 0, relu par `refusVerdict`) et dit en `notes` ce qu'il a mesuré.
 */
import { DELAI_SONDE_MS, UA_GOOGLEBOT, controleGoogle, observer, refusGoogle, sonder, type Sonde } from './sondes'
import { MODES_PUBLICS, type ModePublic } from './verdict-public'

export type Entrees = { mode: ModePublic, adresse: string, version: string, pages: readonly string[], largeurs: readonly number[] }
/** `mesures` : nombre de choses réellement mesurées (adresses lues, largeurs comparées, photos vivantes lues) ; 0 = le contrôle n'a rien prouvé. */
export type Resultat = { sondes: Sonde[], refus: string | null, notes: string[], mesures: number }
export type ReponseImage = { statut: number, type: string }
/** Ce que les contrôles lisent sur le réseau : injecté, pour des tests sans réseau. */
export type Reseau = {
  texte: (url: string) => Promise<string>
  image: (url: string) => Promise<ReponseImage>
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
/** 503 : la route rend `Retry-After` quand la boutique est en panne (elle rendait 502 avant la 0.27.295) ; une photo que la boutique ne sert pas à cet instant est écartée, jamais un refus de mise en ligne. */
const STATUTS_MORTS: readonly number[] = [404, 410, 502, 503]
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

/**
 * Refus si les pages annoncent une largeur que la version à mettre en ligne (`servies`, lues dans son code) ne sert plus. Refus aussi quand il n'y a rien à
 * comparer (aucune photo du proxy, aucune largeur annoncée, aucune largeur servie) : un contrôle qui n'a rien comparé ne passe pas.
 */
export function refusLargeursRetirees(photos: readonly PhotoProxy[], servies: readonly number[]): string | null {
  if (photos.length === 0) return 'aucune photo du proxy dans les pages lues : aucune largeur à comparer'
  const annoncees = largeursAnnoncees(photos)
  if (annoncees.length === 0) return 'aucune largeur annoncée par les photos des pages lues (srcset absent) : aucune largeur à comparer'
  if (servies.length === 0) return 'aucune largeur servie donnée au contrôle : aucune largeur à comparer'
  const retirees = annoncees.filter(l => !servies.includes(l))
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

type Bilan = { vivantes: number, ecartees: string[], fautes: string[], reponses: number }

/** Examine les candidates jusqu'à `PHOTOS_VIVANTES_MIN` photos vivantes, chacune lue à toutes les largeurs ; une photo morte ou absente chez le marchand est écartée. */
async function examiner(candidates: readonly PhotoProxy[], largeurs: readonly Largeur[], lireBrut: Reseau['image']): Promise<Bilan> {
  const bilan: Bilan = { vivantes: 0, ecartees: [], fautes: [], reponses: 0 }
  const lire: Reseau['image'] = async url => { bilan.reponses++; return lireBrut(url) }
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

/** Ce que le contrôle des photos a lu : `refus` (null = passe) et de quoi le dire (photos vivantes contrôlées, écartées, réponses lues). */
export type ResultatPhotos = { refus: string | null, vivantes: number, ecartees: number, reponses: number }

/** Refus des photos ; null = passe. Un bilan qui refuse est refait une fois après une pause, seul le second compte. Aucune photo lue refuse. */
export async function refusPhotos(photos: readonly PhotoProxy[], servies: readonly number[], lire: Reseau['image'], pause: () => Promise<void>): Promise<ResultatPhotos> {
  if (photos.length === 0) return { refus: 'aucune photo du proxy dans les pages lues', vivantes: 0, ecartees: 0, reponses: 0 }
  const largeurs: Largeur[] = [...[...new Set([...servies, ...largeursAnnoncees(photos)])].sort((a, b) => a - b), null]
  const candidates = choisirPhotos(photos, CANDIDATES_MAX)
  let bilan = await examiner(candidates, largeurs, lire)
  if (bilanRefuse(bilan)) { await pause(); bilan = await examiner(candidates, largeurs, lire) }
  const lu = { vivantes: bilan.vivantes, ecartees: bilan.ecartees.length, reponses: bilan.reponses }
  if (bilan.fautes.length > 0) return { ...lu, refus: [`${bilan.fautes.length} réponse(s) en erreur (une seule refuse) :`, ...bilan.fautes.map(f => `  ${f}`)].join('\n') }
  return { ...lu, refus: bilanRefuse(bilan)
    ? `${bilan.vivantes} photo(s) vivante(s) sur ${bilan.vivantes + bilan.ecartees.length} candidate(s), ${PHOTOS_VIVANTES_MIN} exigées ; mortes : ${bilan.ecartees.join(' ; ')}` : null }
}

async function photosDesPages(e: Entrees, reseau: Reseau): Promise<PhotoProxy[]> {
  const photos: PhotoProxy[] = []
  for (const page of e.pages) photos.push(...photosProxy(await reseau.texte(`${e.adresse}${page}`), e.adresse))
  return photos
}

/** Temps de la mise en ligne finie : les adresses du plan lues par le contrôle comme Google, plus les pages données, jugées par la même règle (`refusGoogle`). */
async function vitesse(e: Entrees): Promise<Resultat> {
  const { sondes } = await controleGoogle(e.adresse)
  for (const page of e.pages) sondes.push(await sonder(`${e.adresse}${page}`))
  return avecSondes({ sondes, refus: refusGoogle(sondes) }, ['vitesse : temps du premier octet seulement (même règle que le contrôle comme Google) ; le poids des photos et le cache restent mesurés par controle:vitesse'])
}

/** Résultat d'un contrôle fait de sondes : chaque adresse lue est une mesure. */
const avecSondes = ({ sondes, refus }: { sondes: Sonde[], refus: string | null }, notes: readonly string[] = []): Resultat =>
  ({ sondes, refus, mesures: sondes.length, notes: [`${sondes.length} adresse(s) lue(s)`, ...notes] })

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
  pause: ms => new Promise(fin => setTimeout(fin, ms)),
}

/** Contrôle du mode demandé. Une page illisible ou une panne lève : le lanceur l'écrit au verdict comme un refus. */
export async function controler(e: Entrees, reseau: Reseau = reseauReel): Promise<Resultat> {
  switch (e.mode) {
    case 'google': return avecSondes(await controleGoogle(e.adresse))
    case 'observation': return avecSondes(await observer(e.adresse, e.version, e.pages))
    case 'vitesse': return vitesse(e)
    case 'largeurs': {
      const photos = await photosDesPages(e, reseau)
      const annoncees = largeursAnnoncees(photos)
      return { sondes: [], refus: refusLargeursRetirees(photos, e.largeurs), mesures: annoncees.length,
        notes: [`${e.pages.length} page(s) lue(s), ${photos.length} photo(s) du proxy, largeur(s) annoncée(s) : ${annoncees.join(', ') || 'aucune'} ; servies par le code : ${e.largeurs.join(', ') || 'aucune'}`] }
    }
    case 'photos': {
      const photos = await photosDesPages(e, reseau)
      const { refus, vivantes, ecartees, reponses } = await refusPhotos(photos, e.largeurs, reseau.image, () => reseau.pause(PAUSE_RELECTURE_MS))
      return { sondes: [], refus, mesures: vivantes,
        notes: [`${e.pages.length} page(s) lue(s), ${photos.length} photo(s) du proxy trouvée(s) ; ${vivantes} photo(s) vivante(s) contrôlée(s), ${ecartees} écartée(s), ${reponses} réponse(s) lue(s)`] }
    }
  }
}
