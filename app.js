import { parseImage, infoFor, pixelsFor, defaultWindow, frameWindow, rgbaFor } from './pixel-codec.js?v=6';
import { displayGeometry } from './display-geometry.js?v=5';
const $ = id => document.getElementById(id);
const viewport = $('viewport'), canvas = $('imageCanvas'), ctx = canvas.getContext('2d');
const raster = document.createElement('canvas'), rasterCtx = raster.getContext('2d');
const state = { manifest: null, buffers: new Map(), decoded: new Map(), series: null, frames: [], frame: 0, zoom: 1, panX: 0, panY: 0, tool: 'window', ww: 1, wc: 0, defaultWW: 1, playing: null, drag: null, renderToken: 0, cryptoKey:null, chunkCache:new Map(), chunkPending:new Map(), cacheBytes:0, controller:null };
const date = value => /^\d{8}$/.test(value || '') ? `${value.slice(6,8)}/${value.slice(4,6)}/${value.slice(0,4)}` : '—';
const number = (ds, tag, fallback) => { const raw = ds.string(tag)?.split('\\')[0]; const value = Number(raw); return raw !== undefined && raw !== '' && Number.isFinite(value) ? value : fallback; };
const text = (id, value) => { $(id).textContent = value; };
const showMessage = message => { $('message').textContent = message; $('message').hidden = !message; const loading=message.startsWith('Caricamento'); $('message').classList.toggle('is-loading',loading);viewport.setAttribute('aria-busy',String(loading)); };
const base64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

async function load(file) {
  if (state.decoded.has(file.id)) return state.decoded.get(file.id);
  let bytes = state.buffers.get(file.url);
  if (!bytes) { const response = await fetch('./' + file.url); if (!response.ok) throw new Error('Impossibile caricare il file DICOM.'); bytes = new Uint8Array(await response.arrayBuffer()); }
  const image = parseImage(bytes,window.dicomParser); state.decoded.set(file.id, image); return image;
}
async function inflate(bytes){
  if(typeof DecompressionStream==='undefined')throw Error('Questo browser non supporta la decompressione. Apri il link con una versione aggiornata di Chrome, Edge, Firefox o Safari.');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
function progressFor(chunk,loaded,total){
  if(state.frames[state.frame]?.chunk!==chunk)return;
  const percent=total?Math.min(99,Math.round(loaded/total*100)):null;
  showMessage('Caricamento immagini…'+(percent===null?'':` ${percent}%`));
}
async function fetchImageChunk(url,signal){
  for(let attempt=0;attempt<3;attempt++){
    try{
      const response=await fetch('./'+url,{signal,cache:attempt?'reload':'default'});
      if(response.ok)return response;
      throw Error('Impossibile caricare le immagini. Riprova selezionando la serie.');
    }catch(error){
      if(signal?.aborted||error.name==='AbortError'||attempt===2)throw error;
      await new Promise(resolve=>setTimeout(resolve,350*(attempt+1)));
      if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    }
  }
}
async function getChunk(frame){
  if(state.chunkCache.has(frame.chunk)){const hit=state.chunkCache.get(frame.chunk);state.chunkCache.delete(frame.chunk);state.chunkCache.set(frame.chunk,hit);return hit;}
  if(state.chunkPending.has(frame.chunk))return state.chunkPending.get(frame.chunk);
  const signal=state.controller?.signal;
  const pending=(async()=>{
    const response=await fetchImageChunk(frame.chunk,signal);
    const total=Number(response.headers.get('content-length'))||frame.chunkBytes;const parts=[];let received=0;
    if(response.body){const reader=response.body.getReader();while(true){const {done,value}=await reader.read();if(done)break;parts.push(value);received+=value.length;progressFor(frame.chunk,received,total);}}
    else{const bytes=new Uint8Array(await response.arrayBuffer());parts.push(bytes);received=bytes.length;}
    const packet=new Uint8Array(received);let offset=0;for(const part of parts){packet.set(part,offset);offset+=part.length;}
    const compressed=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.subarray(0,12)},state.cryptoKey,packet.subarray(12));
    const bytes=await inflate(compressed);if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    if(bytes.length!==frame.rawBytes)throw Error('Pacchetto immagini incompleto.');
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
    if(digest!==frame.sha256)throw Error('Verifica integrità immagini fallita.');
    state.chunkCache.set(frame.chunk,bytes);state.cacheBytes+=bytes.length;
    while(state.cacheBytes>64*1024*1024&&state.chunkCache.size>1){const oldest=state.chunkCache.keys().next().value;state.cacheBytes-=state.chunkCache.get(oldest).length;state.chunkCache.delete(oldest);}
    return bytes;
  })();state.chunkPending.set(frame.chunk,pending);
  try{return await pending;}finally{if(state.chunkPending.get(frame.chunk)===pending)state.chunkPending.delete(frame.chunk);}
}
function makeRaster(image, pixels, ww, wc, target=raster, context=rasterCtx) {
  target.width=image.columns; target.height=image.rows;
  const output=context.createImageData(image.columns,image.rows);
  output.data.set(rgbaFor(image,pixels,ww,wc));
  context.putImageData(output,0,0);
}
function patientOrientation(vector) {
  if(!vector || vector.some(v=>!Number.isFinite(v)))return '';
  const labels=vector.map((v,i)=>({v:Math.abs(v),label:i===0?(v>=0?'L':'R'):i===1?(v>=0?'P':'A'):(v>=0?'H':'F')}));
  return labels.filter(x=>x.v>.2).sort((a,b)=>b.v-a.v).map(x=>x.label).join('');
}
function orientations(meta) {
  const o=meta.orientation;
  const right=o?.slice(0,3), bottom=o?.slice(3,6);
  text('orientRight',patientOrientation(right));text('orientLeft',patientOrientation(right?.map(v=>-v)));
  text('orientBottom',patientOrientation(bottom));text('orientTop',patientOrientation(bottom?.map(v=>-v)));
}
function draw() {
  const current=state.current;if(!current)return;
  const rect=viewport.getBoundingClientRect();
  const geometry=displayGeometry({viewWidth:rect.width,viewHeight:rect.height,dpr:window.devicePixelRatio||1,columns:current.image.columns,rows:current.image.rows,spacing:current.meta.spacing,fit:state.fit!==false,zoom:state.zoom,panX:state.panX,panY:state.panY});
  canvas.width=geometry.canvasWidth;canvas.height=geometry.canvasHeight;state.zoom=geometry.scale;
  ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#050709';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.imageSmoothingEnabled=$('interpolation').value==='linear';ctx.imageSmoothingQuality='low';
  ctx.drawImage(raster,geometry.left,geometry.top,geometry.width,geometry.height);
  text('windowInfo',`L ${Math.round(state.wc)}  /  W ${Math.round(state.ww)}`);
  text('zoomInfo',`${state.fit!==false?'Adatta · ':''}Zoom ${Math.round(state.zoom*100)}%`);
  $('fitImage').setAttribute('aria-pressed',String(state.fit!==false));
  $('nativeImage').setAttribute('aria-pressed',String(state.fit===false&&state.zoom===1));
  syncAdjustments();
}
function syncAdjustments() {
  const contrast=Math.max(1,Math.round(state.defaultWW/state.ww*100)),zoom=Math.round(state.zoom*100);
  $('contrastSlider').min=String(Math.min(10,contrast));$('contrastSlider').max=String(Math.max(400,contrast));
  $('zoomSlider').min=String(Math.min(10,zoom));$('zoomSlider').max=String(Math.max(800,zoom));
  $('contrastSlider').value=String(contrast);$('zoomSlider').value=String(zoom);
  text('contrastValue',`${contrast}%`);text('zoomValue',`${zoom}%`);
  $('contrastSlider').disabled=$('zoomSlider').disabled=!state.current;
  $('dicomWindow').setAttribute('aria-pressed',String(!state.windowManual));
}
function refreshPixels(){if(!state.current)return;makeRaster(state.current.image,state.current.pixels,state.ww,state.wc);draw();}
async function renderFrame(index, reset=false) {
  const token=++state.renderToken;
  state.frame=Math.max(0,Math.min(state.frames.length-1,Number.isFinite(index)?Math.round(index):0));
  const ref=state.frames[state.frame];if(!ref)return;
  try{
    let image,localFrame;
    if(ref.chunk){
      if(!state.chunkCache.has(ref.chunk))showMessage('Caricamento immagini…');
      const bytes=await getChunk(ref);image={...ref,bytes,pixel:{dataOffset:ref.offset},count:1};localFrame=0;
    }else{image=await load(ref.file);localFrame=ref.frame;}
    if(token!==state.renderToken)return;
    const meta=infoFor(image,localFrame),pixels=pixelsFor(image,localFrame,meta);
    state.current={image,meta,pixels};
    if(reset||state.needsReset)Object.assign(state,{windowManual:false,zoom:1,fit:true,panX:0,panY:0,needsReset:false});
    Object.assign(state,frameWindow(pixels,meta,image,{ww:state.ww,wc:state.wc,defaultWW:state.defaultWW},state.windowManual));
    showMessage('');refreshPixels();orientations(meta);
    text('frameInfo',`Sezione ${state.frame+1} / ${state.frames.length}`);
    text('positionInfo',meta.position?.length===3 ? `Pos. ${meta.position.map(v=>v.toFixed(1)).join(' / ')} mm` : '');
    text('matrixInfo',`${image.columns} × ${image.rows} · ${image.bits} bit`);
    text('spacingInfo',meta.thickness ? `Spessore ${Number(meta.thickness).toLocaleString('it-IT')} mm` : '');
    $('frameSlider').value=$('frameNumber').value=String(state.frame+1);
    $('prev').disabled=state.frame===0;$('next').disabled=state.frame===state.frames.length-1;
  }catch(error){if(token===state.renderToken&&error.name!=='AbortError'){state.current=null;ctx.clearRect(0,0,canvas.width,canvas.height);showMessage(error.message);stop();syncAdjustments();}}
}
function stop(){if(state.playing)clearInterval(state.playing);state.playing=null;$('play').textContent='▶';$('play').setAttribute('aria-label','Riproduci');$('play').setAttribute('aria-pressed','false');}
async function selectSeries(series){
  stop();state.renderToken++;state.controller?.abort();state.controller=new AbortController();state.chunkPending.clear();
  state.series=series;state.current=null;state.frames=[];state.needsReset=true;syncAdjustments();
  if(series.frames)state.frames=series.frames;
  else for(const file of series.files)for(let frame=0;frame<file.frames;frame++)state.frames.push({file,frame});
  document.querySelectorAll('.series-card').forEach(card=>{const selected=card.dataset.uid===series.uid;card.classList.toggle('selected',selected);card.setAttribute('aria-pressed',String(selected));});
  const study=state.manifest.studies.find(s=>s.uid===series.studyUID);
  text('examName',study?.description||'Esame DICOM');text('examDate',date(study?.date));
  text('seriesTitle',series.description);text('seriesMeta',`${series.modality} · Serie ${series.number}`);
  text('frameTotal',state.frames.length);
  text('frameInfo',`Sezione 1 / ${state.frames.length}`);
  $('frameSlider').value=$('frameNumber').value='1';
  for(const id of ['frameSlider','frameNumber']){$(id).max=String(state.frames.length);$(id).disabled=false;}
  showMessage('Caricamento immagini…');await renderFrame(0,true);
}
async function displayManifest(manifest){
  if(!manifest.series?.length)throw new Error('Non sono state trovate immagini DICOM.');
  state.manifest=manifest;stop();
  text('patientName',manifest.patient.name);text('patientBirth',manifest.patient.birthDate?`Nato il ${date(manifest.patient.birthDate)}`:'');
  text('seriesCount',manifest.series.length);text('studySummary',`${manifest.series.length} ${manifest.series.length===1?'serie disponibile':'serie disponibili'} · ${manifest.series.reduce((n,s)=>n+(s.frames?.length??s.files.reduce((a,f)=>a+f.frames,0)),0)} immagini`);
  const list=$('seriesList');list.replaceChildren();
  for(const series of manifest.series){
    const card=document.createElement('button');card.className='series-card';card.dataset.uid=series.uid;card.setAttribute('aria-pressed','false');
    const thumb=document.createElement('div');thumb.className='thumbnail';
    const title=document.createElement('strong');title.className='series-card-title';title.textContent=series.description;
    const meta=document.createElement('span');meta.className='series-card-meta';
    const modality=document.createElement('span');modality.textContent=series.modality;
    const count=document.createElement('span');count.textContent=`${series.frames?.length??series.files.reduce((n,f)=>n+f.frames,0)} immagini`;meta.append(modality,count);
    card.append(thumb,title,meta);card.addEventListener('click',()=>selectSeries(series));list.append(card);
    if(series.thumbnail){const image=document.createElement('img');image.src=series.thumbnail;image.alt='Prima immagine · '+series.description;image.decoding='async';thumb.append(image);}
    else{const thumbCanvas=document.createElement('canvas');thumb.append(thumbCanvas);load(series.files[0]).then(image=>{const info=infoFor(image,0),pixels=pixelsFor(image,0,info),win=defaultWindow(pixels,info,image);makeRaster(image,pixels,win.ww,win.wc,thumbCanvas,thumbCanvas.getContext('2d'));}).catch(()=>{thumb.textContent='Anteprima non disponibile';});}
  }
  await selectSeries(manifest.series[0]);
}
async function unlock(envelope,key){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(key),'PBKDF2',false,['deriveKey']);
  const derived=await crypto.subtle.deriveKey({name:'PBKDF2',salt:base64(envelope.salt),iterations:envelope.iterations,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['decrypt']);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:base64(envelope.iv)},derived,base64(envelope.ciphertext));
  const decoded=envelope.compression==='gzip'?await inflate(plain):new Uint8Array(plain);
  const bundle=JSON.parse(new TextDecoder().decode(decoded));state.cryptoKey=derived;
  state.buffers=new Map(Object.entries(bundle.files||{}).map(([url,value])=>[url,base64(value)]));
  $('unlockDialog').close();await displayManifest(bundle.manifest||bundle);
}
document.querySelectorAll('[data-tool]').forEach(button=>button.addEventListener('click',()=>{
  state.tool=button.dataset.tool;viewport.className='viewport '+state.tool;
  $('adjustments').hidden=state.tool==='pan';
  $('contrastControl').hidden=state.tool!=='window';$('zoomControl').hidden=state.tool!=='zoom';
  document.querySelectorAll('[data-tool]').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});
}));
$('reset').addEventListener('click',()=>renderFrame(state.frame,true));
$('fitImage').addEventListener('click',()=>{state.fit=true;state.panX=state.panY=0;draw();});
$('nativeImage').addEventListener('click',()=>{state.fit=false;state.zoom=1;state.panX=state.panY=0;draw();});
$('interpolation').addEventListener('change',draw);
$('dicomWindow').addEventListener('click',()=>{if(!state.current)return;state.windowManual=false;Object.assign(state,frameWindow(state.current.pixels,state.current.meta,state.current.image));refreshPixels();});
$('prev').addEventListener('click',()=>{stop();renderFrame(state.frame-1);});$('next').addEventListener('click',()=>{stop();renderFrame(state.frame+1);});
$('frameSlider').addEventListener('input',event=>{stop();renderFrame(Number(event.target.value)-1);});
$('frameNumber').addEventListener('change',event=>{stop();renderFrame(Number(event.target.value)-1);});
$('play').addEventListener('click',()=>{if(state.playing){stop();return;}if(!state.current)return;$('play').textContent='Ⅱ';$('play').setAttribute('aria-label','Pausa');$('play').setAttribute('aria-pressed','true');state.playing=setInterval(()=>renderFrame((state.frame+1)%state.frames.length),180);});
$('fullscreen').addEventListener('click',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{showMessage('Schermo intero non disponibile in questa finestra.');setTimeout(()=>showMessage(''),1800);}});
$('contrastSlider').addEventListener('input',event=>{if(!state.current)return;state.windowManual=true;state.ww=Math.max(1,state.defaultWW*100/Number(event.target.value));refreshPixels();});
$('zoomSlider').addEventListener('input',event=>{if(!state.current)return;state.fit=false;state.zoom=Number(event.target.value)/100;draw();});
viewport.addEventListener('wheel',event=>{event.preventDefault();if(!state.current)return;if(event.ctrlKey){state.fit=false;state.zoom=Math.max(.1,Math.min(16,state.zoom*Math.exp(-event.deltaY*.002)));draw();}else{stop();renderFrame(state.frame+Math.sign(event.deltaY));}},{passive:false});
viewport.addEventListener('pointerdown',event=>{if(!state.current||event.button!==0)return;viewport.focus({preventScroll:true});viewport.setPointerCapture(event.pointerId);state.drag={x:event.clientX,y:event.clientY,ww:state.ww,wc:state.wc,zoom:state.zoom,panX:state.panX,panY:state.panY};});
viewport.addEventListener('pointermove',event=>{if(!state.drag)return;const d=state.drag,dx=event.clientX-d.x,dy=event.clientY-d.y;
  if(state.tool==='window'){state.windowManual=true;state.ww=Math.max(1,d.ww+dx*Math.max(1,d.ww/300));state.wc=d.wc+dy*Math.max(1,d.ww/300);refreshPixels();}
  else if(state.tool==='zoom'){state.fit=false;state.zoom=Math.max(.1,Math.min(16,d.zoom*Math.exp(-dy*.008)));draw();}
  else{state.panX=d.panX+dx;state.panY=d.panY+dy;draw();}
});
viewport.addEventListener('pointerup',()=>state.drag=null);viewport.addEventListener('pointercancel',()=>state.drag=null);
viewport.addEventListener('dblclick',()=>renderFrame(state.frame,true));
document.addEventListener('keydown',event=>{
  if(['INPUT','TEXTAREA'].includes(event.target.tagName)||$('unlockDialog').open)return;
  if(!state.current)return;
  if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Home','End',' '].includes(event.key))event.preventDefault();
  if(['ArrowRight','ArrowDown'].includes(event.key)){stop();renderFrame(state.frame+1);}
  if(['ArrowLeft','ArrowUp'].includes(event.key)){stop();renderFrame(state.frame-1);}
  if(event.key==='Home')renderFrame(0);if(event.key==='End')renderFrame(state.frames.length-1);
  if(event.key===' ')$('play').click();if(event.key.toLowerCase()==='r')$('reset').click();
});
new ResizeObserver(draw).observe(viewport);
async function start(){
  try{
    const encrypted=await fetch('./study.enc.json',{cache:'no-store'});
    if(encrypted.ok){
      const envelope=await encrypted.json();$('unlockDialog').showModal();
      $('unlockDialog').addEventListener('cancel',e=>e.preventDefault());
      $('unlockForm').addEventListener('submit',async event=>{event.preventDefault();$('unlockButton').disabled=true;text('unlockError','');try{await unlock(envelope,$('accessKey').value.trim());$('accessKey').value='';}catch{text('unlockError','Chiave non valida oppure file non integro.');}finally{$('unlockButton').disabled=false;}});
      const key=new URLSearchParams(location.hash.slice(1)).get('key');
      if(key){history.replaceState(null,'',location.pathname+location.search);try{await unlock(envelope,key);}catch{text('unlockError','Il link non contiene una chiave valida.');}}
      return;
    }
    const response=await fetch('./data/manifest.json');if(!response.ok)throw new Error('Esame non disponibile. Contatta chi ti ha inviato il link.');await displayManifest(await response.json());
  }catch(error){text('examName','Nessun esame aperto');showMessage(error.message);}
}
start();
