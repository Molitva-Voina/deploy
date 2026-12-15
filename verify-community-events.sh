#!/usr/bin/env bash
# Run after the Community integration suite against its disposable test database.
set -Eeuo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'find -P "$tmp" -depth -delete' EXIT
cd "$root/event-bus"
cp -R scripts schemas catalog rabbitmq docker-compose.yml docker-compose.production.example.yml "$tmp/"
mkdir -p "$tmp/tests"
cp -R tests/fixtures "$tmp/tests/"
cd "$root/community"
DATABASE_URL="${TEST_DATABASE_URL:?expected Community test database}" node - "$tmp/tests/fixtures" <<'JS'
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const db = require('./src/config/prisma');
const { envelope, eventTypes } = require('./src/integrations/event-publisher');
async function collect() {
  const events = await db.outboxEvent.findMany({ where: { eventType: { in: eventTypes } } });
  for (const type of eventTypes) {
    if (!events.some(event => event.eventType === type)) throw Error('Missing outbox fixture for ' + type);
  }
  if (events.filter(event => event.eventType === 'community.group.updated.v1').length < 3) throw Error('Missing schedule and settings fixtures');
  for (const event of events) {
    writeFileSync(join(process.argv[2], 'community-producer-' + event.id + '.json'), JSON.stringify(envelope(event)));
  }
  console.log('Validating ' + events.length + ' Community events');
}
collect().finally(() => db.$disconnect());
JS
python3 -B "$tmp/scripts/validate.py"
