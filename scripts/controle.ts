/**
 * Contrôle comme Google, lancé depuis une machine GitHub (États-Unis) : `tsx scripts/controle.ts <adresse> <jeton>`.
 * Lit des pages du plan du site de l'adresse (sondes.ts) et écrit `verdict.json` : adresse contrôlée, jeton reçu, pays vu par Cloudflare,
 * empreinte sha256 des fichiers copiés de Pazoko, sondes, refus. Sortie 1 si le contrôle est rouge.
 * Ce dépôt ne contient aucun secret et aucun code du site : `sondes.ts` et `seuils.ts` en sont des copies à l'identique.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { controleGoogle } from './mise-en-ligne/sondes'

const FICHIERS_COPIES = ['scripts/mise-en-ligne/sondes.ts', 'scripts/vitesse/seuils.ts'] as const
const FICHIER_VERDICT = 'verdict.json'
const ADRESSE_TRACE = 'https://www.cloudflare.com/cdn-cgi/trace'
const DELAI_TRACE_MS = 15_000
const MOTIF_ADRESSE = /^https:\/\/[a-z0-9.-]+$/i

/** Pays de sortie de cette machine, tel que Cloudflare le voit (`loc=US`) ; chaîne vide si la lecture échoue. */
async function pays(): Promise<string> {
  try {
    const texte = await (await fetch(ADRESSE_TRACE, { signal: AbortSignal.timeout(DELAI_TRACE_MS) })).text()
    return /^loc=(\w+)$/m.exec(texte)?.[1] ?? ''
  } catch {
    return ''
  }
}

const empreintes = (): Record<string, string> =>
  Object.fromEntries(FICHIERS_COPIES.map(f => [f, createHash('sha256').update(readFileSync(f)).digest('hex')]))

async function main(): Promise<number> {
  const [adresse = '', jeton = ''] = process.argv.slice(2)
  if (!MOTIF_ADRESSE.test(adresse) || jeton === '') {
    console.error('Usage : tsx scripts/controle.ts https://<hote> <jeton>')
    return 2
  }
  const { sondes, refus } = await controleGoogle(adresse)
  const verdict = { jeton, adresse, pays: await pays(), empreintes: empreintes(), sondes, refus }
  writeFileSync(FICHIER_VERDICT, `${JSON.stringify(verdict, null, 2)}\n`)
  console.log(`${sondes.length} pages lues depuis ${verdict.pays || '?'} : ${refus ?? 'vert'}`)
  for (const s of sondes) console.log(`  ${s.statut} ${s.premierOctetMs} ms ${s.url}`)
  return refus === null ? 0 : 1
}

main().then(code => { process.exitCode = code }, (erreur: unknown) => {
  console.error(erreur)
  process.exitCode = 2
})
