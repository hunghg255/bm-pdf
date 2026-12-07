'use strict';
// pdf-lib's interactive form dictionaries (PDFAcroForm and the PDFAcro*
// field classes), written for bm-pdf.

const { PDFName, PDFNumber, PDFRef, PDFString, PDFHexString } = require('../core/primitives.js');
const { PDFArray, PDFDict } = require('../core/collections.js');
const { AcroButtonFlags, AcroChoiceFlags } = require('../core/enums.js');
const { IndexOutOfBoundsError, InvalidAcroFieldValueError, MultiSelectValueError, MissingDAEntryError, MissingTfOperatorError } = require('../core/errors.js');
const { PDFWidgetAnnotation, flagMethods } = require('./annotations.js');
const { findLastMatch } = require('./utils.js');

const name = PDFName.of;
const isText = value => value instanceof PDFString || value instanceof PDFHexString;

// A font name and optional size followed by the Tf operator.
const tfPattern = /\/([^\0\t\n\f\r\ ]+)[\0\t\n\f\r\ ]*(\d*\.\d+|\d+)?[\0\t\n\f\r\ ]+Tf/;

// Walks /Parent links from `dict` until `key` is found.
function inheritedEntry(dict, key) {
  for (let node = dict, depth = 0; node && depth < 1000; node = node.lookupMaybe(name('Parent'), PDFDict), depth++) {
    const value = node.get(key);
    if (value) return value;
  }
  return undefined;
}

class PDFAcroField {
  constructor(dict, ref) {
    this.dict = dict;
    this.ref = ref;
  }

  T() { return this.dict.lookupMaybe(name('T'), PDFString, PDFHexString); }
  Ff() { return this.dict.context.lookupMaybe(this.getInheritableAttribute(name('Ff')), PDFNumber); }
  V() { return this.dict.context.lookup(this.getInheritableAttribute(name('V'))); }
  Kids() { return this.dict.lookupMaybe(name('Kids'), PDFArray); }

  DA() {
    const value = this.dict.lookup(name('DA'));
    return isText(value) ? value : undefined;
  }

  setKids(kids) { this.dict.set(name('Kids'), this.dict.context.obj(kids)); }

  getParent() {
    const parentRef = this.dict.get(name('Parent'));
    if (!(parentRef instanceof PDFRef)) return undefined;
    return new PDFAcroField(this.dict.lookup(name('Parent'), PDFDict), parentRef);
  }

  setParent(parent) {
    if (parent) this.dict.set(name('Parent'), parent);
    else this.dict.delete(name('Parent'));
  }

  getFullyQualifiedName() {
    const parent = this.getParent();
    return parent ? `${parent.getFullyQualifiedName()}.${this.getPartialName()}` : this.getPartialName();
  }

  getPartialName() { return this.T()?.decodeText(); }

  setPartialName(partialName) {
    if (partialName) this.dict.set(name('T'), PDFHexString.fromText(partialName));
    else this.dict.delete(name('T'));
  }

  setDefaultAppearance(appearance) { this.dict.set(name('DA'), PDFString.of(appearance)); }

  getDefaultAppearance() {
    const appearance = this.DA();
    return appearance instanceof PDFHexString ? appearance.decodeText() : appearance?.asString();
  }

  // Rewrites the size of the last Tf operator in /DA.
  setFontSize(fontSize) {
    const fieldName = this.getFullyQualifiedName() ?? '';
    const appearance = this.getDefaultAppearance();
    if (!appearance) throw new MissingDAEntryError(fieldName);
    const { match, pos } = findLastMatch(appearance, tfPattern);
    if (!match) throw new MissingTfOperatorError(fieldName);
    const before = appearance.slice(0, pos - match[0].length);
    const after = pos <= appearance.length ? appearance.slice(pos) : '';
    this.setDefaultAppearance(`${before} /${match[1]} ${fontSize} Tf ${after}`);
  }

  getFlags() { return this.Ff()?.asNumber() ?? 0; }
  setFlags(flags) { this.dict.set(name('Ff'), PDFNumber.of(flags)); }

  getInheritableAttribute(key) {
    let found;
    this.ascend(node => {
      if (!found) found = node.dict.get(key);
    });
    return found;
  }

  ascend(visitor) {
    visitor(this);
    const parent = this.getParent();
    if (parent) parent.ascend(visitor);
  }
}
Object.assign(PDFAcroField.prototype, flagMethods);

class PDFAcroNonTerminal extends PDFAcroField {
  static fromDict(dict, ref) { return new PDFAcroNonTerminal(dict, ref); }

  static create(context) {
    const dict = context.obj({});
    return new PDFAcroNonTerminal(dict, context.register(dict));
  }

  addField(field) { this.normalizedEntries().Kids.push(field); }

  normalizedEntries() {
    let kids = this.Kids();
    if (!kids) {
      kids = this.dict.context.obj([]);
      this.dict.set(name('Kids'), kids);
    }
    return { Kids: kids };
  }
}

class PDFAcroTerminal extends PDFAcroField {
  static fromDict(dict, ref) { return new PDFAcroTerminal(dict, ref); }

  FT() { return this.dict.context.lookup(this.getInheritableAttribute(name('FT')), PDFName); }

  // The field's widgets: its kids, or the field itself when it has none.
  getWidgets() {
    const kids = this.Kids();
    if (!kids) return [PDFWidgetAnnotation.fromDict(this.dict)];
    const widgets = [];
    for (let index = 0; index < kids.size(); index++) widgets.push(PDFWidgetAnnotation.fromDict(kids.lookup(index, PDFDict)));
    return widgets;
  }

  addWidget(ref) { this.normalizedEntries().Kids.push(ref); }

  removeWidget(index) {
    const kids = this.Kids();
    if (!kids) {
      if (index !== 0) throw new IndexOutOfBoundsError(index, 0, 0);
      this.setKids([]);
    } else {
      if (index < 0 || index > kids.size()) throw new IndexOutOfBoundsError(index, 0, kids.size());
      kids.remove(index);
    }
  }

  // A field that is its own widget gets a /Kids array holding itself.
  normalizedEntries() {
    let kids = this.Kids();
    if (!kids) {
      kids = this.dict.context.obj([this.ref]);
      this.dict.set(name('Kids'), kids);
    }
    return { Kids: kids };
  }
}

class PDFAcroButton extends PDFAcroTerminal {
  Opt() { return this.dict.lookupMaybe(name('Opt'), PDFString, PDFHexString, PDFArray); }
  setOpt(opt) { this.dict.set(name('Opt'), this.dict.context.obj(opt)); }

  getExportValues() {
    const opt = this.Opt();
    if (!opt) return undefined;
    if (isText(opt)) return [opt];
    const exportValues = [];
    for (let index = 0; index < opt.size(); index++) {
      const value = opt.lookup(index);
      if (isText(value)) exportValues.push(value);
    }
    return exportValues;
  }

  removeExportValue(index) {
    const opt = this.Opt();
    if (!opt) return;
    if (isText(opt)) {
      if (index !== 0) throw new IndexOutOfBoundsError(index, 0, 0);
      this.setOpt([]);
    } else {
      if (index < 0 || index > opt.size()) throw new IndexOutOfBoundsError(index, 0, opt.size());
      opt.remove(index);
    }
  }

  // One /Opt entry per widget: the existing export value, else the
  // widget's on-state name.
  normalizeExportValues() {
    const exportValues = this.getExportValues() ?? [];
    const opt = this.getWidgets().map((widget, index) => exportValues[index] ?? PDFHexString.fromText(widget.getOnValue()?.decodeText() ?? ''));
    this.setOpt(opt);
  }

  addOpt(opt, useExistingOptIdx) {
    this.normalizeExportValues();
    const text = opt.decodeText();
    let existing;
    if (useExistingOptIdx) {
      (this.getExportValues() ?? []).forEach((value, index) => {
        if (value.decodeText() === text) existing = index;
      });
    }
    const options = this.Opt();
    options.push(opt);
    return existing ?? options.size() - 1;
  }

  addWidgetWithOpt(widget, opt, useExistingOptIdx) {
    const index = this.addOpt(opt, useExistingOptIdx);
    this.addWidget(widget);
    return name(String(index));
  }
}

// Shared by check boxes and radio groups: /V plus each widget's /AS.
function setButtonValue(field, value) {
  field.dict.set(name('V'), value);
  for (const widget of field.getWidgets()) widget.setAppearanceState(widget.getOnValue() === value ? value : name('Off'));
}

function buttonValue(field) {
  const value = field.V();
  return value instanceof PDFName ? value : name('Off');
}

class PDFAcroCheckBox extends PDFAcroButton {
  static fromDict(dict, ref) { return new PDFAcroCheckBox(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Btn', Kids: [] });
    return new PDFAcroCheckBox(dict, context.register(dict));
  }

  setValue(value) {
    const onValue = this.getOnValue() ?? name('Yes');
    if (value !== onValue && value !== name('Off')) throw new InvalidAcroFieldValueError();
    setButtonValue(this, value);
  }

  getValue() { return buttonValue(this); }
  getOnValue() { return this.getWidgets()[0]?.getOnValue(); }
}

class PDFAcroRadioButton extends PDFAcroButton {
  static fromDict(dict, ref) { return new PDFAcroRadioButton(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Btn', Ff: AcroButtonFlags.Radio, Kids: [] });
    return new PDFAcroRadioButton(dict, context.register(dict));
  }

  setValue(value) {
    if (!this.getOnValues().includes(value) && value !== name('Off')) throw new InvalidAcroFieldValueError();
    setButtonValue(this, value);
  }

  getValue() { return buttonValue(this); }

  getOnValues() {
    const onValues = [];
    for (const widget of this.getWidgets()) {
      const onValue = widget.getOnValue();
      if (onValue) onValues.push(onValue);
    }
    return onValues;
  }
}

class PDFAcroPushButton extends PDFAcroButton {
  static fromDict(dict, ref) { return new PDFAcroPushButton(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Btn', Ff: AcroButtonFlags.PushButton, Kids: [] });
    return new PDFAcroPushButton(dict, context.register(dict));
  }
}

class PDFAcroChoice extends PDFAcroTerminal {
  setValues(values) {
    if (this.hasFlag(AcroChoiceFlags.Combo) && !this.hasFlag(AcroChoiceFlags.Edit) && !this.valuesAreValid(values)) throw new InvalidAcroFieldValueError();
    if (values.length === 0) this.dict.delete(name('V'));
    if (values.length === 1) this.dict.set(name('V'), values[0]);
    if (values.length > 1) {
      if (!this.hasFlag(AcroChoiceFlags.MultiSelect)) throw new MultiSelectValueError();
      this.dict.set(name('V'), this.dict.context.obj(values));
    }
    this.updateSelectedIndices(values);
  }

  optionIndex(text, options) { return options.findIndex(option => text === (option.display || option.value).decodeText()); }

  valuesAreValid(values) {
    const options = this.getOptions();
    return values.every(value => this.optionIndex(value.decodeText(), options) !== -1);
  }

  updateSelectedIndices(values) {
    if (values.length > 1) {
      const options = this.getOptions();
      const indices = values.map(value => this.optionIndex(value.decodeText(), options));
      this.dict.set(name('I'), this.dict.context.obj(indices.sort()));
    } else {
      this.dict.delete(name('I'));
    }
  }

  getValues() {
    const value = this.V();
    if (isText(value)) return [value];
    if (!(value instanceof PDFArray)) return [];
    const values = [];
    for (let index = 0; index < value.size(); index++) {
      const item = value.lookup(index);
      if (isText(item)) values.push(item);
    }
    return values;
  }

  Opt() { return this.dict.lookupMaybe(name('Opt'), PDFString, PDFHexString, PDFArray); }

  setOptions(options) {
    const opt = options.map(({ value, display }) => this.dict.context.obj([value, display || value]));
    this.dict.set(name('Opt'), this.dict.context.obj(opt));
  }

  getOptions() {
    const opt = this.Opt();
    if (isText(opt)) return [{ value: opt, display: opt }];
    if (!(opt instanceof PDFArray)) return [];
    const options = [];
    for (let index = 0; index < opt.size(); index++) {
      const item = opt.lookup(index);
      if (isText(item)) options.push({ value: item, display: item });
      if (item instanceof PDFArray && item.size() > 0) {
        const value = item.lookup(0, PDFString, PDFHexString);
        options.push({ value, display: item.lookupMaybe(1, PDFString, PDFHexString) || value });
      }
    }
    return options;
  }
}

class PDFAcroComboBox extends PDFAcroChoice {
  static fromDict(dict, ref) { return new PDFAcroComboBox(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Ch', Ff: AcroChoiceFlags.Combo, Kids: [] });
    return new PDFAcroComboBox(dict, context.register(dict));
  }
}

class PDFAcroListBox extends PDFAcroChoice {
  static fromDict(dict, ref) { return new PDFAcroListBox(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Ch', Kids: [] });
    return new PDFAcroListBox(dict, context.register(dict));
  }
}

class PDFAcroText extends PDFAcroTerminal {
  static fromDict(dict, ref) { return new PDFAcroText(dict, ref); }

  static create(context) {
    const dict = context.obj({ FT: 'Tx', Kids: [] });
    return new PDFAcroText(dict, context.register(dict));
  }

  MaxLen() {
    const value = this.dict.lookup(name('MaxLen'));
    return value instanceof PDFNumber ? value : undefined;
  }

  Q() {
    const value = this.dict.lookup(name('Q'));
    return value instanceof PDFNumber ? value : undefined;
  }

  setMaxLength(maxLength) { this.dict.set(name('MaxLen'), PDFNumber.of(maxLength)); }
  removeMaxLength() { this.dict.delete(name('MaxLen')); }
  getMaxLength() { return this.MaxLen()?.asNumber(); }
  setQuadding(quadding) { this.dict.set(name('Q'), PDFNumber.of(quadding)); }
  getQuadding() { return this.Q()?.asNumber(); }
  setValue(value) { this.dict.set(name('V'), value); }
  removeValue() { this.dict.delete(name('V')); }

  getValue() {
    const value = this.V();
    return isText(value) ? value : undefined;
  }
}

class PDFAcroSignature extends PDFAcroTerminal {
  static fromDict(dict, ref) { return new PDFAcroSignature(dict, ref); }
}

// A field is non-terminal when one of its kids has a partial name (/T).
function isNonTerminal(dict) {
  const kids = dict.lookup(name('Kids'));
  if (!(kids instanceof PDFArray)) return false;
  for (let index = 0; index < kids.size(); index++) {
    const kid = kids.lookup(index);
    if (kid instanceof PDFDict && kid.has(name('T'))) return true;
  }
  return false;
}

function inheritedFlags(dict) {
  return dict.context.lookupMaybe(inheritedEntry(dict, name('Ff')), PDFNumber)?.asNumber() ?? 0;
}

function createPDFAcroTerminal(dict, ref) {
  const type = dict.context.lookup(inheritedEntry(dict, name('FT')), PDFName);
  if (type === name('Btn')) {
    const flags = inheritedFlags(dict);
    if (flags & AcroButtonFlags.PushButton) return PDFAcroPushButton.fromDict(dict, ref);
    if (flags & AcroButtonFlags.Radio) return PDFAcroRadioButton.fromDict(dict, ref);
    return PDFAcroCheckBox.fromDict(dict, ref);
  }
  if (type === name('Ch')) return inheritedFlags(dict) & AcroChoiceFlags.Combo ? PDFAcroComboBox.fromDict(dict, ref) : PDFAcroListBox.fromDict(dict, ref);
  if (type === name('Tx')) return PDFAcroText.fromDict(dict, ref);
  if (type === name('Sig')) return PDFAcroSignature.fromDict(dict, ref);
  return PDFAcroTerminal.fromDict(dict, ref);
}

const createPDFAcroField = (dict, ref) => (isNonTerminal(dict) ? PDFAcroNonTerminal.fromDict(dict, ref) : createPDFAcroTerminal(dict, ref));

function createPDFAcroFields(kids) {
  if (!kids) return [];
  const fields = [];
  for (let index = 0; index < kids.size(); index++) {
    const ref = kids.get(index);
    const dict = kids.lookup(index);
    if (ref instanceof PDFRef && dict instanceof PDFDict) fields.push([createPDFAcroField(dict, ref), ref]);
  }
  return fields;
}

class PDFAcroForm {
  static fromDict(dict) { return new PDFAcroForm(dict); }
  static create(context) { return new PDFAcroForm(context.obj({ Fields: [] })); }

  constructor(dict) { this.dict = dict; }

  Fields() {
    const fields = this.dict.lookup(name('Fields'));
    return fields instanceof PDFArray ? fields : undefined;
  }

  getFields() {
    const { Fields } = this.normalizedEntries();
    const fields = [];
    for (let index = 0; index < Fields.size(); index++) {
      const ref = Fields.get(index);
      fields.push([createPDFAcroField(Fields.lookup(index, PDFDict), ref), ref]);
    }
    return fields;
  }

  // Every field of the form, parents before their kids.
  getAllFields() {
    const all = [];
    const visit = fields => {
      for (const field of fields) {
        all.push(field);
        if (field[0] instanceof PDFAcroNonTerminal) visit(createPDFAcroFields(field[0].Kids()));
      }
    };
    visit(this.getFields());
    return all;
  }

  addField(field) { this.normalizedEntries().Fields.push(field); }

  // Removes the field from its parent's /Kids (or /Fields), and parents that
  // are left without kids.
  removeField(field) {
    const parent = field.getParent();
    const fields = parent === undefined ? this.normalizedEntries().Fields : parent.Kids();
    const index = fields?.indexOf(field.ref);
    if (fields === undefined || index === undefined) throw new Error(`Tried to remove inexistent field ${field.getFullyQualifiedName()}`);
    fields.remove(index);
    if (parent !== undefined && fields.size() === 0) this.removeField(parent);
  }

  normalizedEntries() {
    let fields = this.Fields();
    if (!fields) {
      fields = this.dict.context.obj([]);
      this.dict.set(name('Fields'), fields);
    }
    return { Fields: fields };
  }
}

module.exports = {
  PDFAcroField, PDFAcroNonTerminal, PDFAcroTerminal, PDFAcroButton, PDFAcroCheckBox, PDFAcroRadioButton, PDFAcroPushButton,
  PDFAcroChoice, PDFAcroComboBox, PDFAcroListBox, PDFAcroText, PDFAcroSignature, PDFAcroForm,
  createPDFAcroField, createPDFAcroFields,
};
