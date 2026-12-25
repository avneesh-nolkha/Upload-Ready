// File formats: what we can read and write, and the conversions between them.
// PDF reading uses Mozilla's pdf.js (in lib/). PDF writing is the few lines in imageToPdf.
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp', 'application/pdf': 'pdf' };
const PDF_DPI = 150; // how sharp a PDF page is when it becomes a picture

const isPdf = (blob) => blob.type === 'application/pdf';
const formatOf = (blob) => EXT[blob.type] || 'unknown';

let pdfLibrary;
function pdfjs() {
  pdfLibrary ||= import('./lib/pdf.min.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.mjs');
    return lib;
  });
  return pdfLibrary;
}

async function openPdf(blob) {
  const lib = await pdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    standardFontDataUrl: chrome.runtime.getURL('lib/standard_fonts/'),
    wasmUrl: chrome.runtime.getURL('lib/wasm/'),
    isEvalSupported: false,
  });
  try {
    return { pdf: await task.promise, close: () => task.destroy() };
  } catch (e) {
    await task.destroy();
    if (e.name === 'PasswordException') throw new Error('This PDF is password-protected. Ask the user to save an unlocked copy and add that.');
    throw new Error(`This PDF cannot be read (${e.message}). Ask the user for another copy of the file.`);
  }
}

async function pdfPageCount(blob) {
  const { pdf, close } = await openPdf(blob);
  const pages = pdf.numPages;
  await close();
  return pages;
}

// One PDF page as a canvas.
async function renderPage(blob, number = 1, dpi = PDF_DPI) {
  const { pdf, close } = await openPdf(blob);
  try {
    if (!Number.isInteger(number) || number < 1 || number > pdf.numPages) {
      throw new Error(`This PDF has ${pdf.numPages} page(s). Choose "page" from 1 to ${pdf.numPages}.`);
    }
    const page = await pdf.getPage(number);
    let viewport = page.getViewport({ scale: dpi / 72 });
    const longest = Math.max(viewport.width, viewport.height);
    if (longest > 3000) viewport = page.getViewport({ scale: (dpi / 72) * (3000 / longest) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport, background: '#fff' }).promise;
    return canvas;
  } finally {
    await close();
  }
}

const canvasBlob = (canvas, type, quality) => (canvas.convertToBlob
  ? canvas.convertToBlob({ type, quality })
  : new Promise((resolve) => canvas.toBlob(resolve, type, quality)));

// A copy of any canvas or image blob on white, no longer than `longest` pixels.
async function flatten(source, longest = Infinity) {
  const bitmap = await createImageBitmap(source);
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Write a PDF with one JPG per page. The long side of each page is as long as A4 (842 pt).
async function imagesToPdf(jpegs) {
  const text = (s) => new TextEncoder().encode(s);
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (bytes) => { parts.push(bytes); length += bytes.length; };
  const object = (id, ...chunks) => {
    offsets[id] = length;
    push(text(`${id} 0 obj\n`));
    chunks.forEach(push);
    push(text('\nendobj\n'));
  };

  push(text('%PDF-1.4\n'));
  const pageIds = jpegs.map((_, i) => 3 + i * 3);
  object(1, text('<< /Type /Catalog /Pages 2 0 R >>'));
  object(2, text(`<< /Type /Pages /Count ${jpegs.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`));
  for (const [i, jpeg] of jpegs.entries()) {
    const { width, height } = await createImageBitmap(jpeg);
    const scale = 842 / Math.max(width, height);
    const w = (width * scale).toFixed(2), h = (height * scale).toFixed(2);
    const [page, content, image] = [pageIds[i], pageIds[i] + 1, pageIds[i] + 2];
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    const data = new Uint8Array(await jpeg.arrayBuffer());
    object(page, text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`));
    object(content, text(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    object(image, text(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`), data, text('\nendstream'));
  }
  const xref = length;
  const count = offsets.length;
  push(text(`xref\n0 ${count}\n0000000000 65535 f \n`));
  for (let id = 1; id < count; id++) push(text(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`));
  push(text(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Blob(parts, { type: 'application/pdf' });
}

// Turn page pictures into a PDF, lowering JPG quality and then pixels until it fits max_kb.
async function pdfWithin(pages, maxKb = Infinity) {
  for (const longest of [2200, 1600, 1200, 900, 700]) {
    for (const quality of [0.92, 0.82, 0.7, 0.55, 0.4]) {
      const jpegs = [];
      for (const page of pages) jpegs.push(await canvasBlob(await flatten(page, longest), 'image/jpeg', quality));
      const blob = await imagesToPdf(jpegs);
      if (blob.size <= maxKb * 1024) return { blob, preview: jpegs[0] };
    }
  }
  throw new Error(`A readable PDF cannot fit under ${maxKb} KB (${pages.length} page(s)). Tell the user, or ask for fewer pages.`);
}
