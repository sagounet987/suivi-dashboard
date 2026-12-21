// Fabrique l'icône du logiciel à partir d'un émoticône :
//   node outils/icone.js 📒
// Produit web/icone.ico (barre des tâches, zone de notification, onglet) et web/icone.png.
// Il faut ensuite refaire rsrc_windows_amd64.syso (icône du fichier .exe) :
//   go run github.com/akavel/rsrc@v0.10.2 -ico web/icone.ico -arch amd64 -o rsrc_windows_amd64.syso
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const emoji = process.argv[2] || '📒';
const TAILLES = [16, 20, 24, 32, 40, 48, 64, 256];

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const images = await p.evaluate(async ({ emoji, TAILLES }) => {
    await document.fonts.ready;
    const G = 512, grand = document.createElement('canvas'); grand.width = grand.height = G;
    const g = grand.getContext('2d');
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = `${G * 0.8}px "Noto Color Emoji","Segoe UI Emoji","Apple Color Emoji",sans-serif`;
    // centrage sur la boîte réelle du dessin
    const m = g.measureText(emoji), h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    g.drawImage(new OffscreenCanvas(1, 1), 0, 0);
    g.fillText(emoji, G / 2 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, G / 2 + h / 2 - m.actualBoundingBoxDescent);
    const out = [];
    for (const t of TAILLES) {
      // réduction par étapes (moitié par moitié) pour garder un dessin net
      let src = grand, w = G;
      while (w / 2 >= t) { const c = document.createElement('canvas'); c.width = c.height = w / 2; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, w / 2, w / 2); src = c; w /= 2; }
      const c = document.createElement('canvas'); c.width = c.height = t; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, t, t);
      out.push({ t, rgba: Array.from(x.getImageData(0, 0, t, t).data), png: c.toDataURL('image/png').split(',')[1] });
    }
    return out;
  }, { emoji, TAILLES });
  await b.close();

  // Fichier .ico : images BMP 32 bits (les plus compatibles), PNG pour le 256
  const entrees = images.map(({ t, rgba, png }) => {
    if (t >= 256) return { t, data: Buffer.from(png, 'base64') };
    const tete = Buffer.alloc(40);
    tete.writeUInt32LE(40, 0); tete.writeInt32LE(t, 4); tete.writeInt32LE(t * 2, 8); tete.writeUInt16LE(1, 12); tete.writeUInt16LE(32, 14);
    const px = Buffer.alloc(t * t * 4);
    for (let y = 0; y < t; y++) for (let x = 0; x < t; x++) {
      const s = ((t - 1 - y) * t + x) * 4, d = (y * t + x) * 4;
      px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3];
    }
    const masque = Buffer.alloc(Math.ceil(t / 32) * 4 * t);
    return { t, data: Buffer.concat([tete, px, masque]) };
  });
  const dir = Buffer.alloc(6 + 16 * entrees.length);
  dir.writeUInt16LE(1, 2); dir.writeUInt16LE(entrees.length, 4);
  let pos = dir.length;
  entrees.forEach((e, i) => {
    const o = 6 + 16 * i;
    dir[o] = e.t >= 256 ? 0 : e.t; dir[o + 1] = e.t >= 256 ? 0 : e.t;
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(e.data.length, o + 8); dir.writeUInt32LE(pos, o + 12);
    pos += e.data.length;
  });
  const web = path.join(__dirname, '..', 'web');
  fs.writeFileSync(path.join(web, 'icone.ico'), Buffer.concat([dir, ...entrees.map(e => e.data)]));
  fs.writeFileSync(path.join(web, 'icone.png'), Buffer.from(images.at(-1).png, 'base64'));
  console.log('icône', emoji, '→ web/icone.ico, web/icone.png');
})();
