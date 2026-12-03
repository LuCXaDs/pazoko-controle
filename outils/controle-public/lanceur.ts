/**
 * Lanceur du dépôt public `LuCXaDs/pazoko-controle` (issue 989) : lit les entrées du workflow `controle.yml`, fait le contrôle du mode demandé
 * (`controles-publics.ts`) et écrit `verdict.json` (contrat : `verdict-public.ts`) avec l'empreinte des fichiers copiés. Copié à l'identique dans le dépôt
 * public : aucun secret, aucun code du site. Le passage sort en 1 quand le contrôle est rouge ; l'artefact est envoyé dans tous les cas.
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { controler, lireEntrees, type Resultat } from '../../scripts/mise-en-ligne/controles-publics'
import { DELAI_SONDE_MS } from '../../scripts/mise-en-ligne/sondes'
import { FICHIER_VERDICT, FICHIERS_COPIES, type Verdict } from '../../scripts/mise-en-ligne/verdict-public'

const TRACE_CLOUDFLARE = 'https://www.cloudflare.com/cdn-cgi/trace'
const CODE_ROUGE = 1
const CODE_ENTREES = 2

/** Pays de la machine, tel que Cloudflare la voit (ligne `loc=` de sa trace) ; vide si illisible. */
async function paysDeLaMachine(): Promise<string> {
  try {
    const trace = await (await fetch(TRACE_CLOUDFLARE, { signal: AbortSignal.timeout(DELAI_SONDE_MS) })).text()
    return /^loc=(\w+)$/m.exec(trace)?.[1] ?? ''
  } catch {
    return ''
  }
}

const empreintes = (): Record<string, string> =>
  Object.fromEntries(FICHIERS_COPIES.map(f => [f, createHash('sha256').update(readFileSync(f)).digest('hex')]))

async function principal(env: Readonly<Record<string, string | undefined>>): Promise<number> {
  const jeton = env.JETON ?? ''
  const entrees = lireEntrees(env)
  let resultat: Resultat
  try {
    resultat = await controler(entrees)
  } catch (erreur) {
    resultat = { sondes: [], refus: `contrôle ${entrees.mode} impossible : ${erreur instanceof Error ? erreur.message : String(erreur)}`, notes: [], mesures: 0 }
  }
  const verdict: Verdict = { jeton, adresse: entrees.adresse, mode: entrees.mode, pays: await paysDeLaMachine(), empreintes: empreintes(), ...resultat }
  writeFileSync(FICHIER_VERDICT, `${JSON.stringify(verdict, null, 2)}\n`)
  console.log(verdict.refus ? `REFUS : ${verdict.refus}` : `${entrees.mode} : conforme`)
  for (const note of verdict.notes ?? []) console.log(`NOTE : ${note}`)
  return verdict.refus ? CODE_ROUGE : 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal(process.env).then(code => { process.exitCode = code }, (e: unknown) => { console.error(e); process.exitCode = CODE_ENTREES })
}
