import test from 'node:test';
import assert from 'node:assert/strict';
import {pixelsFor,rgbaFor,defaultWindow,frameWindow,infoFor} from './pixel-codec.js';

const meta={slope:1,intercept:0};
test('scanner window follows each frame, retaining manual adjustments only when requested',()=>{
  const first=frameWindow([], {ww:61,wc:23},{});
  const middle=frameWindow([], {ww:826,wc:395},{},first,false);
  assert.deepEqual(middle,{ww:826,wc:395,defaultWW:826});
  const manual={ww:900,wc:400,defaultWW:826};
  assert.deepEqual(frameWindow([],{ww:56,wc:22},{},manual,true),manual);
  assert.deepEqual(frameWindow([],{ww:56,wc:22},{},manual,false),{ww:56,wc:22,defaultWW:56});
});
test('12-bit signed pixel values and rescale remain correct',()=>{
  const bytes=new Uint8Array([0xff,0x0f,0x00,0x08,0xff,0x07]);
  const image={rows:1,columns:3,samples:1,bits:16,stored:12,high:11,signed:true,bytes,pixel:{dataOffset:0},littleEndian:true};
  assert.deepEqual([...pixelsFor(image,0,{slope:2,intercept:10})],[8,-4086,4104]);
});
test('planar RGB is converted to interleaved pixels without dropping channels',()=>{
  const image={rows:1,columns:2,samples:3,bits:8,stored:8,high:7,planar:1,photo:'RGB',bytes:new Uint8Array([255,0,0,255,0,0]),pixel:{dataOffset:0}};
  const pixels=pixelsFor(image,0,meta);
  assert.deepEqual([...pixels],[255,0,0,0,255,0]);
  const win=defaultWindow(pixels,meta,image);
  assert.deepEqual([...rgbaFor(image,pixels,win.ww,win.wc)],[255,0,0,255,0,255,0,255]);
});
test('big-endian 16-bit pixel input is read with the correct byte order',()=>{
  const image={rows:1,columns:2,samples:1,bits:16,stored:16,high:15,littleEndian:false,bytes:new Uint8Array([0x12,0x34,0xab,0xcd]),pixel:{dataOffset:0}};
  assert.deepEqual([...pixelsFor(image,0,meta)],[0x1234,0xabcd]);
});
test('packed frame offsets select the correct image within a chunk',()=>{
  const image={rows:1,columns:2,samples:1,bits:8,stored:8,high:7,bytes:new Uint8Array([1,2,70,80]),pixel:{dataOffset:2},meta};
  assert.deepEqual([...pixelsFor(image,0,infoFor(image,0))],[70,80]);
});
test('MONOCHROME1 inversion and DICOM window limits are retained',()=>{
  const pixels=new Float32Array([0,127.5,255]);const image={rows:1,columns:3,samples:1,inverse:true};
  assert.deepEqual([...rgbaFor(image,pixels,256,128)],[255,255,255,255,128,128,128,255,0,0,0,255]);
});
