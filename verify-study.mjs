import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {inflateSync,gunzipSync} from 'node:zlib';
import {pixelsFor,defaultWindow,rgbaFor} from './pixel-codec.js';
const envelope=JSON.parse(await fs.readFile('study.enc.json','utf8'));
if(envelope.version!==2)throw Error('Formato catalogo inatteso');
const pass=(await fs.readFile('.share-key','utf8')).trim();
const material=await crypto.webcrypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']);
const key=await crypto.webcrypto.subtle.deriveKey({name:'PBKDF2',salt:Buffer.from(envelope.salt,'base64'),iterations:envelope.iterations,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['decrypt']);
async function decode(packet,iv){return Buffer.from(await crypto.webcrypto.subtle.decrypt({name:'AES-GCM',iv},key,packet));}
const catalogBytes=gunzipSync(await decode(Buffer.from(envelope.ciphertext,'base64'),Buffer.from(envelope.iv,'base64')));
const manifest=JSON.parse(catalogBytes);
let frames=0,chunks=0;const referenced=new Set();
for(const series of manifest.series){
  const thumb=Buffer.from(series.thumbnail.split(',')[1],'base64');
  if(thumb.readUInt32BE(0)!==0x89504e47||thumb.readUInt32BE(16)>160||thumb.readUInt32BE(20)>160)throw Error('Miniatura PNG non valida');
  let url,bytes;
  for(const frame of series.frames){
    if(url!==frame.chunk){
      const packet=await fs.readFile(frame.chunk);bytes=gunzipSync(await decode(packet.subarray(12),packet.subarray(0,12)));url=frame.chunk;
      if(bytes.length!==frame.rawBytes||crypto.createHash('sha256').update(bytes).digest('hex')!==frame.sha256)throw Error('Integrità pixel non valida');
      chunks++;referenced.add(frame.chunk);
    }
    if(frame.length!==frame.rows*frame.columns*frame.samples*frame.bits/8||frame.offset+frame.length>bytes.length)throw Error('Frame incompleto');
    const image={...frame,bytes,pixel:{dataOffset:frame.offset}},pixels=pixelsFor(image,0,frame.meta);
    if(pixels.length!==frame.rows*frame.columns*frame.samples||pixels.some(p=>!Number.isFinite(p)))throw Error('Decodifica pixel non valida');
    if(frames===0||series.frames[0]===frame||series.frames.at(-1)===frame){const win=defaultWindow(pixels,frame.meta,image);const rgba=rgbaFor(image,pixels,win.ww,win.wc);if(rgba.length!==frame.rows*frame.columns*4)throw Error('Raster incompleto');}
    frames++;
  }
}
const build=JSON.parse(await fs.readFile('data/build-report.json','utf8'));
if(frames!==build.frames||manifest.series.length!==build.series)throw Error('Immagini mancanti');
if(catalogBytes.length>8*1024*1024)throw Error('Catalogo iniziale troppo grande');
console.log(JSON.stringify({series:manifest.series.length,frames,chunks,uniqueChunks:referenced.size,catalogKB:Number((Buffer.byteLength(JSON.stringify(envelope))/1024).toFixed(1)),firstChunkKB:Number((manifest.series[0].frames[0].chunkBytes/1024).toFixed(1)),allPixelsFinite:true,allChunksAuthenticated:true,allFrameBoundsValid:true,allThumbnailsValid:true}));
