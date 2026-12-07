'use strict';
// Benchmark scenarios shared by the Node.js and browser runners. Each takes
// the library namespace (pdf-lib or bm-pdf), the loaded assets and fontkit,
// and resolves to the saved bytes.
(function (root) {
  const lorem = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';

  const scenarios = {
    async 'create: 100 pages of text'(L) {
      const doc = await L.PDFDocument.create();
      const font = await doc.embedFont(L.StandardFonts.Helvetica);
      for (let p = 0; p < 100; p++) {
        const page = doc.addPage();
        page.drawText(lorem.repeat(12), { x: 40, y: 750, size: 10, font, maxWidth: 520, lineHeight: 13 });
      }
      return doc.save();
    },
    async 'create: 50 pages x 300 shapes'(L) {
      const doc = await L.PDFDocument.create();
      for (let p = 0; p < 50; p++) {
        const page = doc.addPage();
        for (let i = 0; i < 100; i++) {
          page.drawRectangle({ x: (i * 37) % 550, y: (i * 53) % 780, width: 20, height: 10, color: L.rgb(i / 100, 0.2, 0.5), borderWidth: 1, borderColor: L.rgb(0, 0, 0) });
          page.drawEllipse({ x: (i * 41) % 550, y: (i * 29) % 780, xScale: 8, yScale: 5, color: L.rgb(0.1, i / 100, 0.3), opacity: 0.5 });
          page.drawLine({ start: { x: 0, y: i * 7 }, end: { x: 600, y: 790 - i * 7 }, thickness: 0.5, color: L.rgb(0.4, 0.4, 0.4) });
        }
      }
      return doc.save();
    },
    async 'images: JPG + PNG(alpha) on 20 pages'(L, assets) {
      const doc = await L.PDFDocument.create();
      const jpg = await doc.embedJpg(assets.jpg);
      const png = await doc.embedPng(assets.png);
      for (let p = 0; p < 20; p++) {
        const page = doc.addPage();
        page.drawImage(jpg, { x: 20, y: 400, width: 300, height: 200 });
        page.drawImage(png, { x: 300, y: 100, width: 250, height: 250 });
      }
      return doc.save();
    },
    async 'custom font: TTF subset, 20 pages'(L, assets, fontkit) {
      const doc = await L.PDFDocument.create();
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(assets.ttf, { subset: true });
      for (let p = 0; p < 20; p++) doc.addPage().drawText(lorem.repeat(10), { x: 40, y: 750, size: 11, font, maxWidth: 520, lineHeight: 14 });
      return doc.save();
    },
    async 'load + save: normal.pdf (78 KB)'(L, assets) {
      return (await L.PDFDocument.load(assets.normal)).save();
    },
    async 'load + edit + save: bixby_guide.pdf (24 MB)'(L, assets) {
      const doc = await L.PDFDocument.load(assets.bixby);
      doc.getPage(0).drawText('edited', { x: 20, y: 20 });
      return doc.save();
    },
    async 'load + save: with_large_page_count.pdf (8.5 MB)'(L, assets) {
      return (await L.PDFDocument.load(assets.largePageCount)).save();
    },
    async 'copyPages: us_constitution x 3 into a new doc'(L, assets) {
      const source = await L.PDFDocument.load(assets.constitution);
      const doc = await L.PDFDocument.create();
      for (let i = 0; i < 3; i++) for (const page of await doc.copyPages(source, source.getPageIndices())) doc.addPage(page);
      return doc.save();
    },
    async 'PDFObjectCopier: every page of with_large_page_count.pdf'(L, assets) {
      const source = await L.PDFDocument.load(assets.largePageCount);
      const doc = await L.PDFDocument.create();
      const copier = L.PDFObjectCopier.for(source.context, doc.context);
      for (let index = 0, count = source.getPageCount(); index < count; index++) doc.context.register(copier.copy(source.getPage(index).node));
      return doc.save();
    },
    async 'forms: fill every text field (fancy_fields)'(L, assets) {
      const doc = await L.PDFDocument.load(assets.fancyFields);
      const form = doc.getForm();
      for (const field of form.getFields()) if (field instanceof L.PDFTextField) { try { field.setText('Benchmark value'); } catch (_) { /* max length */ } }
      return doc.save();
    },
    async 'forms: load + save 726-field combed form'(L, assets) {
      const doc = await L.PDFDocument.load(assets.combed);
      return doc.save();
    },
    async 'forms: flatten (form_to_flatten)'(L, assets) {
      const doc = await L.PDFDocument.load(assets.flatten);
      doc.getForm().flatten();
      return doc.save();
    },
  };

  const assetFiles = {
    jpg: 'images/cat_riding_unicorn.jpg',
    png: 'images/minions_banana_alpha.png',
    normal: 'pdfs/normal.pdf',
    bixby: 'pdfs/bixby_guide.pdf',
    largePageCount: 'pdfs/with_large_page_count.pdf',
    constitution: 'pdfs/us_constitution.pdf',
    fancyFields: 'pdfs/fancy_fields.pdf',
    combed: 'pdfs/with_combed_fields.pdf',
    flatten: 'pdfs/form_to_flatten.pdf',
  };

  const api = { scenarios, assetFiles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.benchScenarios = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
