// emnapi resolves `Buffer` when it is first evaluated, and the facade uses
// Buffer for byte/string conversions: install the polyfill before either.
import { Buffer } from 'buffer';

if (typeof globalThis.Buffer !== 'function') globalThis.Buffer = Buffer;
