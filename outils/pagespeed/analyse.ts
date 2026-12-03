/**
 * Lecture d'une réponse PageSpeed Insights v5 (`lighthouseResult`) et regroupement des résultats : fonctions pures, sans lecture de fichier ni appel réseau.
 * Un audit « en échec » = audit chiffré ou binaire noté sous `SEUIL_AUDIT_REUSSI` (0,9, seuil « bon » de Lighthouse).
 */
import type { PageMesuree } from './echantillon'

export type Strategie = 'mobile' | 'desktop'
export const SEUIL_AUDIT_REUSSI = 0.9
/** Modes d'affichage dont le score compte (les autres : informatif, manuel, non applicable). */
const MODES_NOTES: ReadonlySet<string> = new Set(['binary', 'numeric', 'metricSavings'])
/** Éléments gardés par audit et par page. */
export const ELEMENTS_PAR_AUDIT = 5
/** Audit qui dit qu'une page n'est pas indexable (noindex, robots, 4xx) : signalé à part pour une page voulue noindex. */
export const AUDIT_INDEXABLE = 'is-crawlable'
const METRIQUES = ['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index', 'server-response-time'] as const
const CENT = 100

export type AuditEchec = {
  id: string
  titre: string
  score: number | null
  mode: string
  valeur: string
  economieMs: number
  economieOctets: number
  elements: string[]
}

/** Signes d'une page mal affichée lus dans la réponse : erreurs de console, images en 4xx/5xx, page presque vide sous un 200. */
export type Anomalies = {
  erreursConsole: number
  imagesMortes: string[]
  imagesChargees: number
  domElements: number | null
  lcpAbsent: boolean
  /** Page en erreur : statut HTTP 4xx/5xx du document, ou Lighthouse n'a pas pu la charger (`MOTIF_ERREUR_PAGE`). Absent des relevés d'avant cette mesure. */
  erreurPage?: string
}
/** Ce que disent Lighthouse (code d'erreur d'exécution) ou l'API quand la page elle-même répond mal : seule erreur qui bloque la mise en ligne. */
export const MOTIF_ERREUR_PAGE = /ERRORED_DOCUMENT_REQUEST|FAILED_DOCUMENT_REQUEST|DNS_FAILURE|Status code: [45]\d\d/i
/** Moins d'éléments DOM que ce seuil : page vide. Valeur de départ à confirmer sur les mesures réelles (une page d'information en compte déjà 324). */
export const DOM_ELEMENTS_MIN = 150
/** Pages qui doivent montrer des produits ou une bannière, et moins d'images chargées que `IMAGES_MIN` = grille vide. Seuil à confirmer sur les mesures réelles. */
export const IMAGES_MIN = 3
export const TYPES_AVEC_IMAGES: readonly string[] = ['accueil', 'genre', 'categorie', 'sous-categorie', 'marque', 'fiche', 'reductions', 'deals']
const STATUT_ERREUR_HTTP = 400
const TYPE_IMAGE = 'Image'
const TYPE_DOCUMENT = 'Document'

export type Mesure = {
  scores: Record<string, number | null>
  metriques: Record<string, number>
  echecs: AuditEchec[]
  anomalies: Anomalies
  urlFinale: string
  avertissements: string[]
}

type Json = Record<string, unknown>
const objet = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : {})
const nombre = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const texte = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Éléments en cause d'un audit : sélecteur ou extrait de code du nœud, sinon l'adresse de la ressource. */
export function elementsDe(audit: Json): string[] {
  const items = objet(audit.details).items
  if (!Array.isArray(items)) return []
  const vus: string[] = []
  for (const brut of items) {
    const item = objet(brut)
    const noeud = objet(item.node)
    const nom = texte(noeud.selector) || texte(noeud.snippet) || texte(item.url) || texte(objet(item.source).url) || texte(item.label) || texte(item.groupLabel)
    if (nom && !vus.includes(nom)) vus.push(nom)
    if (vus.length >= ELEMENTS_PAR_AUDIT) break
  }
  return vus
}

/** Gain d'un audit : l'économie annoncée (`overallSavingsMs`, `overallSavingsBytes`), sinon l'économie de métrique. */
function economies(audit: Json): { ms: number, octets: number } {
  const details = objet(audit.details)
  const metrique = objet(audit.metricSavings)
  const ms = nombre(details.overallSavingsMs) || Math.max(0, ...Object.values(metrique).map(nombre))
  return { ms, octets: nombre(details.overallSavingsBytes) }
}

/** Anomalies d'affichage d'une réponse : erreur d'exécution (`runtimeError`), audits `errors-in-console`, `network-requests`, `dom-size-insight` (ou l'ancien `dom-size`) et `largest-contentful-paint`. */
export function extraireAnomalies(audits: Json, runtimeError: Json = {}): Anomalies {
  const items = (id: string): Json[] => { const l = objet(objet(audits[id]).details).items; return Array.isArray(l) ? l.map(objet) : [] }
  const images = items('network-requests').filter(i => texte(i.resourceType) === TYPE_IMAGE)
  const imagesMortes = images.filter(i => nombre(i.statusCode) >= STATUT_ERREUR_HTTP).map(i => texte(i.url))
  const dom = objet(objet(objet(audits['dom-size-insight']).details).debugData).totalElements ?? objet(audits['dom-size']).numericValue
  const statutDocument = nombre(items('network-requests').find(i => texte(i.resourceType) === TYPE_DOCUMENT)?.statusCode)
  const erreurExecution = `${texte(runtimeError.code)} ${texte(runtimeError.message)}`.trim()
  const erreurPage = MOTIF_ERREUR_PAGE.test(erreurExecution) ? erreurExecution : statutDocument >= STATUT_ERREUR_HTTP ? `statut HTTP ${statutDocument}` : undefined
  return {
    ...(erreurPage ? { erreurPage } : {}),
    erreursConsole: items('errors-in-console').length,
    imagesMortes: imagesMortes.slice(0, ELEMENTS_PAR_AUDIT),
    imagesChargees: images.length - imagesMortes.length,
    domElements: typeof dom === 'number' ? dom : null,
    lcpAbsent: nombre(objet(audits['largest-contentful-paint']).numericValue) <= 0,
  }
}

/** Mesure d'une réponse de l'API : scores par catégorie (0 à 100), métriques, audits en échec. */
export function extraireMesure(reponse: unknown): Mesure {
  const lh = objet(objet(reponse).lighthouseResult)
  const scores: Record<string, number | null> = {}
  for (const [id, categorie] of Object.entries(objet(lh.categories))) {
    const score = objet(categorie).score
    scores[id] = typeof score === 'number' ? Math.round(score * CENT) : null
  }
  const audits = objet(lh.audits)
  const metriques: Record<string, number> = {}
  for (const id of METRIQUES) if (id in audits) metriques[id] = nombre(objet(audits[id]).numericValue)
  const echecs: AuditEchec[] = []
  for (const [id, brut] of Object.entries(audits)) {
    const audit = objet(brut)
    const score = audit.score
    const mode = texte(audit.scoreDisplayMode)
    if (!MODES_NOTES.has(mode) || typeof score !== 'number' || score >= SEUIL_AUDIT_REUSSI) continue
    const gain = economies(audit)
    echecs.push({ id, titre: texte(audit.title), score, mode, valeur: texte(audit.displayValue), economieMs: gain.ms, economieOctets: gain.octets, elements: elementsDe(audit) })
  }
  const avertissements = [...(Array.isArray(lh.runWarnings) ? lh.runWarnings.map(texte) : []), ...(lh.runtimeError ? [texte(objet(lh.runtimeError).message)] : [])].filter(Boolean)
  return { scores, metriques, echecs, anomalies: extraireAnomalies(audits, objet(lh.runtimeError)), urlFinale: texte(lh.finalDisplayedUrl) || texte(lh.finalUrl), avertissements }
}

/** Médiane exacte (moyenne des deux valeurs centrales si le nombre est pair) ; 0 pour une liste vide. */
const medianeExacte = (valeurs: readonly number[]): number => {
  if (valeurs.length === 0) return 0
  const tries = [...valeurs].sort((a, b) => a - b)
  const milieu = Math.floor(tries.length / 2)
  return tries.length % 2 === 1 ? tries[milieu] ?? 0 : ((tries[milieu - 1] ?? 0) + (tries[milieu] ?? 0)) / 2
}
/** Médiane arrondie : pour des notes entières. */
export const mediane = (valeurs: readonly number[]): number => Math.round(medianeExacte(valeurs))

/** Une page mesurée sur une stratégie, tous passages confondus : notes médianes, audits du passage médian (selon la performance). */
export type ResultatPage = {
  page: PageMesuree
  strategie: Strategie
  passages: number
  scores: Record<string, number | null>
  metriques: Record<string, number>
  echecs: AuditEchec[]
  anomalies: Anomalies
  urlFinale: string
  avertissements: string[]
}

/** Médiane des passages d'une page : note médiane par catégorie, audits et métriques du passage dont la performance est la médiane. */
export function fusionnerPassages(page: PageMesuree, strategie: Strategie, mesures: readonly Mesure[]): ResultatPage | null {
  if (mesures.length === 0) return null
  const parPerf = [...mesures].sort((a, b) => (a.scores.performance ?? 0) - (b.scores.performance ?? 0))
  const representative = parPerf[Math.floor((parPerf.length - 1) / 2)] as Mesure
  const scores: Record<string, number | null> = {}
  for (const id of new Set(mesures.flatMap(m => Object.keys(m.scores)))) {
    const notes = mesures.map(m => m.scores[id]).filter((n): n is number => typeof n === 'number')
    scores[id] = notes.length > 0 ? mediane(notes) : null
  }
  return { page, strategie, passages: mesures.length, scores, metriques: representative.metriques, echecs: representative.echecs, anomalies: representative.anomalies, urlFinale: representative.urlFinale, avertissements: representative.avertissements }
}

export type Stat = { min: number, mediane: number, max: number, n: number }
export const statistiques = (notes: readonly number[]): Stat | null =>
  notes.length === 0 ? null : { min: Math.min(...notes), mediane: mediane(notes), max: Math.max(...notes), n: notes.length }

export type LigneNotes = { type: string, edition: string, strategie: Strategie, categorie: string, stat: Stat }

/** Regroupe les notes (min, médiane, max) par `type`, `edition`, stratégie et catégorie ; `*` = toutes les valeurs de cette dimension. */
function regrouper(resultats: readonly ResultatPage[], type: (r: ResultatPage) => string, edition: (r: ResultatPage) => string): LigneNotes[] {
  const groupes = new Map<string, { type: string, edition: string, strategie: Strategie, categorie: string, notes: number[] }>()
  for (const r of resultats) {
    for (const [categorie, note] of Object.entries(r.scores)) {
      if (note === null) continue
      const [t, e] = [type(r), edition(r)]
      const cle = [t, e, r.strategie, categorie].join('|')
      const groupe = groupes.get(cle) ?? { type: t, edition: e, strategie: r.strategie, categorie, notes: [] }
      groupe.notes.push(note)
      groupes.set(cle, groupe)
    }
  }
  return [...groupes.values()].flatMap(g => { const stat = statistiques(g.notes); return stat ? [{ type: g.type, edition: g.edition, strategie: g.strategie, categorie: g.categorie, stat }] : [] })
}

/** Notes par type de page ; avec `parEdition`, par type ET édition, sinon `edition` vaut `*` (toutes les éditions). */
export const notesParType = (resultats: readonly ResultatPage[], parEdition: boolean): LigneNotes[] =>
  regrouper(resultats, r => r.page.type, r => (parEdition ? r.page.edition : '*'))

/** Notes par édition, toutes les pages de l'édition (tous types confondus) ; `type` vaut `*`. */
export const notesParEdition = (resultats: readonly ResultatPage[]): LigneNotes[] => regrouper(resultats, () => '*', r => r.page.edition)

export type CauseEchec = {
  id: string
  titre: string
  pages: number
  economieMs: number
  economieOctets: number
  elements: { nom: string, pages: number }[]
  parType: Record<string, number>
}
const ELEMENTS_PAR_CAUSE = 8

/** Audits en échec regroupés par cause (id d'audit), triés par gain : économie totale en ms, puis en octets, puis pages touchées. */
export function causesEchec(resultats: readonly ResultatPage[], ignorer: (r: ResultatPage, audit: AuditEchec) => boolean = () => false): CauseEchec[] {
  const causes = new Map<string, CauseEchec & { vus: Map<string, number> }>()
  for (const r of resultats) {
    for (const audit of r.echecs) {
      if (ignorer(r, audit)) continue
      const cause: CauseEchec & { vus: Map<string, number> } = causes.get(audit.id) ?? { id: audit.id, titre: audit.titre, pages: 0, economieMs: 0, economieOctets: 0, elements: [], parType: {}, vus: new Map() }
      cause.pages++
      cause.economieMs += audit.economieMs
      cause.economieOctets += audit.economieOctets
      cause.parType[r.page.type] = (cause.parType[r.page.type] ?? 0) + 1
      for (const nom of audit.elements) cause.vus.set(nom, (cause.vus.get(nom) ?? 0) + 1)
      causes.set(audit.id, cause)
    }
  }
  return [...causes.values()]
    .map(({ vus, ...cause }) => ({ ...cause, elements: [...vus.entries()].sort((a, b) => b[1] - a[1]).slice(0, ELEMENTS_PAR_CAUSE).map(([nom, pages]) => ({ nom, pages })) }))
    .sort((a, b) => b.economieMs - a.economieMs || b.economieOctets - a.economieOctets || b.pages - a.pages)
}

/** Échec d'indexation attendu : page voulue noindex (recherche, adresse hors plan). */
export const echecIndexationVoulu = (r: ResultatPage, audit: AuditEchec): boolean => audit.id === AUDIT_INDEXABLE && r.page.noindexVoulu

/** Pages (voulues noindex) dont l'audit d'indexation échoue : signalées à part. */
export const noindexVoulus = (resultats: readonly ResultatPage[]): ResultatPage[] =>
  resultats.filter(r => r.echecs.some(a => echecIndexationVoulu(r, a)))

/** Pages les pires : plus basse note de performance d'abord. */
export const piresPages = (resultats: readonly ResultatPage[], n: number, categorie: string = 'performance'): ResultatPage[] =>
  [...resultats].filter(r => typeof r.scores[categorie] === 'number').sort((a, b) => (a.scores[categorie] ?? 0) - (b.scores[categorie] ?? 0)).slice(0, n)

export type Ecart = { chemin: string, edition: string, strategie: Strategie, categorie: string, avant: number, apres: number, delta: number }
/** Seuil d'écart (points) sous lequel un changement est du bruit : le score de performance varie de quelques points d'un passage à l'autre. */
export const ECART_SIGNIFICATIF = 5

/** Comparaison avec un passage précédent : écarts d'au moins `seuil` points sur les mêmes pages (même chemin, édition et stratégie). */
export function comparer(avant: readonly ResultatPage[], apres: readonly ResultatPage[], seuil: number = ECART_SIGNIFICATIF): { regressions: Ecart[], progres: Ecart[], communes: number } {
  const cle = (r: ResultatPage): string => [r.page.edition, r.page.chemin, r.strategie].join('|')
  const anciens = new Map(avant.map(r => [cle(r), r]))
  const ecarts: Ecart[] = []
  let communes = 0
  for (const r of apres) {
    const ancien = anciens.get(cle(r))
    if (!ancien) continue
    communes++
    for (const [categorie, note] of Object.entries(r.scores)) {
      const ref = ancien.scores[categorie]
      if (typeof note !== 'number' || typeof ref !== 'number' || Math.abs(note - ref) < seuil) continue
      ecarts.push({ chemin: r.page.chemin, edition: r.page.edition, strategie: r.strategie, categorie, avant: ref, apres: note, delta: note - ref })
    }
  }
  return { regressions: ecarts.filter(e => e.delta < 0).sort((a, b) => a.delta - b.delta), progres: ecarts.filter(e => e.delta > 0).sort((a, b) => b.delta - a.delta), communes }
}

/** Notes sous `seuil` (catégories de `categories`, par page et stratégie) : motif du code de sortie non nul. */
export const sousLeSeuil = (resultats: readonly ResultatPage[], seuil: number, categories: readonly string[]): { chemin: string, strategie: Strategie, categorie: string, note: number }[] =>
  resultats.flatMap(r => categories.flatMap(c => { const note = r.scores[c]; return typeof note === 'number' && note < seuil ? [{ chemin: `${r.page.edition}:${r.page.chemin}`, strategie: r.strategie, categorie: c, note }] : [] }))

/** Raisons pour lesquelles une page est jugée mal affichée (liste vide = rien d'anormal). */
export function raisonsMalAffichee(r: ResultatPage): string[] {
  const a = r.anomalies
  return [
    ...(a.erreurPage ? [`page en erreur : ${a.erreurPage}`] : []),
    ...(a.erreursConsole > 0 ? [`${a.erreursConsole} erreur(s) de console`] : []),
    ...(a.imagesMortes.length > 0 ? [`${a.imagesMortes.length} image(s) morte(s) : ${a.imagesMortes.join(', ')}`] : []),
    ...(a.domElements !== null && a.domElements < DOM_ELEMENTS_MIN ? [`page presque vide (${a.domElements} éléments DOM, minimum ${DOM_ELEMENTS_MIN})`] : []),
    ...(TYPES_AVEC_IMAGES.includes(r.page.type) && a.imagesChargees < IMAGES_MIN ? [`${a.imagesChargees} image(s) chargée(s) : ni produit ni bannière`] : []),
    ...(a.lcpAbsent ? ['aucun élément principal affiché (ni produit ni bannière)'] : []),
  ]
}

export const pagesMalAffichees = (resultats: readonly ResultatPage[]): { resultat: ResultatPage, raisons: string[] }[] =>
  resultats.flatMap(resultat => { const raisons = raisonsMalAffichee(resultat); return raisons.length > 0 ? [{ resultat, raisons }] : [] })

/** Pages en erreur (statut HTTP 4xx/5xx ou chargement impossible) : le seul motif de refus de la mesure de mise en ligne. */
export const pagesEnErreur = (resultats: readonly ResultatPage[]): ResultatPage[] => resultats.filter(r => r.anomalies?.erreurPage)

/** Métriques de Lighthouse suivies dans le rapport de mise en ligne : id d'audit, unité d'affichage. */
export const METRIQUES_SUIVIES = [
  { id: 'largest-contentful-paint', nom: 'LCP', unite: 's', diviseur: 1000, decimales: 1 },
  { id: 'total-blocking-time', nom: 'TBT', unite: 'ms', diviseur: 1, decimales: 0 },
  { id: 'cumulative-layout-shift', nom: 'CLS', unite: '', diviseur: 1, decimales: 2 },
] as const

/** Médiane d'une métrique sur les pages d'une stratégie (les pages en erreur ou sans élément principal sont ignorées) ; null si aucune. */
export function medianeMetrique(resultats: readonly ResultatPage[], strategie: Strategie, id: string): number | null {
  const valeurs = resultats.filter(r => r.strategie === strategie && !r.anomalies?.erreurPage && !r.anomalies?.lcpAbsent).map(r => r.metriques[id]).filter((v): v is number => typeof v === 'number')
  return valeurs.length === 0 ? null : medianeExacte(valeurs)
}
