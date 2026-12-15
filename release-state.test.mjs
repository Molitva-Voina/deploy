import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFileSync, mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, readlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

for (const failure of ['identity', 'smoke', 'none']) {
  test('release inventory and pointers when failure is ' + failure, t => {
    const dir = mkdtempSync(join(tmpdir(), 'release-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    for (const child of ['config','staging','fixture/deploy','releases/old','images']) mkdirSync(join(dir,child),{recursive:true})
    symlinkSync(join(dir,'releases/old'),join(dir,'current'))
    const stage = join(dir,'fixture/deploy')
    for (const name of ['deploy.sh','release-state.mjs']) copyFileSync(join(import.meta.dirname,name),join(stage,name))
    writeFileSync(join(stage,'preflight.mjs'),'')
    writeFileSync(join(stage,'release-manifest.txt'),'fixture')
    writeFileSync(join(stage,'smoke-test.mjs'),"if(process.env.FAILURE==='smoke')process.exit(19)")
    writeFileSync(join(dir,'config/.env.prod'),'',{ mode:0o600 })
    writeFileSync(join(dir,'docker'),`#!/usr/bin/env bash
set -eu
case "$1" in
  ps)
    key="\${4##*project=molitva-}"
    if test -f "$BASE/images/$key"; then echo "$key-new"; else echo "$key-old"; fi ;;
  inspect)
    key="\${4%-*}"
    if [[ "$4" == *-new ]]; then image=b; else image=a; fi
    printf '%s|sha256:%s|running|healthy|config\\n' "$key" "$(printf '%064d' 0 | tr 0 "$image")" ;;
  compose)
    if [[ "$2" == version ]]; then echo 2.30.0; exit 0; fi
    if [[ " $* " == *' up '* ]]; then
      key="$(basename "$5")"
      if [[ "$key" == pray_rep ]]; then key=transcriber; fi
      touch "$BASE/images/$key"
      if [[ "$key" == "$FAILURE" ]]; then exit 17; fi
    fi ;;
  network) exit 0 ;;
  *) exit 88 ;;
esac
`,{mode:0o700})
    const script = join(import.meta.dirname,'server-release.sh')
    const name = readFileSync(script,'utf8').match(/^archive_name="(.+)"$/m)[1].replace(/\$\{?release_id\}?/g,'55-1')
    const archive=join(dir,'staging',name)
    execFileSync('tar',['-czf',archive,'-C',join(dir,'fixture'),'.'])
    const sha=createHash('sha256').update(readFileSync(archive)).digest('hex')
    writeFileSync(archive+'.sha256',sha+'  '+name+'\n')
    const result=spawnSync('bash',[script,'55-1',dir],{
      env:{PATH:dir+':'+process.env.PATH,BASE:dir,FAILURE:failure},encoding:'utf8',timeout:20000,
    })
    assert.equal(result.status, failure==='identity'?17:failure==='smoke'?19:0,result.stderr)
    assert.equal(readlinkSync(join(dir,'current')),join(dir,'releases',failure==='none'?'55-1':'old'))
    const changed=JSON.parse(readFileSync(join(dir,'state/release-55-1/changes.json'),'utf8'))
    assert.equal(changed.length,failure==='identity'?2:9)
    assert.equal(changed[0].service,failure==='identity'?'identity':'nginx')
    assert.ok(changed.every(x=>x.changed[0].was[0].image.endsWith('aaa')&&x.changed[0].now[0].image.endsWith('bbb')))
  })
}

for (const failure of [false, true]) {
  test(`individual release keeps source and digest on ${failure ? 'failure' : 'success'}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'service-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'state'))
    copyFileSync(join(import.meta.dirname, 'release-state.mjs'), join(dir, 'state/release-state.mjs'))
    writeFileSync(join(dir, 'docker'), `#!/usr/bin/env bash
case "$1" in
  ps) echo fixture ;;
  inspect) printf 'frontend|sha256:%s|running|healthy|config\\n' "$(cat "$deploy_root/image")" ;;
  *) exit 88 ;;
esac
`, { mode: 0o700 })
    const sha = 'a'.repeat(40)
    const result = spawnSync('bash', ['-c', `
      set -Eeuo pipefail
      echo ${'1'.repeat(64)} > "$deploy_root/image"
      source "$1"
      service_failure() { echo "$1" > "$deploy_root/failed"; }
      echo ${'2'.repeat(64)} > "$deploy_root/image"
      ${failure ? 'exit 23' : 'snapshot_service verified'}
    `, 'test', join(import.meta.dirname, 'service-inventory.sh')], {
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, deploy_root: dir, service: 'site',
        GITHUB_SHA: sha, GITHUB_RUN_ID: '99', GITHUB_RUN_ATTEMPT: '1' },
      encoding: 'utf8',
    })
    assert.equal(result.status, failure ? 23 : 0, result.stderr)
    const inventory = join(dir, 'state/site-99-1')
    const events = readFileSync(join(inventory, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events.map(e => e.phase), ['before', failure ? 'failed' : 'verified'])
    assert.equal(events.at(-1).source, sha)
    const [service] = JSON.parse(readFileSync(join(inventory, 'changes.json'), 'utf8'))
    assert.equal(service.changed[0].was[0].image, 'sha256:' + '1'.repeat(64))
    assert.equal(service.changed[0].now[0].image, 'sha256:' + '2'.repeat(64))
    if (failure) assert.equal(readFileSync(join(dir, 'failed'), 'utf8'), '23\n')
  })
}
