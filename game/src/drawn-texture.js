import * as THREE from 'three';

// A texture from a finished drawing on a 2D canvas. The pixels move into the page's own memory: when the browser's
// graphics process dies, canvases come back blank (also those drawn in main memory), and a pitch made from one is black.
// Draw with { willReadFrequently: true }, so that taking the pixels out is a plain copy.
export function drawnTexture(ctx) {
  const map = new THREE.Texture(ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height));
  map.needsUpdate = true;
  return map;
}
