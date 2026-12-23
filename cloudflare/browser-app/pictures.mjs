import {ATTACHMENT_CLEAR_MIN_AGE_MS,DEFAULT_ATTACHMENTS_MAX_BYTES} from "../../shared/attachment-retention.ts";
import {fail} from "./auth.mjs";

// One account per Durable Object. Bytes stay out of the message log, the text
// export, provider history and the websocket. Forks share immutable objects.
export const pictureSchema = [
  "CREATE TABLE IF NOT EXISTS chat_images (name TEXT PRIMARY KEY, bytes INTEGER NOT NULL, created INTEGER NOT NULL, jpeg TEXT)",
  "CREATE INDEX IF NOT EXISTS image_sizes ON chat_images(bytes,created)",
  "CREATE TABLE IF NOT EXISTS image_links (thread TEXT, message TEXT, position INTEGER, name TEXT, implicit INTEGER, PRIMARY KEY(thread,message,position))",
  "CREATE INDEX IF NOT EXISTS link_names ON image_links(name)",
];

const prefix="data:image/jpeg;base64,";
export function photoSelection(data) {
  const mask=data.webPhotoHistory;
  if (mask===undefined) return [];
  const photos=Array.isArray(data.webImage)?data.webImage:[data.webImage];
  if (!Array.isArray(mask) || mask.length!==photos.length || mask.some(flag=>typeof flag!=="boolean")) return null;
  const gallery=photos.filter((_,i)=>mask[i]);
  for (const photo of gallery) {
    if (!photo.startsWith(prefix) || photo.length>1450000 || (photo.length-prefix.length)%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(photo.slice(prefix.length))) return null;
  }
  return gallery;
}

function jpegSize(photo) {
  return (photo.length-prefix.length)*3/4-(photo.endsWith("==")?2:photo.endsWith("=")?1:0);
}

export function pictureUsage(sql) {
  const {usedBytes}=sql("SELECT coalesce(sum(bytes),0) AS usedBytes FROM chat_images")[0];
  return {usedBytes,maxBytes:DEFAULT_ATTACHMENTS_MAX_BYTES};
}

export function reservePictures(sql,photos,running) {
  if (!photos.length) return 0;
  const {usedBytes,maxBytes}=pictureUsage(sql);
  const size=photos.reduce((total,photo)=>total+jpegSize(photo),0);
  let pending=0;
  for (const turn of running.values()) pending+=turn.reservedBytes??0;
  return usedBytes+pending+size<=maxBytes ? size : null;
}

// Keep a small tombstone until the last thread goes away. A refresh must
// invalidate any in-tab preview too, including in copies of this thread.
export function clearPictures(sql) {
  const cutoff=Date.now()-ATTACHMENT_CLEAR_MIN_AGE_MS;
  const [stats]=sql("SELECT count(*) AS removed,coalesce(sum(bytes),0) AS freedBytes FROM chat_images WHERE bytes>0 AND created<=?",cutoff);
  sql("UPDATE chat_images SET jpeg=NULL,bytes=0 WHERE bytes>0 AND created<=?",cutoff);
  return {...pictureUsage(sql),...stats,failed:0};
}

export function savePictures(sql,thread,message,photos,auto) {
  for (const [position,photo] of photos.entries()) {
    const name=crypto.randomUUID()+".jpg";
    sql("INSERT INTO chat_images(name,bytes,created,jpeg) VALUES(?,?,?,?)",name,jpegSize(photo),Date.now(),photo.slice(prefix.length));
    sql("INSERT INTO image_links VALUES(?,?,?,?,?)",thread,message,position,name,auto?1:0);
  }
}

export function pagePictures(sql,thread,page) {
  const photos=new Map(page.messages.filter(m=>m.role==="user" && m.webPhoto).map(m=>[m.id,m]));
  if (photos.size) {
    const rows=sql("SELECT message,name,implicit,bytes FROM image_links JOIN chat_images USING(name) WHERE thread=? AND message IN (SELECT value FROM json_each(?)) ORDER BY message,position",
      thread,JSON.stringify([...photos.keys()]));
    for (const row of rows) {
      const m=photos.get(row.message);
      const gallery=m.webGallery??={names:[],auto:!!row.implicit};
      if (row.bytes>0) gallery.names.push(row.name);
    }
  }
  return page;
}

export function unlinkPictures(sql,thread) {
  const names=sql("SELECT DISTINCT name FROM image_links WHERE thread=?",thread);
  sql("DELETE FROM image_links WHERE thread=?",thread);
  for (const {name} of names) {
    sql("DELETE FROM chat_images WHERE name=? AND NOT EXISTS (SELECT 1 FROM image_links WHERE name=?)",name,name);
  }
}

export function pictureResponse(sql,path) {
  const name=/^\/api\/attachments\/([a-f0-9-]{36}\.jpg)$/.exec(path)?.[1];
  const image=name && sql("SELECT jpeg FROM chat_images WHERE bytes>0 AND name=?",name)[0];
  if (!image) return fail(404,"Picture not found");
  const decoded=atob(image.jpeg);
  const bytes=new Uint8Array(decoded.length);
  for (let i=0;i<decoded.length;i++) bytes[i]=decoded.charCodeAt(i);
  return new Response(bytes,{headers:{
    "content-type":"image/jpeg","cache-control":"private, no-store",
    "cross-origin-resource-policy":"same-origin","x-content-type-options":"nosniff",
    "content-security-policy":"default-src 'none'; sandbox",
    "content-disposition":'inline; filename="'+name+'"',
  }});
}
