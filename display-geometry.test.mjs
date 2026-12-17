import test from 'node:test';
import assert from 'node:assert/strict';
import {displayGeometry} from './display-geometry.js';
const base={viewWidth:1000,viewHeight:800,columns:160,rows:160,spacing:[1,1]};
test('native scale maps original pixels to physical screen pixels at every device ratio',()=>{
  for(const dpr of [1,1.25,2,3,4]){
    const g=displayGeometry({...base,dpr,fit:false,zoom:1});
    assert.equal(g.width,160);assert.equal(g.height,160);assert.equal(g.canvasWidth,Math.round(1000*dpr));
    assert.equal(g.left,Math.round(g.left));assert.equal(g.top,Math.round(g.top));
  }
});
test('fit scale reports actual magnification rather than an artificial 100 percent',()=>{
  const g=displayGeometry({...base,dpr:2});
  assert.equal(g.scale,8.8);assert.equal(g.width,1408);assert.equal(g.height,1408);
});
test('DICOM spacing and zoom are preserved when fitting or inspecting original pixels',()=>{
  const g=displayGeometry({...base,dpr:2,fit:false,zoom:2,spacing:[2,1],panX:10,panY:-5});
  assert.equal(g.width,320);assert.equal(g.height,640);assert.equal(g.left,860);assert.equal(g.top,470);
});
