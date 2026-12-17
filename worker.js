/* Lipi v2 pixel worker: quality check, page split + perspective, enhancement.
   Heavy loops run here so the tablet's UI stays smooth. */
import {quality, warp, quadToPx, quadSize, enhance, lightingStats, boxToPage, tileBoxes, normDeg} from './imaging.js';

const SRC_CAP = 3600, PAGE_CAP = 3200;

async function decode(blob){
  try { return await createImageBitmap(blob, {imageOrientation: 'from-image'}); }
  catch (e) { return await createImageBitmap(blob); }
}
function draw(bmp, deg, cap){
  deg = normDeg(deg);
  const s = Math.min(1, cap / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const sw = deg % 180 ? h : w, sh = deg % 180 ? w : h;
  const c = new OffscreenCanvas(sw, sh), x = c.getContext('2d', {willReadFrequently: true});
  x.imageSmoothingQuality = 'high';
  x.translate(sw / 2, sh / 2); x.rotate(deg * Math.PI / 180); x.drawImage(bmp, -w / 2, -h / 2, w, h);
  return x.getImageData(0, 0, sw, sh);
}
async function toBlob(img, q = 0.92){
  const c = new OffscreenCanvas(img.width, img.height); c.getContext('2d').putImageData(img, 0, 0);
  return c.convertToBlob({type: 'image/jpeg', quality: q});
}

const ops = {
  async quality({blob}){
    const bmp = await decode(blob);
    const r = quality(draw(bmp, 0, 1000));
    return {...r, w: bmp.width, h: bmp.height};
  },
  /* pages: [{quad, columns}] in normalised coords of the photo rotated by `rot`. */
  async pages({blob, rot, pages, mode: mode0, kind}){
    const bmp = await decode(blob), src = draw(bmp, rot, SRC_CAP), out = [];
    for (const pg of pages) {
      const qp = quadToPx(pg.quad, src.width, src.height), [W, H] = quadSize(qp, PAGE_CAP);
      const img = warp(src, qp, W, H);
      let enhanced = false, light = null;
      const mode = pg.mode || mode0 || 'auto';
      if (mode === 'always') enhanced = true;
      else if (mode === 'auto' && !/^(slide|screenshot)/.test(kind || '')) { light = lightingStats(img); enhanced = !light.even; }
      if (enhanced) enhance(img);
      const cols = (pg.columns || []).map(b => boxToPage(b, qp, src.width, src.height, W, H)).filter(Boolean);
      out.push({blob: await toBlob(img), w: W, h: H, enhanced, light, tiles: tileBoxes(cols, pg.dense)});
    }
    return out;
  }
};

self.onmessage = async ({data}) => {
  const {id, op, args} = data;
  try { postMessage({id, ok: true, out: await ops[op](args)}); }
  catch (e) { postMessage({id, ok: false, err: String(e?.message || e)}); }
};
