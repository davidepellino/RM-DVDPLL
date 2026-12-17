export function number(ds,tag,fallback){const raw=ds?.string(tag)?.split('\\')[0];const value=Number(raw);return raw!==undefined&&raw!==''&&Number.isFinite(value)?value:fallback;}
const child=(ds,tag)=>ds?.elements[tag]?.items?.[0]?.dataSet;
export function parseImage(bytes,parser){
  const ds=parser.parseDicom(bytes,{untilTag:'x7fe00010'}),syntax=ds.string('x00020010');
  const bits=ds.uint16('x00280100'),samples=ds.uint16('x00280002'),photo=ds.string('x00280004');
  const rows=ds.uint16('x00280010'),columns=ds.uint16('x00280011'),count=number(ds,'x00280008',1),pixel=ds.elements.x7fe00010;
  if(!['1.2.840.10008.1.2','1.2.840.10008.1.2.1','1.2.840.10008.1.2.2'].includes(syntax)||![8,16].includes(bits)||![1,3].includes(samples)||!['MONOCHROME1','MONOCHROME2','RGB','YBR_FULL'].includes(photo))throw Error(`Codifica non supportata: ${syntax}, ${photo}, ${bits} bit`);
  if(!pixel||pixel.hadUndefinedLength||pixel.length<rows*columns*count*samples*bits/8)throw Error('Pixel mancanti o incompleti');
  return{ds,bytes,rows,columns,count,bits,samples,pixel,signed:ds.uint16('x00280103')===1,inverse:photo==='MONOCHROME1',photo,planar:ds.uint16('x00280006')||0,stored:ds.uint16('x00280101')||bits,high:ds.uint16('x00280102')??bits-1,littleEndian:syntax!=='1.2.840.10008.1.2.2'};
}
export function infoFor(image,frame){
  if(image.meta)return image.meta;
  const ds=image.ds,per=ds.elements.x52009230?.items?.[frame]?.dataSet,shared=child(ds,'x52009229');
  const lookup=(sequence,tag)=>child(per,sequence)?.string(tag)??child(shared,sequence)?.string(tag)??ds.string(tag);
  const array=(seq,tag)=>lookup(seq,tag)?.split('\\').map(Number);
  const slope=Number(lookup('x00289145','x00281053')??1),intercept=Number(lookup('x00289145','x00281052')??0);
  const voi=child(per,'x00289132')??child(shared,'x00289132')??ds;
  return{slope,intercept,orientation:array('x00209116','x00200037'),spacing:array('x00289110','x00280030'),thickness:lookup('x00289110','x00180050'),position:array('x00209113','x00200032'),ww:number(voi,'x00281051',NaN),wc:number(voi,'x00281050',NaN)};
}
export function pixelsFor(image,frame,meta){
  const count=image.rows*image.columns,samples=image.samples||1,total=count*samples;
  const offset=image.pixel.dataOffset+frame*total*image.bits/8;
  const view=new DataView(image.bytes.buffer,image.bytes.byteOffset+offset,total*image.bits/8),pixels=new Float32Array(total);
  const stored=image.stored||image.bits,high=image.high??stored-1,shift=high+1-stored,mask=2**stored-1,sign=2**(stored-1);
  for(let i=0;i<total;i++){
    const source=samples===3&&image.planar?Math.floor(i/3)+(i%3)*count:i;
    let value=image.bits===8?view.getUint8(source):view.getUint16(source*2,image.littleEndian!==false);
    value=(value>>>shift)&mask;if(image.signed&&value>=sign)value-=2**stored;
    pixels[i]=samples===1?value*meta.slope+meta.intercept:value;
  }
  if(image.photo==='YBR_FULL')for(let i=0;i<total;i+=3){const y=pixels[i],cb=pixels[i+1]-128,cr=pixels[i+2]-128;pixels[i]=y+1.402*cr;pixels[i+1]=y-.344136*cb-.714136*cr;pixels[i+2]=y+1.772*cb;}
  return pixels;
}
export function defaultWindow(pixels,meta,image){
  if(image?.samples===3)return{ww:2**(image.stored||image.bits),wc:2**(image.stored||image.bits)/2};
  if(Number.isFinite(meta.ww)&&meta.ww>=1&&Number.isFinite(meta.wc))return{ww:meta.ww,wc:meta.wc};
  let min=Infinity,max=-Infinity;for(const p of pixels){min=Math.min(min,p);max=Math.max(max,p);}return{ww:Math.max(1,max-min),wc:(max+min)/2};
}
export function frameWindow(pixels,meta,image,previous,manual=false){
  if(manual)return previous;
  const win=defaultWindow(pixels,meta,image);return{...win,defaultWW:win.ww};
}
export function rgbaFor(image,pixels,ww,wc){
  const count=image.rows*image.columns,rgba=new Uint8ClampedArray(count*4),samples=image.samples||1;
  const low=wc-.5-(ww-1)/2,high=wc-.5+(ww-1)/2;
  const map=p=>{let v=ww<=1?(p>wc-.5?255:0):p<=low?0:p>high?255:((p-(wc-.5))/(ww-1)+.5)*255;return image.inverse?255-v:v;};
  for(let i=0;i<count;i++){const p=i*4;rgba[p]=map(pixels[i*samples]);rgba[p+1]=samples===1?rgba[p]:map(pixels[i*samples+1]);rgba[p+2]=samples===1?rgba[p]:map(pixels[i*samples+2]);rgba[p+3]=255;}return rgba;
}
