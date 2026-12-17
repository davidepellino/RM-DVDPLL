import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {gzipSync,gunzipSync,deflateSync} from 'node:zlib';
import {createRequire} from 'node:module';
import {parseImage,infoFor,pixelsFor,defaultWindow,rgbaFor} from './pixel-codec.js';
const parser=createRequire(import.meta.url)('dicom-parser');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const crcTable=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function pngChunk(name,bytes){const type=Buffer.from(name),len=Buffer.alloc(4),check=Buffer.alloc(4);len.writeUInt32BE(bytes.length);check.writeUInt32BE(crc(Buffer.concat([type,bytes])));return Buffer.concat([len,type,bytes,check]);}
function thumbnail(image){
  const meta=infoFor(image,0),pixels=pixelsFor(image,0,meta),win=defaultWindow(pixels,meta,image),rgba=rgbaFor(image,pixels,win.ww,win.wc);
  const aspect=meta.spacing?.length===2&&meta.spacing[0]>0&&meta.spacing[1]>0?meta.spacing[0]/meta.spacing[1]:1;
  const scale=Math.min(160/image.columns,160/(image.rows*aspect)),w=Math.max(1,Math.round(image.columns*scale)),h=Math.max(1,Math.round(image.rows*aspect*scale));
  const scan=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const src=(Math.min(image.rows-1,Math.floor(y/h*image.rows))*image.columns+Math.min(image.columns-1,Math.floor(x/w*image.columns)))*4;scan.set(rgba.subarray(src,src+4),y*(w*4+1)+1+x*4);}
  const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(scan)),pngChunk('IEND',Buffer.alloc(0))]);
}
export async function buildStudy(root){
  const dataRoot=path.join(root,'data'),out=path.join(root,'study-assets');await fs.mkdir(out,{recursive:true});
  const manifest=JSON.parse(await fs.readFile(path.join(dataRoot,'manifest.json'),'utf8'));
  const passphrase=(await fs.readFile(path.join(root,'.share-key'),'utf8')).trim();
  const salt=crypto.randomBytes(16),key=crypto.pbkdf2Sync(passphrase,salt,210000,32,'sha256');
  const encrypt=plain=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,cipher.update(plain),cipher.final(),cipher.getAuthTag()]);};
  const decrypt=packet=>{const decipher=crypto.createDecipheriv('aes-256-gcm',key,packet.subarray(0,12));decipher.setAuthTag(packet.subarray(-16));return Buffer.concat([decipher.update(packet.subarray(12,-16)),decipher.final()]);};
  const packed={version:2,patient:manifest.patient,studies:manifest.studies,series:[]};let original=0,pixelBytes=0,compressed=0,totalFrames=0;
  for(const series of manifest.series){
    const current={...series,files:undefined,frames:[],thumbnail:null,downloadBytes:0};let verified=0;
    for(const file of series.files){
      const bytes=await fs.readFile(path.join(root,file.url));original+=bytes.length;
      const image=parseImage(bytes,parser),frameBytes=image.rows*image.columns*image.samples*image.bits/8;
      if(!current.thumbnail)current.thumbnail='data:image/png;base64,'+thumbnail(image).toString('base64');
      const groupSize=Math.max(1,Math.min(16,Math.floor(4*1024*1024/frameBytes)));
      for(let start=0;start<image.count;start+=groupSize){
        const count=Math.min(groupSize,image.count-start),raw=bytes.subarray(image.pixel.dataOffset+start*frameBytes,image.pixel.dataOffset+(start+count)*frameBytes),gz=gzipSync(raw,{level:9}),packet=encrypt(gz);
        if(!gunzipSync(decrypt(packet)).equals(raw))throw Error('Pixel differenti dopo compressione/decifratura');
        const name=sha(packet)+'.bin',url='study-assets/'+name;await fs.writeFile(path.join(out,name),packet);current.downloadBytes+=packet.length;pixelBytes+=raw.length;compressed+=packet.length;
        for(let frame=start;frame<start+count;frame++){
          const meta=infoFor(image,frame);
          current.frames.push({chunk:url,chunkBytes:packet.length,rawBytes:raw.length,sha256:sha(raw),offset:(frame-start)*frameBytes,length:frameBytes,rows:image.rows,columns:image.columns,bits:image.bits,samples:image.samples,signed:image.signed,inverse:image.inverse,photo:image.photo,planar:image.planar,stored:image.stored,high:image.high,littleEndian:image.littleEndian,meta});
          verified++;totalFrames++;
        }
      }
    }
    packed.series.push(current);console.log(JSON.stringify({series:series.number,description:series.description,frames:verified,downloadMB:Number((current.downloadBytes/1048576).toFixed(2))}));
  }
  const packedJSON=Buffer.from(JSON.stringify(packed)),catalog=encrypt(gzipSync(packedJSON,{level:9}));
  if(!gunzipSync(decrypt(catalog)).equals(packedJSON))throw Error('Catalogo non integro');
  const envelope={version:2,iterations:210000,salt:salt.toString('base64'),iv:catalog.subarray(0,12).toString('base64'),compression:'gzip',ciphertext:catalog.subarray(12).toString('base64')};
  await fs.writeFile(path.join(root,'study.enc.json'),JSON.stringify(envelope));
  const active=new Set(packed.series.flatMap(s=>s.frames.map(f=>path.basename(f.chunk))));
  // Only generated encrypted chunks in this exact output directory may be replaced.
  for(const name of await fs.readdir(out))if(/^[a-f0-9]{64}\.bin$/.test(name)&&!active.has(name))await fs.unlink(path.join(out,name));
  const report={series:packed.series.length,frames:totalFrames,originalBytes:original,pixelBytes,downloadBytes:compressed,catalogBytes:Buffer.byteLength(JSON.stringify(envelope)),losslessVerified:true};
  await fs.writeFile(path.join(dataRoot,'build-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));return report;
}
