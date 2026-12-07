// Playground: edit pdf-lib-style code, run it with bm-pdf (WebAssembly) and
// optionally pdf-lib, show timings, the console and the resulting PDF.
import { EditorView, basicSetup } from 'codemirror';
import { keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { examples } from './examples.mjs';

const $ = selector => document.querySelector(selector);
const statusBox = $('#status');
const resultsBox = $('#results');
const previewBox = $('#preview');
const consoleBox = $('#console');
const runButton = $('#run');
const engineSelect = $('#engine');
const repeatSelect = $('#repeat');

const AsyncFunction = (async () => {}).constructor;
const samples = ['sample.pdf', 'form.pdf', 'photo.jpg', 'badge.png', 'Ubuntu-R.ttf'];
const sampleBytes = new Map();
let uploaded = null; // { name, bytes }
let currentExample = null;
let previewUrl = null;
const outputs = new Map(); // engine name -> { bytes }

// ------------------------------------------------------------------ status

function setStatus(text, error = false) {
  statusBox.textContent = text;
  statusBox.classList.toggle('error', error);
}

function print(kind, source, values) {
  const line = document.createElement('div');
  if (kind === 'err') line.className = 'err';
  if (source) {
    const tag = document.createElement('span');
    tag.className = 'src';
    tag.textContent = `[${source}] `;
    line.append(tag);
  }
  line.append(values.map(format).join(' '));
  consoleBox.append(line);
  consoleBox.scrollTop = consoleBox.scrollHeight;
}

function format(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || String(value);
  if (value instanceof Uint8Array) return `Uint8Array(${value.length})`;
  try { return JSON.stringify(value); } catch { return String(value); }
}

// ------------------------------------------------------------------ engines

const engines = {
  'bm-pdf': {
    label: 'bm-pdf',
    promise: null,
    load() {
      return this.promise ??= (async () => {
        const started = performance.now();
        const module = await import(new URL('../lib/bm-pdf.mjs', import.meta.url).href);
        await module.default(new URL('../lib/bm-pdf.wasm', import.meta.url));
        return { namespace: module, ms: performance.now() - started };
      })();
    },
  },
  'pdf-lib': {
    label: 'pdf-lib 1.17.1',
    promise: null,
    load() {
      return this.promise ??= new Promise((resolve, reject) => {
        const started = performance.now();
        const script = document.createElement('script');
        script.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
        script.onload = () => resolve({ namespace: globalThis.PDFLib, ms: performance.now() - started });
        script.onerror = () => { this.promise = null; reject(new Error('Could not load pdf-lib')); };
        document.head.append(script);
      });
    },
  },
};

async function loadSamples() {
  await Promise.all(samples.map(async name => {
    if (sampleBytes.has(name)) return;
    const response = await fetch(new URL(`../samples/${name}`, import.meta.url));
    if (!response.ok) throw new Error(`Could not load sample ${name} (${response.status})`);
    sampleBytes.set(name, new Uint8Array(await response.arrayBuffer()));
  }));
}

function asset(name) {
  const bytes = sampleBytes.get(name);
  if (!bytes) return Promise.reject(new Error(`Unknown asset "${name}". Available: ${samples.join(', ')}`));
  return Promise.resolve(bytes.slice());
}

function upload() {
  return Promise.resolve((uploaded ? uploaded.bytes : sampleBytes.get('sample.pdf')).slice());
}

// ------------------------------------------------------------------ running

async function runOnce(engine, compiled, source) {
  const { namespace } = await engines[engine].load();
  const log = (...values) => print('log', source, values);
  const started = performance.now();
  let value = await compiled(namespace, globalThis.fontkit, asset, upload, log);
  if (value && typeof value.save === 'function') value = await value.save();
  const ms = performance.now() - started;
  if (value instanceof ArrayBuffer) value = new Uint8Array(value);
  if (!(value instanceof Uint8Array)) throw new Error('The code must return the PDF bytes (await pdfDoc.save()) or a PDFDocument.');
  return { bytes: value, ms };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const sleep = () => new Promise(resolve => setTimeout(resolve, 0));

async function run() {
  const code = editor.state.doc.toString();
  const choice = engineSelect.value;
  const selected = choice === 'both' ? ['bm-pdf', 'pdf-lib'] : [choice];
  const repeat = Number(repeatSelect.value);
  let compiled;
  try {
    compiled = new AsyncFunction('PDFLib', 'fontkit', 'asset', 'upload', 'log', code);
  } catch (error) {
    setStatus(`Syntax error: ${error.message}`, true);
    print('err', '', [error.message]);
    return;
  }
  runButton.disabled = true;
  consoleBox.textContent = '';
  resultsBox.textContent = '';
  outputs.clear();
  try {
    await loadSamples();
    const summary = [];
    for (const engine of selected) {
      setStatus(`Loading ${engines[engine].label}…`);
      await engines[engine].load();
      const times = [];
      let last;
      try {
        for (let index = 0; index < repeat; index++) {
          setStatus(`Running with ${engines[engine].label}${repeat > 1 ? ` (${index + 1}/${repeat})` : ''}…`);
          await sleep();
          last = await runOnce(engine, compiled, selected.length > 1 && index === 0 ? engines[engine].label : '');
          times.push(last.ms);
        }
        const result = { engine, ms: median(times), bytes: last.bytes, runs: times.length };
        outputs.set(engine, result);
        summary.push(result);
      } catch (error) {
        print('err', selected.length > 1 ? engines[engine].label : '', [error]);
        summary.push({ engine, error });
      }
    }
    showResults(summary);
    const shown = summary.find(result => !result.error);
    if (shown) showPreview(shown.engine);
    const failed = summary.filter(result => result.error);
    if (failed.length) setStatus(`Failed with ${failed.map(result => engines[result.engine].label).join(' and ')}: ${failed[0].error.message}`, true);
    else setStatus(`Done.${repeat > 1 ? ` Median of ${repeat} runs.` : ' Choose more runs for steadier timings.'}`);
  } catch (error) {
    setStatus(error.message, true);
    print('err', '', [error]);
  } finally {
    runButton.disabled = false;
  }
}

function kilobytes(bytes) { return bytes < 10240 ? `${(bytes / 1024).toFixed(1)} KB` : `${Math.round(bytes / 1024)} KB`; }
function milliseconds(ms) { return ms < 10 ? `${ms.toFixed(2)} ms` : ms < 100 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`; }

function showResults(summary) {
  resultsBox.textContent = '';
  for (const result of summary) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'result' + (result.error ? ' failed' : '');
    card.dataset.engine = result.engine;
    card.innerHTML = '<span class="name"></span><span class="time"></span><span class="detail"></span>';
    card.querySelector('.name').textContent = engines[result.engine].label;
    card.querySelector('.time').textContent = result.error ? 'error' : milliseconds(result.ms);
    card.querySelector('.detail').textContent = result.error ? result.error.message : `${kilobytes(result.bytes.length)} PDF`;
    if (!result.error) card.addEventListener('click', () => showPreview(result.engine));
    else card.disabled = true;
    resultsBox.append(card);
  }
  const [a, b] = summary;
  if (a && b && !a.error && !b.error) {
    const ratio = document.createElement('div');
    ratio.className = 'ratio';
    const faster = a.ms <= b.ms ? a : b;
    const slower = faster === a ? b : a;
    const factor = slower.ms / Math.max(faster.ms, 0.001);
    ratio.innerHTML = `<strong></strong> was <strong></strong> faster on this run. Click a result to preview its PDF.`;
    const [name, times] = ratio.querySelectorAll('strong');
    name.textContent = engines[faster.engine].label;
    times.textContent = `${factor >= 10 ? Math.round(factor) : factor.toFixed(1)}×`;
    resultsBox.append(ratio);
  }
}

function showPreview(engine) {
  const result = outputs.get(engine);
  if (!result) return;
  for (const card of resultsBox.querySelectorAll('.result')) card.setAttribute('aria-pressed', String(card.dataset.engine === engine));
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(new Blob([result.bytes], { type: 'application/pdf' }));
  previewBox.textContent = '';
  const bar = document.createElement('div');
  bar.className = 'preview-bar';
  const label = document.createElement('span');
  label.textContent = `${engines[engine].label} output · ${kilobytes(result.bytes.length)}`;
  const links = document.createElement('span');
  const open = Object.assign(document.createElement('a'), { href: previewUrl, target: '_blank', rel: 'noopener', textContent: 'Open' });
  const download = Object.assign(document.createElement('a'), { href: previewUrl, download: `${currentExample?.id || 'playground'}-${engine}.pdf`, textContent: 'Download' });
  links.append(open, ' · ', download);
  bar.append(label, links);
  const frame = document.createElement('iframe');
  frame.title = 'PDF preview';
  frame.src = previewUrl;
  previewBox.append(bar, frame);
}

// ------------------------------------------------------------------ editor, examples, sharing

const runKeys = Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { run(); return true; } }]));
const editor = new EditorView({
  parent: $('#editor'),
  extensions: [basicSetup, javascript(), oneDark, runKeys, EditorView.lineWrapping],
});

function setCode(code) {
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } });
}

const list = $('#example-list');
for (const example of examples) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = example.title;
  button.title = example.summary;
  button.dataset.id = example.id;
  button.addEventListener('click', () => {
    selectExample(example);
    history.replaceState(null, '', `#example=${example.id}`);
    run();
  });
  item.append(button);
  list.append(item);
}

function selectExample(example) {
  currentExample = example;
  for (const button of list.querySelectorAll('button')) button.setAttribute('aria-current', String(button.dataset.id === example?.id));
  if (example) setCode(example.code);
}

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(text) {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

function fromLocation() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  if (parameters.has('engine') && [...engineSelect.options].some(option => option.value === parameters.get('engine'))) engineSelect.value = parameters.get('engine');
  if (parameters.has('code')) {
    try { selectExample(null); setCode(decode(parameters.get('code'))); return; } catch { /* fall through to the default example */ }
  }
  selectExample(examples.find(example => example.id === parameters.get('example')) || examples[0]);
}

$('#share').addEventListener('click', async () => {
  const code = editor.state.doc.toString();
  const unchanged = currentExample && currentExample.code === code;
  const hash = new URLSearchParams(unchanged ? { example: currentExample.id } : { code: encode(code) });
  if (engineSelect.value !== 'bm-pdf') hash.set('engine', engineSelect.value);
  const url = `${location.origin}${location.pathname}#${hash}`;
  history.replaceState(null, '', url);
  try { await navigator.clipboard.writeText(url); setStatus('Link copied to the clipboard.'); } catch { setStatus('Link is in the address bar.'); }
});

$('#file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  uploaded = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  setStatus(`${file.name} (${kilobytes(file.size)}) is now returned by upload(). It stays in this tab.`);
  if (!currentExample || currentExample.id !== 'modify') {
    const modify = examples.find(example => example.id === 'modify');
    if (currentExample) selectExample(modify);
  }
});

runButton.addEventListener('click', run);
window.addEventListener('hashchange', fromLocation);
fromLocation();

engines['bm-pdf'].load().then(({ ms }) => {
  setStatus(`bm-pdf is ready (WebAssembly engine loaded in ${Math.round(ms)} ms).`);
  run();
}, error => setStatus(`Could not load bm-pdf: ${error.message}`, true));
