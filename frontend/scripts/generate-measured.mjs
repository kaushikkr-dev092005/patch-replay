import { mkdir, readFile, writeFile } from 'node:fs/promises'

const logPath = new URL('../../docs/EXPERIMENT_LOG.md', import.meta.url)
const output = new URL('../src/data/measured.json', import.meta.url)
const log = (await readFile(logPath, 'utf8')).replaceAll('\r\n', '\n')
const arenaSection = log.split(/^## Landing page figures\s*$/m)[1]?.split(/^## /m)[0] ?? ''
const experiments = new Map()

for (const row of arenaSection.matchAll(/^\|\s*(\d+)\s*\|\s*([\d,]+)\s*\|\s*(G\d+(?:,\s*G\d+)*)\s*\|$/gm)) {
  const [, id, count, genomes] = row
  if (experiments.has(id)) throw new Error(`Duplicate measured experiment ${id}`)
  experiments.set(id, { trials: Number(count.replaceAll(',', '')), genomes: genomes.split(/,\s*/) })
}

const holdout = log.split(/^### Live holdout\b.*$/m)[1]?.split(/^#{2,3} /m)[0] ?? ''
const pairedCounts = [...holdout.matchAll(/^\|\s*G\d+\s*\|\s*\d+\/(\d+)\s*\|/gm)].map(row => Number(row[1]))
const verifiedHoldout = holdout.includes('`holdout_verified`') && pairedCounts.length === 2 && pairedCounts[0] === pairedCounts[1]
const values = [...experiments.values()]

const measured = {
  source: 'docs/EXPERIMENT_LOG.md',
  trialsRun: values.length ? values.reduce((sum, experiment) => sum + experiment.trials, 0) : null,
  strategiesEvaluated: values.length ? new Set(values.flatMap(experiment => experiment.genomes)).size : null,
  holdoutTasksVerified: verifiedHoldout ? pairedCounts[0] : null,
}

await mkdir(new URL('.', output), { recursive: true })
await writeFile(output, `${JSON.stringify(measured, null, 2)}\n`)
