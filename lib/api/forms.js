'use strict';

const { translate: translateNativeError } = require('../native/errors');

const references = new WeakMap();
const { layoutText } = require('../text/layout');
const { PDFRef } = require('../core/primitives');
const errors = require('../core/errors');
const nativeState = require('../native/state');
const { versionOf } = nativeState;
const key = reference => `${reference.id}:${reference.generation}`;
const TextAlignment = Object.freeze({ Left: 0, Center: 1, Right: 2, 0: 'Left', 1: 'Center', 2: 'Right' });
const ImageAlignment = Object.freeze({ Left: 0, Center: 1, Right: 2, 0: 'Left', 1: 'Center', 2: 'Right' });

// pdf-lib's appearance providers: the operators a provider returns become
// form XObjects sized to each widget (PDFField.createAppearanceStream), set
// as the widget's normal/rollover/down appearances.
function normalizeAppearance(appearance) {
  return appearance !== null && typeof appearance === 'object' && 'normal' in appearance ? appearance : { normal: appearance };
}
function assertProvider(provider) {
  if (provider !== undefined && typeof provider !== 'function') throw new TypeError('`provider` must be of type `Function`, but was actually of type `' + (provider === null ? 'null' : typeof provider) + '`');
}
function appearanceStream(field, widget, operators, font) {
  const { context } = field.doc;
  const { width, height } = widget.getRectangle();
  const Resources = font && { Font: { [font.name]: font.ref } };
  return context.register(context.formXObject(operators, { Resources, BBox: context.obj([0, 0, width, height]), Matrix: context.obj([1, 0, 0, 1, 0, 0]) }));
}
function setWidgetAppearances(widget, { normal, rollover, down }) {
  widget.setNormalAppearance(normal);
  if (rollover) widget.setRolloverAppearance(rollover); else widget.removeRolloverAppearance();
  if (down) widget.setDownAppearance(down); else widget.removeDownAppearance();
}
function applyFontProvider(field, font, provider) {
  for (const widget of field.acroField.getWidgets()) {
    const { normal, rollover, down } = normalizeAppearance(provider(field, widget, font));
    setWidgetAppearances(widget, {
      normal: appearanceStream(field, widget, normal, font),
      rollover: rollover && appearanceStream(field, widget, rollover, font),
      down: down && appearanceStream(field, widget, down, font),
    });
  }
}
function applyOnOffProvider(field, provider, defaultOn) {
  const { PDFName } = require('../core/primitives');
  const onOff = (widget, appearance, onValue) => {
    const dictionary = field.doc.context.obj({});
    dictionary.set(onValue, appearanceStream(field, widget, appearance.on));
    dictionary.set(PDFName.of('Off'), appearanceStream(field, widget, appearance.off));
    return dictionary;
  };
  for (const widget of field.acroField.getWidgets()) {
    const onValue = widget.getOnValue() ?? (defaultOn ? PDFName.of(defaultOn) : undefined);
    if (!onValue) continue;
    const { normal, rollover, down } = normalizeAppearance(provider(field, widget));
    setWidgetAppearances(widget, {
      normal: onOff(widget, normal, onValue),
      rollover: rollover && onOff(widget, rollover, onValue),
      down: down && onOff(widget, down, onValue),
    });
  }
}

class PDFField {
  constructor(form, info) { this.doc = form.doc; this._form = form; this.ref = PDFRef.of(info.reference.id, info.reference.generation); references.set(this, info.reference); }
  /** pdf-lib's low-level constructor. Fields belong to their form, so this returns the document's field with `ref`. */
  static of(acroField, ref, document) {
    const form = document.getForm();
    const info = ref instanceof PDFRef ? form._infoMap().get(key({ id: ref.objectNumber, generation: ref.generationNumber })) : undefined;
    const field = info && new classes[info.kind](form, info);
    if (!(field instanceof this)) throw new Error(`${this.name}.of: ${ref} is not a ${this.name} of this document`);
    return field;
  }
  /** pdf-lib's PDFAcroField over this field's dictionary in the native graph. */
  get acroField() { return require('../lowlevel/acroform.js').createPDFAcroField(this.doc.context.lookup(this.ref), this.ref); }
  _info() {
    const reference = references.get(this);
    const info = this._form._infoMap().get(key(reference));
    if (!info) throw new Error('Form field no longer exists');
    return info;
  }
  _edit(edit, dirty = false) {
    const reference = references.get(this);
    const native = this.doc._native;
    const form = this._form;
    // An edit changes only this field's entry: with a current listing, the
    // native call returns that entry and the listing stays current.
    try {
      if (!form._frozen && form._cache !== undefined && form._cache.version === versionOf(native)) {
        form._replaceInfo(native.editFormField({ ...edit, reference }));
      } else native.editForm({ ...edit, reference });
    } catch (error) {
      // pdf-lib names the field in these errors.
      if (error?.code === 'MissingDAEntry' || error?.code === 'MissingTfOperator') throw translateNativeError(Object.assign(new Error(error.code), { code: error.code }), { fieldName: this.getName() });
      throw error;
    }
    if (dirty) form._dirty.add(key(reference));
  }
  _flag(mask, enabled, dirty = false) { this._edit({ action: 'flags', clear: enabled ? 0 : mask, set: enabled ? mask : 0 }, dirty); }
  _has(mask) { return (this._info().flags & mask) !== 0; }
  getName() { return this._info().name; }
  isReadOnly() { return this._has(1); }
  enableReadOnly() { this._flag(1, true); }
  disableReadOnly() { this._flag(1, false); }
  isRequired() { return this._has(2); }
  enableRequired() { this._flag(2, true); }
  disableRequired() { this._flag(2, false); }
  isExported() { return !this._has(4); }
  enableExporting() { this._flag(4, false); }
  disableExporting() { this._flag(4, true); }
  needsAppearancesUpdate() { return this._form._dirty.has(key(references.get(this))) || this._info().needsAppearance; }
  markAsDirty() { this._form.markFieldAsDirty(this.ref); }
  markAsClean() { this._form.markFieldAsClean(this.ref); }
  isDirty() { return this._form.fieldIsDirty(this.ref); }
}

class PDFTextField extends PDFField {
  setImage(image) {
    this.doc._setFieldImage(references.get(this), image, this.getAlignment());
    this._form._dirty.delete(key(references.get(this)));
  }
  _layouts(font, infos) {
    this.doc._validateFormFont(font);
    if (infos.length === 0) return [];
    const text = this.getText() ?? '';
    const alignment = this.getAlignment();
    const mode = this.isMultiline() ? 'multiline' : this.isCombed() ? 'combed' : 'single';
    let fieldSize = infos[0]?.fieldFontSize ?? undefined;
    return infos.map(info => {
      const inset = info.borderWidth + info.padding;
      const layout = layoutText(text, font, { x: inset, y: inset, width: info.width - 2 * inset, height: info.height - 2 * inset }, mode, alignment, info.widgetFontSize ?? fieldSize, this.getMaxLength());
      if (!info.updateWidget) fieldSize = layout.fontSize;
      return layout;
    });
  }
  addToPage(page, options = {}) {
    const font = options.font ?? this._form.getDefaultFont();
    this.doc._validateFormFont(font);
    const prepared = this.doc._fieldWidgetOptions(page, options, 200);
    const reference = references.get(this);
    const info = this.doc._native.newTextWidgetInfo(reference, prepared.options);
    const layout = this._layouts(font, [info])[0];
    this._form._tracked(reference, () => this.doc._native.addTextWidget(reference, prepared.pageId, prepared.options, layout));
  }
  setFontSize(size) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw new RangeError('Invalid font size');
    this._edit({ action: 'font_size', number: size }, true);
  }
  defaultUpdateAppearances(font) { this.updateAppearances(font); }
  updateAppearances(font, provider) {
    this.doc._validateFormFont(font);
    assertProvider(provider);
    const reference = references.get(this);
    if (provider !== undefined) {
      applyFontProvider(this, font, provider);
      this._form._dirty.delete(key(reference));
      return;
    }
    if (this._updateStandardAppearances(font, reference)) {
      this._form._dirty.delete(key(reference));
      return;
    }
    const layouts = this._layouts(font, this.doc._native.textWidgetInfos(reference));
    this.doc._native.updateTextAppearances(reference, layouts);
    this._form._dirty.delete(key(reference));
  }
  // ASCII text in a standard font is laid out natively (src/text_layout.zig,
  // the same steps as lib/text/layout.js) in the call that writes the
  // appearances. False when the JavaScript layout must run.
  _updateStandardAppearances(font, reference) {
    const metrics = this.doc._standardFontMetrics(font);
    if (metrics === undefined || nativeState.nativeTextLayout === false) return false;
    let text, alignment, mode, maxLength;
    try {
      text = this.getText() ?? '';
      alignment = this.getAlignment();
      mode = this.isMultiline() ? 1 : this.isCombed() ? 2 : 0;
      maxLength = this.getMaxLength();
    } catch {
      return false;
    }
    return this.doc._native.updateStandardTextAppearances(reference, font.id, metrics, font.name, text, mode, alignment, maxLength);
  }
  getText() {
    const info = this._info();
    if (info.text == null && this.isRichFormatted()) throw new errors.RichTextFieldReadError(this.getName());
    return info.text ?? undefined;
  }
  setText(text) {
    if (text !== undefined && typeof text !== 'string') throw new TypeError('Expected string or undefined');
    const maxLength = this.getMaxLength();
    if (maxLength !== undefined && text !== undefined && text.length > maxLength) throw new errors.ExceededMaxLengthError(text.length, maxLength, this.getName());
    this._edit({ action: 'text', text }, true);
  }
  getMaxLength() { return this._info().maxLength ?? undefined; }
  setMaxLength(maxLength) {
    if (maxLength !== undefined && (typeof maxLength !== 'number' || !Number.isFinite(maxLength) || maxLength < 0 || maxLength > Number.MAX_SAFE_INTEGER)) throw new RangeError('Invalid max length');
    if (maxLength !== undefined) {
      const text = this.getText();
      if (text && text.length > maxLength) throw new errors.InvalidMaxLengthError(text.length, maxLength, this.getName());
    }
    this._edit({ action: 'max_length', number: maxLength }, true);
  }
  removeMaxLength() { this.setMaxLength(undefined); }
  getAlignment() {
    const alignment = this._info().alignment;
    if (![0, 1, 2].includes(alignment)) throw new Error('Invalid text field alignment');
    return alignment;
  }
  setAlignment(alignment) {
    if (![0, 1, 2].includes(alignment)) throw new RangeError('Invalid text field alignment');
    this._edit({ action: 'alignment', number: alignment }, true);
  }
  isMultiline() { return this._has(1 << 12); }
  enableMultiline() { this._flag(1 << 12, true, true); }
  disableMultiline() { this._flag(1 << 12, false, true); }
  isPassword() { return this._has(1 << 13); }
  enablePassword() { this._flag(1 << 13, true); }
  disablePassword() { this._flag(1 << 13, false); }
  isFileSelector() { return this._has(1 << 20); }
  enableFileSelection() { this._flag(1 << 20, true); }
  disableFileSelection() { this._flag(1 << 20, false); }
  isSpellChecked() { return !this._has(1 << 22); }
  enableSpellChecking() { this._flag(1 << 22, false); }
  disableSpellChecking() { this._flag(1 << 22, true); }
  isScrollable() { return !this._has(1 << 23); }
  enableScrolling() { this._flag(1 << 23, false); }
  disableScrolling() { this._flag(1 << 23, true); }
  isRichFormatted() { return this._has(1 << 25); }
  enableRichFormatting() { this._flag(1 << 25, true); }
  disableRichFormatting() { this._flag(1 << 25, false); }
  isCombed() { return this._has(1 << 24) && !this.isMultiline() && !this.isPassword() && !this.isFileSelector() && this.getMaxLength() !== undefined; }
  enableCombing() {
    if (this.getMaxLength() === undefined) console.warn('PDFTextFields must have a max length in order to be combed');
    this._edit({ action: 'flags', clear: (1 << 12) | (1 << 13) | (1 << 20), set: 1 << 24 }, true);
  }
  disableCombing() { this._flag(1 << 24, false, true); }
}

class PDFCheckBox extends PDFField {
  isChecked() { return this._info().checked; }
  check() { this._edit({ action: 'checked', checked: true }, true); }
  uncheck() { this._edit({ action: 'checked', checked: false }, true); }
  needsAppearancesUpdate() { return this._info().needsAppearance; }
  addToPage(page, options = {}) { const reference = references.get(this); this._form._tracked(reference, () => this.doc._addCheckBoxWidget(reference, page, options)); }
  defaultUpdateAppearances() { this.updateAppearances(); }
  updateAppearances(provider) {
    assertProvider(provider);
    if (provider !== undefined) applyOnOffProvider(this, provider, 'Yes');
    else this.doc._native.updateCheckBoxAppearances(references.get(this));
    this._form._dirty.delete(key(references.get(this)));
  }
}
class PDFChoice extends PDFField {
  getOptions() { return [...this._info().options]; }
  getSelected() { return [...this._info().selected]; }
  _strings(options, arrayOnly = false) {
    if (!Array.isArray(options) && (arrayOnly || typeof options !== 'string')) throw new TypeError('Expected string options');
    const strings = Array.isArray(options) ? options : [options];
    if (strings.some(value => typeof value !== 'string')) throw new TypeError('Expected string options');
    return strings;
  }
  setOptions(options) { this._edit({ action: 'choice_options', strings: this._strings(options, true) }, this instanceof PDFOptionList); }
  addOptions(options) { this._edit({ action: 'choice_add', strings: this._strings(options) }, this instanceof PDFOptionList); }
  select(options, merge = false) {
    if (typeof merge !== 'boolean') throw new TypeError('Expected merge boolean');
    this._edit({ action: 'choice_select', strings: this._strings(options), merge }, true);
  }
  clear() { this._edit({ action: 'choice_clear' }, true); }
  setFontSize(size) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw new RangeError('Invalid font size');
    this._edit({ action: 'font_size', number: size }, true);
  }
  isSorted() { return this._has(1 << 19); }
  enableSorting() { this._flag(1 << 19, true); }
  disableSorting() { this._flag(1 << 19, false); }
  isMultiselect() { return this._has(1 << 21); }
  enableMultiselect() { this._flag(1 << 21, true); }
  disableMultiselect() { this._flag(1 << 21, false); }
  isSelectOnClick() { return this._has(1 << 26); }
  enableSelectOnClick() { this._flag(1 << 26, true); }
  disableSelectOnClick() { this._flag(1 << 26, false); }
  _layouts(font, infos) {
    this.doc._validateFormFont(font);
    const list = this instanceof PDFOptionList;
    const options = this.getOptions();
    const selected = this.getSelected();
    if (list && this.isSorted()) options.sort();
    const text = list ? options.join('\n') : selected[0] ?? '';
    let fieldSize = infos[0]?.fieldFontSize ?? undefined;
    return infos.map(info => {
      const inset = info.borderWidth + 1;
      const layout = layoutText(text, font, { x: inset, y: inset, width: info.width - 2 * inset, height: info.height - 2 * inset }, list ? 'multiline' : 'single', 0, info.widgetFontSize ?? fieldSize);
      if (list) for (const line of layout.lines) line.selected = selected.includes(line.text);
      if (!info.updateWidget) fieldSize = layout.fontSize;
      return layout;
    });
  }
  addToPage(page, options = {}) {
    const font = options.font ?? this._form.getDefaultFont();
    this.doc._validateFormFont(font);
    const prepared = this.doc._fieldWidgetOptions(page, options, 200, this instanceof PDFOptionList ? 100 : 50);
    const reference = references.get(this);
    const info = this.doc._native.newTextWidgetInfo(reference, prepared.options);
    const layout = this._layouts(font, [info])[0];
    this._form._tracked(reference, () => this.doc._native.addTextWidget(reference, prepared.pageId, prepared.options, layout));
  }
  defaultUpdateAppearances(font) { this.updateAppearances(font); }
  updateAppearances(font, provider) {
    this.doc._validateFormFont(font);
    assertProvider(provider);
    const reference = references.get(this);
    if (provider !== undefined) {
      applyFontProvider(this, font, provider);
      this._form._dirty.delete(key(reference));
      return;
    }
    const layouts = this._layouts(font, this.doc._native.textWidgetInfos(reference));
    this.doc._native.updateTextAppearances(reference, layouts);
    this._form._dirty.delete(key(reference));
  }
}
class PDFDropdown extends PDFChoice {
  isEditable() { return this._has(1 << 18); }
  enableEditing() { this._flag(1 << 18, true); }
  disableEditing() { this._flag(1 << 18, false); }
  isSpellChecked() { return !this._has(1 << 22); }
  enableSpellChecking() { this._flag(1 << 22, false); }
  disableSpellChecking() { this._flag(1 << 22, true); }
}
class PDFOptionList extends PDFChoice {}
class PDFRadioGroup extends PDFField {
  getOptions() { return [...this._info().options]; }
  getSelected() { return this._info().selected[0]; }
  select(option) {
    if (typeof option !== 'string') throw new TypeError('Expected radio option');
    this._edit({ action: 'radio_select', text: option }, true);
  }
  clear() { this._edit({ action: 'radio_clear' }, true); }
  isOffToggleable() { return !this._has(1 << 14); }
  enableOffToggling() { this._flag(1 << 14, false); }
  disableOffToggling() { this._flag(1 << 14, true); }
  isMutuallyExclusive() { return !this._has(1 << 25); }
  enableMutualExclusion() { this._flag(1 << 25, false); }
  disableMutualExclusion() { this._flag(1 << 25, true); }
  addOptionToPage(option, page, options = {}) {
    if (typeof option !== 'string') throw new TypeError('Expected radio option');
    this.doc._addRadioWidget(references.get(this), option, page, options);
  }
  needsAppearancesUpdate() { return this._info().needsAppearance; }
  defaultUpdateAppearances() { this.updateAppearances(); }
  updateAppearances(provider) {
    assertProvider(provider);
    if (provider !== undefined) applyOnOffProvider(this, provider);
    else this.doc._native.updateRadioAppearances(references.get(this));
  }
}
class PDFButton extends PDFField {
  setImage(image, alignment = ImageAlignment.Center) {
    this.doc._setFieldImage(references.get(this), image, alignment);
    this._form._dirty.delete(key(references.get(this)));
  }
  _layouts(font, infos, captions) {
    this.doc._validateFormFont(font);
    let fieldSize = infos[0]?.fieldFontSize ?? undefined;
    return infos.map((info, index) => {
      const inset = info.borderWidth;
      const bounds = { x: inset, y: inset, width: info.width - 2 * inset, height: info.height - 2 * inset };
      const size = info.widgetFontSize ?? fieldSize;
      const normal = layoutText(captions[index].normal, font, bounds, 'single', 1, size);
      const down = layoutText(captions[index].down, font, bounds, 'single', 1, size);
      if (!info.updateWidget) fieldSize = Math.min(normal.fontSize, down.fontSize);
      return { normal, down };
    });
  }
  addToPage(text, page, options = {}) {
    if (text !== undefined && typeof text !== 'string') throw new TypeError('Expected button text');
    const font = options?.font ?? this._form.getDefaultFont();
    this.doc._validateFormFont(font);
    const prepared = this.doc._preparePushButtonWidget(page, options);
    prepared.options.caption = text;
    const reference = references.get(this);
    const info = this.doc._native.newTextWidgetInfo(reference, prepared.options);
    const layout = this._layouts(font, [info], [{ normal: text ?? '', down: text ?? '' }])[0];
    this.doc._native.addPushButtonWidget(reference, prepared.pageId, prepared.options, layout);
  }
  setFontSize(size) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw new RangeError('Invalid font size');
    this._edit({ action: 'font_size', number: size }, true);
  }
  defaultUpdateAppearances(font) { this.updateAppearances(font); }
  updateAppearances(font, provider) {
    this.doc._validateFormFont(font);
    assertProvider(provider);
    if (provider !== undefined) return applyFontProvider(this, font, provider);
    const reference = references.get(this);
    const layouts = this._layouts(font, this.doc._native.textWidgetInfos(reference), this.doc._native.buttonCaptions(reference));
    this.doc._native.updatePushButtonAppearances(reference, layouts);
  }
}
class PDFSignature extends PDFField {
  // pdf-lib never generates signature appearances.
  needsAppearancesUpdate() { return false; }
}

const classes = { Text: PDFTextField, CheckBox: PDFCheckBox, Dropdown: PDFDropdown, OptionList: PDFOptionList, RadioGroup: PDFRadioGroup, Button: PDFButton, Signature: PDFSignature };

function splitFieldName(name) {
  if (name.length === 0) throw new Error('PDF field names must not be empty strings');
  const parts = name.split('.');
  if (parts.includes('')) throw new Error(`Periods in PDF field names must be separated by at least one character: "${name}"`);
  return parts;
}

class PDFForm {
  constructor(document) { this.doc = document; this._dirty = new Set(); document._native.editForm({ action: 'ensure' }); }
  /** pdf-lib's low-level constructor: the document's form. */
  static of(acroForm, document) { return document.getForm(); }
  markFieldAsDirty(fieldRef) { this._dirty.add(this._dirtyKey(fieldRef)); }
  markFieldAsClean(fieldRef) { this._dirty.delete(this._dirtyKey(fieldRef)); }
  fieldIsDirty(fieldRef) { return this._dirty.has(this._dirtyKey(fieldRef)); }
  _dirtyKey(fieldRef) {
    if (fieldRef !== undefined && !(fieldRef instanceof PDFRef)) throw new TypeError('Expected a PDFRef or undefined');
    return fieldRef === undefined ? undefined : key({ id: fieldRef.objectNumber, generation: fieldRef.generationNumber });
  }
  // Field listings are cached until the native document changes; while
  // appearances are regenerated in bulk the listing taken at the start is
  // kept, since appearance updates do not change field names, kinds or values.
  _infos() {
    if (this._frozen) return this._frozen;
    const version = versionOf(this.doc._native);
    if (version === undefined || this._cache?.version !== version) {
      const native = this.doc._native;
      const json = native.formFieldsJson();
      const list = json == null ? native.formFields() : JSON.parse(json);
      const map = new Map();
      const positions = new Map();
      list.forEach((info, index) => { const id = key(info.reference); map.set(id, info); positions.set(id, index); });
      this._cache = { version: versionOf(this.doc._native), list, map, positions, byName: undefined };
    }
    return this._cache;
  }
  _replaceInfo(info) {
    const cache = this._cache;
    const id = info && key(info.reference);
    const index = info ? cache.positions.get(id) ?? -1 : -1;
    if (index < 0) { this._cache = undefined; return; }
    const before = cache.list[index];
    cache.list[index] = info;
    cache.map.set(id, info);
    if (cache.byName && before.name !== info.name) cache.byName = undefined;
    else if (cache.byName && cache.byName.get(info.name) === before) cache.byName.set(info.name, info);
    cache.version = versionOf(this.doc._native);
  }
  // Runs `change`, a native call that changes only the field `reference`:
  // with a current listing, only that field's entry is read again.
  _tracked(reference, change) {
    const current = !this._frozen && this._cache !== undefined && this._cache.version === versionOf(this.doc._native);
    const result = change();
    if (current) this._replaceInfo(this.doc._native.formFieldInfo(reference));
    return result;
  }
  _infoMap() { return this._infos().map; }
  getFields() { return this._infos().list.map(info => new classes[info.kind](this, info)); }
  getFieldMaybe(name) {
    if (typeof name !== 'string') throw new TypeError('Expected field name');
    const cache = this._infos();
    if (!cache.byName) {
      // The first field of each name, as a search of getFields() finds it.
      cache.byName = new Map();
      for (const info of cache.list) if (!cache.byName.has(info.name)) cache.byName.set(info.name, info);
    }
    const info = cache.byName.get(name);
    return info && new classes[info.kind](this, info);
  }
  getField(name) {
    const field = this.getFieldMaybe(name);
    if (!field) throw new errors.NoSuchFieldError(name);
    return field;
  }
  _typed(name, type) {
    const field = this.getField(name);
    if (field.constructor !== type) throw new errors.UnexpectedFieldTypeError(name, type, field);
    return field;
  }
  getTextField(name) { return this._typed(name, PDFTextField); }
  getCheckBox(name) { return this._typed(name, PDFCheckBox); }
  getDropdown(name) { return this._typed(name, PDFDropdown); }
  getOptionList(name) { return this._typed(name, PDFOptionList); }
  getRadioGroup(name) { return this._typed(name, PDFRadioGroup); }
  getButton(name) { return this._typed(name, PDFButton); }
  getSignature(name) { return this._typed(name, PDFSignature); }
  _create(name, kind) {
    if (typeof name !== 'string') throw new TypeError('Expected field name');
    const parts = splitFieldName(name);
    const cache = this._cache;
    const current = !this._frozen && cache !== undefined && cache.version === versionOf(this.doc._native);
    let reference;
    try {
      reference = this.doc._native.createFormField(kind, name);
    } catch (error) {
      if (error?.code === 'FieldAlreadyExists') throw new errors.FieldAlreadyExistsError(this._conflictingPart(parts));
      throw error;
    }
    // A new top-level field is listed last; the listing gains just its entry.
    // (A dotted name can add the field under an existing parent.)
    if (current && parts.length === 1) {
      const info = this.doc._native.formFieldInfo(reference);
      if (info && info.name === name) {
        const id = key(info.reference);
        cache.positions.set(id, cache.list.length);
        cache.list.push(info);
        cache.map.set(id, info);
        if (cache.byName && !cache.byName.has(name)) cache.byName.set(name, info);
        cache.version = versionOf(this.doc._native);
      }
    }
    return this.getField(name);
  }
  // The native graph reports only that a name collides; recover the partial
  // name upstream reports: the first ancestor that is a terminal field, or else
  // the terminal part itself.
  _conflictingPart(parts) {
    const names = new Set(this.getFields().map(field => field.getName()));
    for (let index = 0; index < parts.length - 1; index++) if (names.has(parts.slice(0, index + 1).join('.'))) return parts[index];
    return parts[parts.length - 1];
  }
  createTextField(name) { return this._create(name, 'Text'); }
  createCheckBox(name) { return this._create(name, 'CheckBox'); }
  createRadioGroup(name) { return this._create(name, 'RadioGroup'); }
  createDropdown(name) { return this._create(name, 'Dropdown'); }
  createOptionList(name) { return this._create(name, 'OptionList'); }
  createButton(name) { return this._create(name, 'Button'); }
  removeField(field) {
    if (!(field instanceof PDFField) || field.doc !== this.doc) throw new TypeError('Field belongs to another document');
    const reference = references.get(field);
    this.doc._native.removeFormField(reference);
    this._dirty.delete(key(reference));
  }
  flatten(options = { updateFieldAppearances: true }) {
    if (options.updateFieldAppearances) this.updateFieldAppearances();
    this.doc._native.flattenForm();
    this._dirty.clear();
    // Flattening removes every field.
    this._cache = { version: versionOf(this.doc._native), list: [], map: new Map() };
  }
  hasXFA() { return this.doc._native.formHasXFA(); }
  deleteXFA() { this.doc._native.editForm({ action: 'delete_xfa' }); }
  getDefaultFont() { return this._defaultFont ??= this.doc.embedStandardFont('Helvetica'); }
  updateFieldAppearances(font) {
    if (font !== undefined) this.doc._validateFormFont(font);
    // Nothing marked dirty and no widget lacking an appearance: nothing to
    // generate, so skip building the field listing.
    if (this._dirty.size === 0 && (this._cache === undefined || this._cache.version !== versionOf(this.doc._native)) && !this.doc._native.formNeedsAppearance()) return;
    const snapshot = this._infos();
    const field = info => new classes[info.kind](this, info);
    let defaultFont;
    const fieldFont = () => font ?? (defaultFont ??= this.getDefaultFont());
    this._frozen = snapshot;
    try {
      for (const info of snapshot.list) {
        if (info.kind === 'CheckBox' || info.kind === 'RadioGroup') {
          if (info.needsAppearance) field(info).defaultUpdateAppearances();
          if (info.kind === 'CheckBox') this._dirty.delete(key(info.reference));
        } else if (info.widgetCount === 0 && info.kind !== 'Button') this._dirty.delete(key(info.reference));
        else if (['Text', 'Dropdown', 'OptionList', 'Button'].includes(info.kind)) {
          if (this._dirty.has(key(info.reference)) || info.needsAppearance) field(info).defaultUpdateAppearances(fieldFont());
        }
        // Signatures: pdf-lib never updates their appearances.
      }
    } finally {
      this._frozen = undefined;
    }
  }
}

module.exports = { PDFForm, PDFField, PDFTextField, PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFButton, PDFSignature, TextAlignment, ImageAlignment };
