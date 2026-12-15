import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const databases = ['identity', 'content', 'community', 'notifications', 'prayer']
const services = ['event-bus', ...databases, 'pray_rep', 'monitoring', 'nginx']
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim()
const lines = text => text ? text.split('\n') : []
const sql = (container, query) => docker('exec', container, 'sh', '-ec',
  'exec psql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"', 'snapshot', query)

function snapshot(service) {
  const name = service === 'pray_rep' ? 'transcriber' : service
  const ids = lines(docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + prefix + name)).sort()
  const containers = ids.map(id => {
    const [unit, image, state, health, config] = docker('inspect', '--format',
      '{{index .Config.Labels "com.docker.compose.service"}}|{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.config-hash"}}', id).split('|')
    if (!unit || !/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Incomplete container inventory')
    return { id, unit, image, state, health, config }
  })
  let migrations = null
  if (databases.includes(service)) {
    const db = containers.find(c => c.unit === service + '-db')
    if (db) {
      if (db.state !== 'running') throw Error('Cannot read migration history for ' + service)
      const table = service + '._prisma_migrations'
      const exists = sql(db.id, `SELECT to_regclass('${table}') IS NOT NULL`)
      migrations = exists === 't' ? lines(sql(db.id,
        `SELECT migration_name,checksum,CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled-back' WHEN finished_at IS NULL THEN 'unfinished' ELSE 'applied' END FROM ${table} ORDER BY started_at,id`)) : []
    }
  }
  return { service, containers, migrations }
}

function checkLegal(state) {
  const db = state.containers.find(row => row.unit === 'content-db')
  if (!db) return
  const migration = '0016_current_legal_identity'
  const applied = state.migrations.find(line => line.startsWith(migration + '|') && line.endsWith('|applied'))
  if (applied) {
    const bytes = readFileSync(join(root, 'content/src/api/models/migrations', migration, 'migration.sql'))
    if (applied.split('|')[1] !== createHash('sha256').update(bytes).digest('hex')) throw Error('Content 0016 checksum differs')
    return
  }
  if (sql(db.id,"SELECT to_regclass('content.legal_documents') IS NOT NULL") !== 't') return
  const unsafe = sql(db.id, readFileSync(join(root, 'content/scripts/check-legal-source.sql'), 'utf8'))
  if (unsafe !== '0') throw Error('Content 0016 would select an inactive version or collide with an existing correction')
}

function changes(before, after) {
  return before.flatMap(previous => {
    const current = after.find(row => row.service === previous.service)
    if (!current || current.error) return [{ service: previous.service, unknown: true }]
    const units = [...new Set([...previous.containers, ...current.containers].map(row => row.unit))]
    const changed = units.flatMap(unit => {
      const was = previous.containers.filter(row => row.unit === unit)
      const now = current.containers.filter(row => row.unit === unit)
      return JSON.stringify(was) === JSON.stringify(now) ? [] : [{ unit, was, now }]
    })
    const schemaChanged = JSON.stringify(previous.migrations) !== JSON.stringify(current.migrations)
    return changed.length || schemaChanged ? [{ service: previous.service, schemaChanged, changed }] : []
  }).reverse()
}

const [directory, phase, component, mode, rehearsal] = process.argv.slice(2)
if (rehearsal && !/^rehearsal-[a-f0-9]{16}$/.test(rehearsal)) throw Error('Invalid rehearsal project')
const prefix = rehearsal ? `molitva-${rehearsal}-` : 'molitva-'
mkdirSync(directory, { recursive: true, mode: 0o700 })
const beforeFile = join(directory, 'before.json')
const selected = mode === '--single' ? [...services, 'site'] : services.filter(service => service !== 'monitoring' || mode !== '--core')
if (component !== 'all' && !selected.includes(component)) throw Error('Unknown component')
const inventory = (component === 'all' ? selected : [component]).map(service => {
  try { return snapshot(service) }
  catch (error) {
    if (phase !== 'failed') throw error
    return { service, error: 'snapshot unavailable' }
  }
})
if (mode === '--single' && phase === 'verified' && !inventory[0].containers.some(c => c.state === 'running')) {
  throw Error('No running container found for ' + component)
}
const record = { at: new Date().toISOString(), phase, component, inventory }
if (mode === '--single') record.source = process.env.GITHUB_SHA
appendFileSync(join(directory, 'events.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 })
if (phase === 'before') {
  writeFileSync(beforeFile, JSON.stringify(inventory, null, 2), { flag: 'wx', mode: 0o600 })
  // Standalone Content runs its own preflight against the staged service sources.
  if (component === 'all') checkLegal(inventory.find(row => row.service === 'content'))
}
if (phase === 'failed' || phase === 'verified') {
  const changed = changes(JSON.parse(readFileSync(beforeFile)), inventory)
  writeFileSync(join(directory, 'changes.json'), JSON.stringify(changed, null, 2), { mode: 0o600 })
  for (const row of changed) {
    console.error(row.service, row.unknown ? 'unknown' : row.changed.map(unit => unit.unit).join(','),
      row.schemaChanged ? 'migration history changed' : '')
  }
  console.error('Deployment inventory', directory)
}
