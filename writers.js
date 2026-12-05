'use strict';

const { PDFName, PDFNumber, PDFRef, PDFInvalidObject } = require('./operators');
const { PDFStream } = require('./stream-objects');
const { PDFHeader, PDFTrailer, PDFTrailerDict, PDFCrossRefSection } = require('./document-structures');
const { PDFObjectStream, PDFCrossRefStream } = require('./writer-streams');

const waitForTick = () => new Promise(resolve => { setTimeout(() => resolve(), 0); });

function copyString(text, buffer, offset) {
  for (let index = 0, length = text.length; index < length; index++) buffer[offset++] = text.charCodeAt(index);
  return text.length;
}

class PDFWriter {
  constructor(context, objectsPerTick) {
    this.parsedObjects = 0;
    this.shouldWaitForTick = count => {
      this.parsedObjects += count;
      return this.parsedObjects % this.objectsPerTick === 0;
    };
    this.context = context;
    this.objectsPerTick = objectsPerTick;
  }
  static forContext(context, objectsPerTick) { return new PDFWriter(context, objectsPerTick); }
  async serializeToBuffer() {
    const { size, header, indirectObjects, xref, trailerDict, trailer } = await this.computeBufferSize();
    let offset = 0;
    const buffer = new Uint8Array(size);
    offset += header.copyBytesInto(buffer, offset);
    buffer[offset++] = 10;
    buffer[offset++] = 10;
    for (let index = 0, length = indirectObjects.length; index < length; index++) {
      const [ref, object] = indirectObjects[index];
      offset += copyString(String(ref.objectNumber), buffer, offset);
      buffer[offset++] = 32;
      offset += copyString(String(ref.generationNumber), buffer, offset);
      offset += copyString(' obj\n', buffer, offset);
      offset += object.copyBytesInto(buffer, offset);
      offset += copyString('\nendobj\n\n', buffer, offset);
      const count = object instanceof PDFObjectStream ? object.getObjectsCount() : 1;
      if (this.shouldWaitForTick(count)) await waitForTick();
    }
    if (xref) {
      offset += xref.copyBytesInto(buffer, offset);
      buffer[offset++] = 10;
    }
    if (trailerDict) {
      offset += trailerDict.copyBytesInto(buffer, offset);
      buffer[offset++] = 10;
      buffer[offset++] = 10;
    }
    offset += trailer.copyBytesInto(buffer, offset);
    return buffer;
  }
  computeIndirectObjectSize([ref, object]) { return ref.sizeInBytes() + 3 + object.sizeInBytes() + 9; }
  createTrailerDict() {
    const { trailerInfo } = this.context;
    return this.context.obj({ Size: this.context.largestObjectNumber + 1, Root: trailerInfo.Root, Encrypt: trailerInfo.Encrypt, Info: trailerInfo.Info, ID: trailerInfo.ID });
  }
  async computeBufferSize() {
    const header = PDFHeader.forVersion(1, 7);
    let size = header.sizeInBytes() + 2;
    const xref = PDFCrossRefSection.create();
    const indirectObjects = this.context.enumerateIndirectObjects();
    for (let index = 0, length = indirectObjects.length; index < length; index++) {
      const indirectObject = indirectObjects[index];
      xref.addEntry(indirectObject[0], size);
      size += this.computeIndirectObjectSize(indirectObject);
      if (this.shouldWaitForTick(1)) await waitForTick();
    }
    const xrefOffset = size;
    size += xref.sizeInBytes() + 1;
    const trailerDict = PDFTrailerDict.of(this.createTrailerDict());
    size += trailerDict.sizeInBytes() + 2;
    const trailer = PDFTrailer.forLastCrossRefSectionOffset(xrefOffset);
    size += trailer.sizeInBytes();
    return { size, header, indirectObjects, xref, trailerDict, trailer };
  }
}

class PDFStreamWriter extends PDFWriter {
  constructor(context, objectsPerTick, encodeStreams, objectsPerStream) {
    super(context, objectsPerTick);
    this.encodeStreams = encodeStreams;
    this.objectsPerStream = objectsPerStream;
  }
  static forContext(context, objectsPerTick, encodeStreams = true, objectsPerStream = 50) { return new PDFStreamWriter(context, objectsPerTick, encodeStreams, objectsPerStream); }
  async computeBufferSize() {
    let objectNumber = this.context.largestObjectNumber + 1;
    const header = PDFHeader.forVersion(1, 7);
    let size = header.sizeInBytes() + 2;
    const xrefStream = PDFCrossRefStream.create(this.createTrailerDict(), this.encodeStreams);
    const uncompressedObjects = [];
    const compressedObjects = [];
    const objectStreamRefs = [];
    const indirectObjects = this.context.enumerateIndirectObjects();
    for (let index = 0, length = indirectObjects.length; index < length; index++) {
      const indirectObject = indirectObjects[index];
      const [ref, object] = indirectObject;
      if (ref === this.context.trailerInfo.Encrypt || object instanceof PDFStream || object instanceof PDFInvalidObject || ref.generationNumber !== 0) {
        uncompressedObjects.push(indirectObject);
        xrefStream.addUncompressedEntry(ref, size);
        size += this.computeIndirectObjectSize(indirectObject);
        if (this.shouldWaitForTick(1)) await waitForTick();
      } else {
        let chunk = compressedObjects[compressedObjects.length - 1];
        let objectStreamRef = objectStreamRefs[objectStreamRefs.length - 1];
        if (!chunk || chunk.length % this.objectsPerStream === 0) {
          chunk = [];
          compressedObjects.push(chunk);
          objectStreamRef = PDFRef.of(objectNumber++);
          objectStreamRefs.push(objectStreamRef);
        }
        xrefStream.addCompressedEntry(ref, objectStreamRef, chunk.length);
        chunk.push(indirectObject);
      }
    }
    for (let index = 0, length = compressedObjects.length; index < length; index++) {
      const chunk = compressedObjects[index];
      const ref = objectStreamRefs[index];
      const objectStream = PDFObjectStream.withContextAndObjects(this.context, chunk, this.encodeStreams);
      xrefStream.addUncompressedEntry(ref, size);
      size += this.computeIndirectObjectSize([ref, objectStream]);
      uncompressedObjects.push([ref, objectStream]);
      if (this.shouldWaitForTick(chunk.length)) await waitForTick();
    }
    const xrefStreamRef = PDFRef.of(objectNumber++);
    xrefStream.dict.set(PDFName.of('Size'), PDFNumber.of(objectNumber));
    xrefStream.addUncompressedEntry(xrefStreamRef, size);
    const xrefOffset = size;
    size += this.computeIndirectObjectSize([xrefStreamRef, xrefStream]);
    uncompressedObjects.push([xrefStreamRef, xrefStream]);
    const trailer = PDFTrailer.forLastCrossRefSectionOffset(xrefOffset);
    size += trailer.sizeInBytes();
    return { size, header, indirectObjects: uncompressedObjects, trailer };
  }
}

module.exports = { PDFWriter, PDFStreamWriter };
