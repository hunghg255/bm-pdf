'use strict';

// Object streams and cross-reference streams may be inflated on a helper
// thread (src/prefetch.zig). The saved files must be the same with the helper
// turned off (BM_PDF_PREFETCH=0, read once per process, hence the child).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const assets = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs');
const files = ['fancy_fields.pdf', 'us_constitution.pdf', 'with_update_sections.pdf', 'linearized_with_object_streams.pdf', 'dod_character.pdf', 'sample_form.pdf', 'with_xfa_fields.pdf', 'with_signature.pdf', 'form_to_flatten.pdf', 'with_comments.pdf', 'with_large_page_count.pdf']
  .map(name => path.join(assets, name))
  .concat([path.join(__dirname, 'fixtures', 'pdfs', 'with_combed_fields.pdf')])
  .filter(file => fs.existsSync(file));

const script = `
const fs = require('node:fs');
const crypto = require('node:crypto');
const { PDFDocument, PDFTextField } = require(${JSON.stringify(path.join(__dirname, '..'))});
(async () => {
  const out = [];
  for (const file of ${JSON.stringify(files)}) {
    const bytes = fs.readFileSync(file);
    for (let round = 0; round < 3; round++) {
      try {
        const document = await PDFDocument.load(bytes, { updateMetadata: false });
        for (const field of document.getForm().getFields()) if (field instanceof PDFTextField) { try { field.setText('Value ' + round); } catch {} }
        document.getPages().forEach(page => page.drawText('x'));
        out.push(crypto.createHash('sha256').update(await document.save()).digest('hex'));
      } catch (error) { out.push(error.constructor.name + ': ' + error.message); }
    }
  }
  console.log(JSON.stringify(out));
})();
`;

function run(prefetch) {
  const env = { ...process.env, BM_PDF_PREFETCH: prefetch ? '1' : '0' };
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8', maxBuffer: 1 << 24 }));
}

test('the helper thread changes no saved byte', () => {
  assert.ok(files.length > 3);
  assert.deepEqual(run(true), run(false));
});
