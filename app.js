const $ = id => document.getElementById(id);
const viewport = $('viewport'), canvas = $('imageCanvas'), ctx = canvas.getContext('2d');
const raster = document.createElement('canvas'), rasterCtx = raster.getContext('2d');
const state = { manifest: null, buffers: new Map(), decoded: new Map(), series: null, frames: [], frame: 0, zoom: 1, panX: 0, panY: 0, tool: 'window', ww: 1, wc: 0, defaultWW: 1, playing: null, drag: null, renderToken: 0 };
const date = value => /^\d{8}$/.test(value || '') ? `${value.slice(6,8)}/${value.slice(4,6)}/${value.slice(0,4)}` : '—';
const number = (ds, tag, fallback) => { const raw = ds.string(tag)?.split('\\')[0]; const value = Number(raw); return raw !== undefined && raw !== '' && Number.isFinite(value) ? value : fallback; };
const text = (id, value) => { $(id).textContent = value; };
const showMessage = message => { $('message').textContent = message; $('message').hidden = !message; };
const base64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

function parse(bytes) {
  const ds = window.dicomParser.parseDicom(bytes);
  const syntax = ds.string('x00020010');
  const bits = ds.uint16('x00280100'), samples = ds.uint16('x00280002');
  if (!['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'].includes(syntax) || ![8,16].includes(bits) || samples !== 1) throw new Error('Questa serie usa una codifica DICOM non ancora supportata. Le altre serie restano disponibili.');
  const rows = ds.uint16('x00280010'), columns = ds.uint16('x00280011'), count = number(ds, 'x00280008', 1);
  const pixel = ds.elements.x7fe00010;
  if (!pixel || pixel.encapsulatedPixelData || pixel.length < rows * columns * count * bits / 8) throw new Error('Dati immagine mancanti o incompleti.');
  return { ds, bytes, rows, columns, count, bits, signed: ds.uint16('x00280103') === 1, pixel, inverse: ds.string('x00280004') === 'MONOCHROME1' };
}
function child(ds, tag) { return ds?.elements[tag]?.items?.[0]?.dataSet; }
function infoFor(image, frame) {
  const ds = image.ds;
  const per = ds.elements.x52009230?.items?.[frame]?.dataSet;
  const shared = child(ds, 'x52009229');
  const lookup = (sequence, tag) => child(per, sequence)?.string(tag) ?? child(shared, sequence)?.string(tag) ?? ds.string(tag);
  const rescale = tag => { const value = Number(lookup('x00289145', tag)); return Number.isFinite(value) ? value : undefined; };
  const slope = rescale('x00281053') ?? 1, intercept = rescale('x00281052') ?? 0;
  const rawOrientation = lookup('x00209116','x00200037');
  const orientation = rawOrientation?.split('\\').map(Number);
  const spacing = lookup('x00289110','x00280030')?.split('\\').map(Number);
  const thickness = lookup('x00289110','x00180050');
  const position = lookup('x00209113','x00200032')?.split('\\').map(Number);
  const voi = child(per, 'x00289132') ?? child(shared, 'x00289132') ?? ds;
  return { slope, intercept, orientation, spacing, thickness, position, ww: number(voi,'x00281051',NaN), wc: number(voi,'x00281050',NaN) };
}
function pixelsFor(image, frame, meta) {
  const count = image.rows * image.columns, offset = image.pixel.dataOffset + frame * count * image.bits / 8;
  const view = new DataView(image.bytes.buffer, image.bytes.byteOffset + offset, count * image.bits / 8);
  const pixels = new Float32Array(count);
  const stored = image.ds.uint16('x00280101') || image.bits;
  const high = image.ds.uint16('x00280102') ?? stored - 1;
  const shift = high + 1 - stored, mask = 2 ** stored - 1, sign = 2 ** (stored - 1);
  for (let i=0;i<count;i++) {
    let value = image.bits === 8 ? view.getUint8(i) : view.getUint16(i*2,true);
    value = (value >>> shift) & mask;
    if (image.signed && value >= sign) value -= 2 ** stored;
    pixels[i] = value * meta.slope + meta.intercept;
  }
  return pixels;
}
async function load(file) {
  if (state.decoded.has(file.id)) return state.decoded.get(file.id);
  let bytes = state.buffers.get(file.url);
  if (!bytes) { const response = await fetch('./' + file.url); if (!response.ok) throw new Error('Impossibile caricare il file DICOM.'); bytes = new Uint8Array(await response.arrayBuffer()); }
  const image = parse(bytes); state.decoded.set(file.id, image); return image;
}
function defaultWindow(pixels, meta) {
  if (Number.isFinite(meta.ww) && meta.ww >= 1 && Number.isFinite(meta.wc)) return { ww: meta.ww, wc: meta.wc };
  let min=Infinity, max=-Infinity;
  for (const p of pixels) { min=Math.min(min,p); max=Math.max(max,p); }
  return { ww: Math.max(1,max-min), wc:(max+min)/2 };
}
function makeRaster(image, pixels, ww, wc, target=raster, context=rasterCtx) {
  target.width=image.columns; target.height=image.rows;
  const output=context.createImageData(image.columns,image.rows);
  const low=wc-.5-(ww-1)/2, high=wc-.5+(ww-1)/2;
  for(let i=0;i<pixels.length;i++) {
    let v=ww<=1 ? (pixels[i]>wc-.5?255:0) : pixels[i]<=low?0:pixels[i]>high?255:((pixels[i]-(wc-.5))/(ww-1)+.5)*255;
    if(image.inverse)v=255-v;
    const p=i*4;output.data[p]=output.data[p+1]=output.data[p+2]=v;output.data[p+3]=255;
  }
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
  const rect=viewport.getBoundingClientRect(),dpr=Math.min(window.devicePixelRatio||1,2);
  canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#050709';ctx.fillRect(0,0,rect.width,rect.height);
  const spacing=current.meta.spacing;
  const aspect=spacing?.length===2 && spacing[0]>0 && spacing[1]>0 ? spacing[0]/spacing[1] : 1;
  const imageHeight=current.image.rows*aspect;
  const fit=Math.min(Math.max(1,rect.width-96)/current.image.columns,Math.max(1,rect.height-96)/imageHeight);
  const width=current.image.columns*fit*state.zoom,height=imageHeight*fit*state.zoom;
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(raster,(rect.width-width)/2+state.panX,(rect.height-height)/2+state.panY,width,height);
  text('windowInfo',`L ${Math.round(state.wc)}  /  W ${Math.round(state.ww)}`);
  text('zoomInfo',`Zoom ${Math.round(state.zoom*100)}%`);
  syncAdjustments();
}
function syncAdjustments() {
  const contrast=Math.max(1,Math.round(state.defaultWW/state.ww*100)),zoom=Math.round(state.zoom*100);
  $('contrastSlider').min=String(Math.min(10,contrast));$('contrastSlider').max=String(Math.max(400,contrast));
  $('zoomSlider').max=String(Math.max(400,zoom));
  $('contrastSlider').value=String(contrast);$('zoomSlider').value=String(zoom);
  text('contrastValue',`${contrast}%`);text('zoomValue',`${zoom}%`);
  $('contrastSlider').disabled=$('zoomSlider').disabled=!state.current;
}
function refreshPixels(){if(!state.current)return;makeRaster(state.current.image,state.current.pixels,state.ww,state.wc);draw();}
async function renderFrame(index, reset=false) {
  const token=++state.renderToken;
  state.frame=Math.max(0,Math.min(state.frames.length-1,Number.isFinite(index)?Math.round(index):0));
  const ref=state.frames[state.frame];if(!ref)return;
  try{
    const image=await load(ref.file);if(token!==state.renderToken)return;
    const meta=infoFor(image,ref.frame),pixels=pixelsFor(image,ref.frame,meta);
    state.current={image,meta,pixels};
    if(reset){const win=defaultWindow(pixels,meta);Object.assign(state,win,{defaultWW:win.ww,zoom:1,panX:0,panY:0});}
    showMessage('');refreshPixels();orientations(meta);
    text('frameInfo',`Sezione ${state.frame+1} / ${state.frames.length}`);
    text('positionInfo',meta.position?.length===3 ? `Pos. ${meta.position.map(v=>v.toFixed(1)).join(' / ')} mm` : '');
    text('matrixInfo',`${image.columns} × ${image.rows} · ${image.bits} bit`);
    text('spacingInfo',meta.thickness ? `Spessore ${Number(meta.thickness).toLocaleString('it-IT')} mm` : '');
    $('frameSlider').value=$('frameNumber').value=String(state.frame+1);
    $('prev').disabled=state.frame===0;$('next').disabled=state.frame===state.frames.length-1;
  }catch(error){if(token===state.renderToken){state.current=null;ctx.clearRect(0,0,canvas.width,canvas.height);showMessage(error.message);stop();}}
}
function stop(){if(state.playing)clearInterval(state.playing);state.playing=null;$('play').textContent='▶';$('play').setAttribute('aria-label','Riproduci');$('play').setAttribute('aria-pressed','false');}
async function selectSeries(series){
  stop();state.series=series;state.current=null;state.frames=[];
  for(const file of series.files)for(let frame=0;frame<file.frames;frame++)state.frames.push({file,frame});
  document.querySelectorAll('.series-card').forEach(card=>{const selected=card.dataset.uid===series.uid;card.classList.toggle('selected',selected);card.setAttribute('aria-pressed',String(selected));});
  const study=state.manifest.studies.find(s=>s.uid===series.studyUID);
  text('examName',study?.description||'Esame DICOM');text('examDate',date(study?.date));
  text('seriesTitle',series.description);text('seriesMeta',`${series.modality} · Serie ${series.number}`);
  text('frameTotal',state.frames.length);
  for(const id of ['frameSlider','frameNumber']){$(id).max=String(state.frames.length);$(id).disabled=false;}
  showMessage('Apertura serie…');await renderFrame(Math.floor(state.frames.length/2),true);
}
async function displayManifest(manifest){
  if(!manifest.series?.length)throw new Error('Non sono state trovate immagini DICOM.');
  state.manifest=manifest;stop();
  text('patientName',manifest.patient.name);text('patientBirth',manifest.patient.birthDate?`Nato il ${date(manifest.patient.birthDate)}`:'');
  text('seriesCount',manifest.series.length);text('studySummary',`${manifest.series.length} ${manifest.series.length===1?'serie disponibile':'serie disponibili'} · ${manifest.series.reduce((n,s)=>n+s.files.reduce((a,f)=>a+f.frames,0),0)} immagini`);
  const list=$('seriesList');list.replaceChildren();
  for(const series of manifest.series){
    const card=document.createElement('button');card.className='series-card';card.dataset.uid=series.uid;card.setAttribute('aria-pressed','false');
    const thumb=document.createElement('div');thumb.className='thumbnail';const thumbCanvas=document.createElement('canvas');thumb.append(thumbCanvas);
    const title=document.createElement('strong');title.className='series-card-title';title.textContent=series.description;
    const meta=document.createElement('span');meta.className='series-card-meta';
    const modality=document.createElement('span');modality.textContent=series.modality;
    const count=document.createElement('span');count.textContent=`${series.files.reduce((n,f)=>n+f.frames,0)} immagini`;meta.append(modality,count);
    card.append(thumb,title,meta);card.addEventListener('click',()=>selectSeries(series));list.append(card);
    load(series.files[0]).then(image=>{const frame=Math.floor(image.count/2),info=infoFor(image,frame),pixels=pixelsFor(image,frame,info),win=defaultWindow(pixels,info);makeRaster(image,pixels,win.ww,win.wc,thumbCanvas,thumbCanvas.getContext('2d'));}).catch(()=>{thumb.textContent='Anteprima non disponibile';});
  }
  await selectSeries(manifest.series[0]);
}
async function unlock(envelope,key){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(key),'PBKDF2',false,['deriveKey']);
  const derived=await crypto.subtle.deriveKey({name:'PBKDF2',salt:base64(envelope.salt),iterations:envelope.iterations,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['decrypt']);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:base64(envelope.iv)},derived,base64(envelope.ciphertext));
  const bundle=JSON.parse(new TextDecoder().decode(plain));state.buffers=new Map(Object.entries(bundle.files).map(([url,value])=>[url,base64(value)]));
  await displayManifest(bundle.manifest);$('unlockDialog').close();
}
document.querySelectorAll('[data-tool]').forEach(button=>button.addEventListener('click',()=>{
  state.tool=button.dataset.tool;viewport.className='viewport '+state.tool;
  $('adjustments').hidden=state.tool==='pan';
  $('contrastControl').hidden=state.tool!=='window';$('zoomControl').hidden=state.tool!=='zoom';
  document.querySelectorAll('[data-tool]').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});
}));
$('reset').addEventListener('click',()=>renderFrame(state.frame,true));
$('prev').addEventListener('click',()=>{stop();renderFrame(state.frame-1);});$('next').addEventListener('click',()=>{stop();renderFrame(state.frame+1);});
$('frameSlider').addEventListener('input',event=>{stop();renderFrame(Number(event.target.value)-1);});
$('frameNumber').addEventListener('change',event=>{stop();renderFrame(Number(event.target.value)-1);});
$('play').addEventListener('click',()=>{if(state.playing){stop();return;}if(!state.current)return;$('play').textContent='Ⅱ';$('play').setAttribute('aria-label','Pausa');$('play').setAttribute('aria-pressed','true');state.playing=setInterval(()=>renderFrame((state.frame+1)%state.frames.length),180);});
$('fullscreen').addEventListener('click',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{showMessage('Schermo intero non disponibile in questa finestra.');setTimeout(()=>showMessage(''),1800);}});
$('contrastSlider').addEventListener('input',event=>{if(!state.current)return;state.ww=Math.max(1,state.defaultWW*100/Number(event.target.value));refreshPixels();});
$('zoomSlider').addEventListener('input',event=>{if(!state.current)return;state.zoom=Number(event.target.value)/100;draw();});
viewport.addEventListener('wheel',event=>{event.preventDefault();if(!state.current)return;if(event.ctrlKey){state.zoom=Math.max(.2,Math.min(12,state.zoom*Math.exp(-event.deltaY*.002)));draw();}else{stop();renderFrame(state.frame+Math.sign(event.deltaY));}},{passive:false});
viewport.addEventListener('pointerdown',event=>{if(!state.current||event.button!==0)return;viewport.focus({preventScroll:true});viewport.setPointerCapture(event.pointerId);state.drag={x:event.clientX,y:event.clientY,ww:state.ww,wc:state.wc,zoom:state.zoom,panX:state.panX,panY:state.panY};});
viewport.addEventListener('pointermove',event=>{if(!state.drag)return;const d=state.drag,dx=event.clientX-d.x,dy=event.clientY-d.y;
  if(state.tool==='window'){state.ww=Math.max(1,d.ww+dx*Math.max(1,d.ww/300));state.wc=d.wc+dy*Math.max(1,d.ww/300);refreshPixels();}
  else if(state.tool==='zoom'){state.zoom=Math.max(.2,Math.min(12,d.zoom*Math.exp(-dy*.008)));draw();}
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
