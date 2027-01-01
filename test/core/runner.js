// Local node:test adapter for the small assertion vocabulary in the MIT upstream fixtures.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
export { describe, test } from 'node:test';
export const expect=(v,neg=false)=>{
  const ok=(b,label,wanted)=>assert.ok(neg?!b:b,'expected '+JSON.stringify(v)?.slice(0,500)+' '+(neg?'NOT ':'')+label+' '+JSON.stringify(wanted)?.slice(0,250));
  return { get not(){return expect(v,!neg)},toBe:w=>ok(Object.is(v,w),'to be',w),toEqual:w=>ok(isDeepStrictEqual(v,w),'to equal',w),
    toContain:w=>ok(v.includes(w),'to contain',w),toBeNull:()=>ok(v===null,'to be null',null),toBeUndefined:()=>ok(v===undefined,'to be undefined',null),
    toHaveLength:n=>ok(v.length===n,'to have length',n),toBeGreaterThan:n=>ok(v>n,'>',n),toBeLessThan:n=>ok(v<n,'<',n),
    toBeGreaterThanOrEqual:n=>ok(v>=n,'>=',n),toBeLessThanOrEqual:n=>ok(v<=n,'<=',n),toThrow:()=>{if(neg)assert.doesNotThrow(v);else assert.throws(v)}
  }
};
