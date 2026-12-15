// Run only with the disposable Community database created by verify-integrations.sh.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

if (!process.env.TEST_DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
    new URL(process.env.DATABASE_URL).hostname !== '127.0.0.1' || process.env.NODE_ENV !== 'test') {
  throw Error('A loopback test database is required')
}
const require = createRequire(import.meta.url)
const db = require('../community/src/config/prisma')
const groups = require('../community/src/services/groups-service')
const schedules = require('../community/src/services/group-schedule-service')
const { success } = require('../community/src/utils/json')
const { CommunityAdapter } = require('../prayer/src/integrations/community')
const owner = { actorUserId: 900000000409n, accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() }
const adapter = new CommunityAdapter()
let requests = 0
adapter.requestSchedules = async query => {
  requests++
  return success({ id: 'local' }, await schedules.scheduleChanges(Object.fromEntries(query))).data
}
const ids = Array.from({ length: 101 }, (_, i) => 900000000000000n + BigInt(i))
let group, inserted = false
try {
  // A full first page of tombstones must not hide a changed group on the next page.
  await db.scheduleChange.createMany({ data: ids.map(groupId => ({ groupId })) })
  inserted = true
  group = await groups.createGroup(owner.actorUserId, {
    name: 'Проверка доставки расписания', description: 'Проверка обмена', groupType: 'PUBLIC',
  })
  await schedules.replaceGroupSchedule(group.id, owner, {
    timezone: 'Europe/Moscow', autoPrayerSchedule: true,
    windows: [{ weekday: 1, startMinute: 800, endMinute: 870 }],
  })
  const find = page => page.items.find(item => item.groupId === String(group.id))
  const initial = await adapter.scheduleSnapshot()
  assert.equal(find(initial).ownerUserId, String(owner.actorUserId))
  assert.ok(requests >= 2)
  const idle = await adapter.scheduleSnapshot()
  assert.equal(idle.changed, 0)
  assert.equal(find(idle), find(initial))
  assert.ok(idle.bytes < initial.bytes)
  await db.group.update({ where: { id: group.id }, data: { autoPrayerSchedule: false } })
  const disabled = await adapter.scheduleSnapshot()
  assert.equal(disabled.changed, 1)
  assert.equal(find(disabled), undefined)
  console.log(`Schedule feed passed. Initial ${initial.bytes} bytes, unchanged ${idle.bytes} bytes.`)
} finally {
  if (group) await db.group.deleteMany({ where: { id: group.id } })
  if (inserted) await db.scheduleChange.deleteMany({ where: { groupId: { in: ids } } })
  await db.$disconnect()
}
