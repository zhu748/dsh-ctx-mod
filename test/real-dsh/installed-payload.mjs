// Validate actual installed files, not just the candidate filename + manifest
// version. These inputs are trusted, small npm-pack artifacts. Unsupported
// tar entries fail closed; nothing is extracted or written to disk.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
export function verifyInstalledPayload(tarball,installed){
  const tar=gunzipSync(readFileSync(tarball),{maxOutputLength:64*1024*1024})
  const field=(at,len)=>tar.subarray(at,at+len).toString('utf8').split('\0')[0]
  const seen=new Set()
  let at=0
  for(;at+512<=tar.length&&tar[at]!==0;){
    const name=field(at,100),sizeField=field(at+124,12).trim()
    assert.ok(/^package\/[^\\\0]+$/.test(name)&&name.split('/').every(part=>part&&part!=='.'&&part!=='..'),'unexpected npm tar member '+name)
    assert.ok(!seen.has(name));seen.add(name)
    assert.ok(field(at+345,155)===''&&(tar[at+156]===48||tar[at+156]===0),'unexpected npm tar header '+name)
    assert.match(sizeField,/^[0-7]+$/)
    const size=parseInt(sizeField,8),start=at+512;assert.ok(start+size<=tar.length)
    assert.ok(readFileSync(join(installed,name.slice(8))).equals(tar.subarray(start,start+size)),'installed bytes differ from candidate: '+name)
    at=start+Math.ceil(size/512)*512
  }
  assert.ok(at+512<=tar.length&&tar[at]===0&&seen.has('package/package.json')&&seen.has('package/src/host/index.js'),'incomplete npm tar')
  return seen.size
}
