export function displayGeometry({viewWidth,viewHeight,dpr=1,columns,rows,spacing,fit=true,zoom=1,panX=0,panY=0}){
  const ratio=Number.isFinite(dpr)&&dpr>0?dpr:1;
  const canvasWidth=Math.max(1,Math.round(viewWidth*ratio)),canvasHeight=Math.max(1,Math.round(viewHeight*ratio));
  const aspect=spacing?.length===2&&spacing[0]>0&&spacing[1]>0?spacing[0]/spacing[1]:1;
  const fitScale=Math.min(Math.max(1,canvasWidth-96*ratio)/columns,Math.max(1,canvasHeight-96*ratio)/(rows*aspect));
  const scale=fit?fitScale:zoom;
  const width=columns*scale,height=rows*aspect*scale;
  // Align native pixels with physical screen pixels; no fractional offset at 1:1.
  return{canvasWidth,canvasHeight,scale,width,height,left:Math.round((canvasWidth-width)/2+panX*ratio),top:Math.round((canvasHeight-height)/2+panY*ratio)};
}
