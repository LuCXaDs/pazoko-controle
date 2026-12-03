/**
 * Verdict du contrôle public (contrat avec le dépôt `LuCXaDs/pazoko-controle`) : constantes, types et refus, sans module de node, pour être lus
 * à l'identique par la mise en ligne locale (`controle-public.ts`, par `gh`) et par celle de Cloudflare (`cloudflare/mise-en-ligne`, par l'API GitHub).
 */
import { refusGoogle, type Sonde } from './sondes'

export const DEPOT_PUBLIC = 'LuCXaDs/pazoko-controle'
export const WORKFLOW_PUBLIC = 'controle.yml'
export const ARTEFACT_VERDICT = 'verdict'
export const FICHIER_VERDICT = 'verdict.json'
/** Pays que Cloudflare doit voir pour la machine du contrôle (`loc=US`, lu par le dépôt public). */
export const PAYS_CONTROLE = 'US'
/**
 * Fichiers de ce dépôt copiés à l'identique dans le dépôt public (chemins depuis la racine) : les sondes, ce contrat, les contrôles de chaque mode et le lanceur. Aucun ne lit le code, les données ni un secret du site : un test le vérifie (src/__tests__/mise-en-ligne/controlesPublics.test.ts).
 * Le workflow `controle.yml` du dépôt public vient de `FICHIER_WORKFLOW` (autre chemin dans le dépôt public : `CHEMIN_WORKFLOW`), il n'a pas d'empreinte.
 */
export const FICHIERS_COPIES: readonly string[] = [
  'scripts/mise-en-ligne/sondes.ts', 'scripts/mise-en-ligne/verdict-public.ts', 'scripts/mise-en-ligne/controles-publics.ts', 'outils/controle-public/lanceur.ts',
]
export const FICHIER_WORKFLOW = 'outils/controle-public/controle.yml'
/** Modes que le dépôt public sait contrôler (entrée `mode` de son workflow) ; `google` : pages jamais lues de l'aperçu, les autres : voir `controles-publics.ts`. */
export const MODES_PUBLICS = ['google', 'largeurs', 'photos', 'observation', 'vitesse'] as const
export type ModePublic = typeof MODES_PUBLICS[number]
/** Passages publics lus pour retrouver un jeton. */
export const PASSAGES_LUS = 20
/** Origine exigée du passage retrouvé par son jeton. */
export const EVENEMENT_PUBLIC = 'workflow_dispatch'
export const CHEMIN_WORKFLOW = `.github/workflows/${WORKFLOW_PUBLIC}`

const MS_PAR_S = 1000
/** Attente du passage public : il apparaît quelques secondes après le lancement, et le workflow public s'arrête de lui-même à 15 minutes. */
export const ATTENTE_PASSAGE_MS = 3 * 60 * MS_PAR_S
export const DUREE_MAX_CONTROLE_MS = 20 * 60 * MS_PAR_S
export const SONDAGE_MS = 10 * MS_PAR_S

/** Ce que le dépôt public écrit dans `verdict.json`. */
export type Verdict = {
  jeton: string, adresse: string, pays: string, empreintes: Record<string, string>, sondes: Sonde[], refus: string | null
  /** Mode contrôlé (absent des anciens verdicts, qui ne faisaient que `google`). */ mode?: string
  /** Ce que le contrôle a mesuré, en clair (pages lues, photos, largeurs…). */ notes?: string[]
  /** Nombre de choses mesurées (adresses lues, largeurs comparées, photos vivantes lues) ; absent : le nombre de sondes (anciens verdicts). Zéro : rien n'a été prouvé. */ mesures?: number
}
/** Ce que cette mise en ligne attend d'un verdict. */
export type Attendu = { jeton: string, adresse: string, empreintes: Readonly<Record<string, string>>, /** Mode demandé : un verdict d'un autre mode est refusé. */ mode?: ModePublic }

/** Copies dont l'empreinte n'est pas celle attendue (ou manque). */
export const copiesDifferentes = (empreintes: Readonly<Record<string, string>>, attendues: Readonly<Record<string, string>>): string[] =>
  FICHIERS_COPIES.filter(f => empreintes[f] !== attendues[f])

export const estVerdict = (v: unknown): v is Verdict => {
  const o = v as Partial<Verdict> | null
  return typeof o === 'object' && o !== null && typeof o.jeton === 'string' && typeof o.adresse === 'string' && typeof o.pays === 'string'
    && typeof o.empreintes === 'object' && o.empreintes !== null && Array.isArray(o.sondes) && (o.refus === null || typeof o.refus === 'string')
}

/** Nombre de mesures d'un verdict : `mesures`, sinon le nombre de sondes (anciens verdicts, qui ne faisaient que le contrôle comme Google). */
const mesuresDuVerdict = (verdict: Verdict): number => typeof verdict.mesures === 'number' ? verdict.mesures : verdict.sondes.length

/**
 * Refus du verdict public ; null = vert. L'empreinte passe avant tout : si les copies publiques ne sont plus celles d'ici, rien de ce que le
 * verdict dit ne vaut. `recalculer` juge les pages lues (contrôle comme Google par défaut). `conclusion` est celle du passage public (`success` attendu : le passage échoue quand le contrôle est rouge). Un verdict qui n'a rien mesuré refuse (`mesuresDuVerdict`).
 */
export function refusVerdict(verdict: unknown, attendu: Attendu, conclusion: string,
  recalculer: (sondes: readonly Sonde[]) => string | null = refusGoogle): string | null {
  if (!estVerdict(verdict)) return 'verdict public illisible'
  const differentes = copiesDifferentes(verdict.empreintes, attendu.empreintes)
  if (differentes.length > 0) return `empreinte différente entre le dépôt public et Pazoko (${differentes.join(', ')}) : verdict refusé`
  if (verdict.jeton !== attendu.jeton) return 'verdict public d\'un autre passage (jeton différent)'
  if (attendu.mode && verdict.mode !== attendu.mode) return `verdict public du mode « ${verdict.mode ?? '?'} », attendu « ${attendu.mode} »`
  if (verdict.adresse !== attendu.adresse) return `verdict public pour ${verdict.adresse}, attendu ${attendu.adresse}`
  if (verdict.pays !== PAYS_CONTROLE) return `contrôle lancé depuis « ${verdict.pays || '?'} », attendu ${PAYS_CONTROLE}`
  const rouge = recalculer(verdict.sondes)
  if (rouge) return `contrôle public rouge : ${rouge}`
  if (verdict.refus) return `contrôle public rouge : ${verdict.refus}`
  if (!(mesuresDuVerdict(verdict) > 0)) return `contrôle public sans aucune mesure (mode « ${verdict.mode ?? '?'} ») : un contrôle qui n'a rien mesuré ne prouve rien`
  return conclusion === 'success' ? null : `passage public terminé en « ${conclusion} »`
}
