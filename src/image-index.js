// Historical image occurrences only. No attachment bytes, local paths or
// provider payloads enter this index. The original DSH event must be re-read
// and fingerprinted before its attachment reference can be used to fetch bytes.
export const IMAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS image_index_cursor (sid TEXT PRIMARY KEY,cursor INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS image_history (
  sid TEXT NOT NULL,seq INTEGER NOT NULL,ordinal INTEGER NOT NULL CHECK(ordinal>=1),
  role TEXT NOT NULL CHECK(role IN ('user','assistant','tool')),win INTEGER NOT NULL,
  meta TEXT NOT NULL,
  PRIMARY KEY(sid,seq,ordinal)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS image_history_role ON image_history(sid,role,seq,ordinal);
-- The official PTC REPL can retain an Image variable across root calls.
-- Remember a digest of the opaque id of a recalled image to suppress root
-- inspect() echoes, including later roots; no original occurrence is erased.
CREATE TABLE IF NOT EXISTS image_replay (
  sid TEXT NOT NULL,digest TEXT NOT NULL,
  PRIMARY KEY(sid,digest)
) WITHOUT ROWID;
-- Older already-open connections cannot know the v4 tables but must not
-- leave their image metadata on disk when a session is deleted.
CREATE TRIGGER IF NOT EXISTS image_delete_on_tombstone AFTER INSERT ON tombstone BEGIN
  DELETE FROM image_history WHERE sid=NEW.sid;
  DELETE FROM image_replay WHERE sid=NEW.sid;
  DELETE FROM image_index_cursor WHERE sid=NEW.sid;
END;
CREATE TRIGGER IF NOT EXISTS image_delete_on_session AFTER DELETE ON sessions BEGIN
  DELETE FROM image_history WHERE sid=OLD.id;
  DELETE FROM image_replay WHERE sid=OLD.id;
  DELETE FROM image_index_cursor WHERE sid=OLD.id;
END;
`
const mediaTypes=new Set(['image/png','image/jpeg','image/webp','image/gif'])
const refKeys=new Set(['attachmentId','mediaType','bytes','width','height','name','coordinateSpace','originalDimensions'])
const positive=n=>Number.isSafeInteger(n)&&n>0
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null)
const dimensions=x=>record(x)&&Object.keys(x).every(k=>k==='width'||k==='height')&&positive(x.width)&&positive(x.height)
export function validImageRef(ref){
  // AttachmentId is opaque in DSH's public API. Bound/validate the text but
  // never parse its representation, derive a path, or implement store lookup.
  // Only the DSH attachment service can decide whether the ref resolves.
  return record(ref)&&Object.keys(ref).every(k=>refKeys.has(k))&&
    typeof ref.attachmentId==='string'&&ref.attachmentId.length>0&&ref.attachmentId.length<=1024&&ref.attachmentId.isWellFormed()&&!/[\x00-\x20\x7f]/.test(ref.attachmentId)&&!/^data:/i.test(ref.attachmentId)&&
    mediaTypes.has(ref.mediaType)&&positive(ref.bytes)&&dimensions({width:ref.width,height:ref.height})&&
    (ref.name===undefined||typeof ref.name==='string'&&ref.name.length<=255&&ref.name.isWellFormed()&&!/[\/\\\x00-\x1f\x7f]/.test(ref.name))&&
    (ref.originalDimensions===undefined||dimensions(ref.originalDimensions))&&
    (ref.coordinateSpace===undefined||dimensions(ref.coordinateSpace))
}
export function eventImages(e){
  const d=e?.data
  if(!d||e.surfaceOp?.op==='replace')return []
  let content,role,source
  switch(e.type){
    case 'user/message':
      if(['compact-checkpoint','ptc-mode'].includes(d.source?.kind))return []
      content=d.content;role='user';break
    case 'assistant/message':
      content=d.message?.content;role='assistant';break
    case 'tool/result':
      content=d.message?.content;role='tool';break
    case 'tool/ptc-dispatch':
      content=d.content;role='tool';source='ptc';break
    default:return []
  }
  if(!Array.isArray(content))return []
  let ordinal=0,items=[]
  for(const b of content){
    if(b?.type!=='image')continue
    ++ordinal
    // Preserve ordinal gaps when a historical image reference is malformed.
    // Offload flags are surface presentation, not different source images.
    if(!validImageRef(b.attachment)||Object.keys(b).some(k=>!['type','attachment','offloaded'].includes(k)))continue
    items.push({index:ordinal,role,transport:source??'native',ref:b.attachment})
  }
  return items
}
export function imageMeta(ref){
  const {mediaType,width,height,bytes,name}=ref
  return {mediaType,width,height,bytes,...(name!==undefined?{name}:{})}
}
export function reliableImageRow(row,img){
  return row&&row.role===img.role&&row.transport===img.transport&&
    (row.role!=='tool'||row.tool&&row.tool!=='ctx_image')
}
export function imageItem(row){
  return {id:row.seq,index:row.ordinal,role:row.role,window:row.win,...JSON.parse(row.meta)}
}
