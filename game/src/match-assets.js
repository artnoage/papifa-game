// Turns downloaded files into three.js objects. Every call returns its own copy, so each user may change or free it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fetchFile, kitFile } from './preload.js';

export async function loadGLB(url) {
  const blob = await fetchFile(url);
  if (!blob) return null;
  try {
    return await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
  } catch (error) {
    console.warn('Model could not be read:', url, error);
    return null;
  }
}

// A priest's robe in one of the two kits. An ImageBitmap is decoded here, not on the frame that first draws it.
export async function loadKit(id, kit) {
  const url = kitFile(id, kit), blob = await fetchFile(url);
  if (!blob) return null;
  let map;
  try {
    map = new THREE.Texture(await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
  } catch {
    map = await new THREE.TextureLoader().loadAsync(url).catch(() => null);
    if (!map) return null;
  }
  map.name = url.split('/').pop();
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.needsUpdate = true;
  return map;
}
