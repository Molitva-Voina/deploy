// Real Docker acceptance, restricted to uniquely named disposable Compose projects.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const run = 'rehearsal-' + randomBytes(8).toString('hex')
const dir = mkdtempSync(join(tmpdir(), run))
const services = ['event-bus', 'identity']
const project = name => 'molitva-' + run + '-' + name
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 180000 }).trim()
const compose = (name, ...args) => docker('compose', '-p', project(name), '-f', join(dir, name + '.json'), ...args)
let scenario
const state = (phase, component = 'all') => execFileSync(process.execPath, [
  join(import.meta.dirname, 'release-state.mjs'), join(dir, scenario, component), phase, component,
  component === 'all' ? '--core' : '--single', run,
])
const read = file => JSON.parse(readFileSync(join(dir, scenario, 'all', file), 'utf8'))
const image = name => docker('image', 'inspect', '-f', '{{.Id}}', name)
const tag = project('restored') + ':local'
function deploy(name, version, unhealthy = false) {
  const app = {
    image: version,
    stop_grace_period: '1s',
    entrypoint: ['/bin/sh', '-c', 'exec sleep 300'],
    healthcheck: { test: ['CMD-SHELL', unhealthy ? 'exit 1' : 'exit 0'], interval: '1s', retries: 2 },
  }
  const units = { [name]: app }
  if (name === 'identity') units['identity-db'] = {
    image: 'postgres:17.5-alpine',
    environment: { POSTGRES_USER: 'probe', POSTGRES_PASSWORD: 'local', POSTGRES_DB: 'probe' },
    healthcheck: { test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'probe'], interval: '1s', retries: 30 },
  }
  writeFileSync(join(dir, name + '.json'), JSON.stringify({ services: units, networks: { default: { internal: true } } }))
  compose(name, 'up', '--wait', '--wait-timeout', '45', '--no-build', '--pull', 'never')
}
try {
  const old = 'redis:7-alpine'
  const replacement = 'python:3.12-alpine'
  for (const ref of [old, replacement, 'postgres:17.5-alpine']) {
    try { image(ref) } catch { docker('pull', ref) }
  }
  for (const name of services) deploy(name, old)
  const sql = query => compose('identity', 'exec', '-T', 'identity-db', 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'probe', '-c', query)
  sql(`CREATE SCHEMA identity;
       CREATE TABLE identity._prisma_migrations(id int, migration_name text, checksum text, started_at timestamp, finished_at timestamp, rolled_back_at timestamp);
       INSERT INTO identity._prisma_migrations VALUES(1,'baseline','checksum',now(),now(),null)`)
  const smoke = () => compose('identity', 'exec', '-T', 'identity', 'sh', '-ec', 'test -x /usr/local/bin/redis-server && redis-server --version')
  smoke()
  for (scenario of ['second-service', 'smoke']) {
    state('before')
    state('before', 'identity')
    deploy('event-bus', replacement)
    if (scenario === 'second-service') {
      assert.throws(() => deploy('identity', replacement, true), /unhealthy/i)
      sql("INSERT INTO identity._prisma_migrations VALUES(2,'addition','checksum2',now(),now(),null)")
    } else {
      deploy('identity', replacement)
      // Compose health checks pass, but the expected application is missing.
      assert.throws(smoke, error => error.status === 1)
    }
    state('failed', 'identity')
    state('failed')
    const changes = read('changes.json')
    assert.deepEqual(changes.map(row => row.service), ['identity', 'event-bus'])
    assert.equal(changes[0].schemaChanged, scenario === 'second-service')
    assert.equal(JSON.parse(readFileSync(join(dir, scenario, 'identity/changes.json')))[0].schemaChanged, scenario === 'second-service')
    for (const { service, changed } of changes) {
      const unit = changed.find(item => item.unit === service)
      assert.equal(unit.was[0].image, image(old))
      assert.equal(unit.now[0].image, image(replacement))
      if (service === 'identity') assert.equal(unit.now[0].health, scenario === 'second-service' ? 'unhealthy' : 'healthy')
      docker('tag', unit.was[0].image, tag)
      deploy(service, tag)
      const id = compose(service, 'ps', '-q', service)
      assert.equal(docker('inspect', '--format', '{{.Image}} {{.State.Health.Status}}', id), unit.was[0].image + ' healthy')
    }
    smoke()
    state('verified', 'identity')
    state('verified')
    assert.equal(sql('SELECT count(*) FROM identity._prisma_migrations'), '2')
    console.log(scenario, 'Both images restored in reverse order, both healthy. Migration history retained.')
  }
} finally {
  for (const name of services) {
    try { compose(name, 'down', '-v', '--timeout', '2') } catch { console.error('Check fixture cleanup', project(name)) }
  }
  try { docker('image', 'rm', tag) } catch { /* restore may not have started */ }
  rmSync(dir, { recursive: true, force: true })
}
