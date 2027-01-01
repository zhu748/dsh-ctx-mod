import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, renameSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createRuntime } from '../../src/runtime.js'
import { markPendingDeletion } from '../../src/store.js'
const entry=fileURLToPath(new URL('../../scripts/export-audit.mjs',import.meta.url))
function run(root,sid){ return spawnSync(process.execPath,[entry,sid],{env:{...process.env,DSH_CTX_MOD_HOME:root},encoding:'utf8'}) }
test('raw offline audit export includes stable audit ids and refuses pending deletion or linked DB',async()=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-audit-test-')),rt=createRuntime(root)
  try{
    const a={id:'audit-a',header:{createdAt:1},seq:0},b={id:'audit-b',header:{createdAt:2},seq:0}
    rt.audit(a,{attempt:'a1',phase:'start',trigger:'manual'})
    rt.audit(a,{attempt:'a1',phase:'success',after:12})
    rt.audit(b,{attempt:'b1',phase:'start',trigger:'private-b'})
    let r=run(root,a.id)
    assert.equal(r.status,0,r.stderr)
    const lines=r.stdout.trim().split('\n').map(JSON.parse)
    assert.equal(lines.length,2)
    assert.ok(lines[1].auditId>lines[0].auditId)
    assert.equal(lines[1].phase,'success')
    assert.doesNotMatch(r.stdout,/private-b/)
    assert.match(r.stderr,/原始.*审计/)
    markPendingDeletion(root,a.id)
    r=run(root,a.id)
    assert.equal(r.status,1);assert.equal(r.stdout,'')
    rt.close()
    if(process.platform!=='win32'){
      renameSync(join(root,'state.sqlite'),join(root,'archive.sqlite'))
      symlinkSync(join(root,'archive.sqlite'),join(root,'state.sqlite'))
      r=run(root,b.id)
      assert.equal(r.status,1);assert.equal(r.stdout,'')
    }
  }finally{rt.close();rmSync(root,{recursive:true,force:true})}
})
