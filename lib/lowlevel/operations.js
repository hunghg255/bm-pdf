'use strict';
// pdf-lib's operator builders (drawText, drawRectangle, drawCheckBox, ...)
// and the default form field appearance providers. Each returns the same
// PDFOperator sequence as pdf-lib; PDFPage and the form API draw natively.

const ops = require('../core/primitives.js');
const { asNumber } = ops;
const { toRadians, reduceRotation, adjustDimsForRotation, findLastMatch } = require('./utils.js');
const { svgPathToOperators } = require('./svg-path.js');
const { layoutSinglelineText, layoutMultilineText, layoutCombedText } = require('../text/layout.js');

// Colors and their operators live in lib/index.js, which has finished loading
// by the time any of these functions run.
const api = () => require('../index.js');
const zero = { type: 'degrees', angle: 0 };

// The operators of `parts`, without the falsy ones (optional steps).
const sequence = (...parts) => parts.filter(Boolean);

// Fill, stroke, both or neither, as pdf-lib picks them.
const paint = (color, borderColor, borderWidth) => (color && borderWidth ? ops.fillAndStroke() : color ? ops.fill() : borderColor ? ops.stroke() : ops.closePath());

function drawText(line, options) {
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ops.beginText(),
    api().setFillingColor(options.color),
    ops.setFontAndSize(options.font, options.size),
    ops.rotateAndSkewTextRadiansAndTranslate(toRadians(options.rotate), toRadians(options.xSkew), toRadians(options.ySkew), options.x, options.y),
    ops.showText(line),
    ops.endText(),
    ops.popGraphicsState(),
  );
}

function drawLinesOfText(lines, options) {
  const operators = sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ops.beginText(),
    api().setFillingColor(options.color),
    ops.setFontAndSize(options.font, options.size),
    ops.setLineHeight(options.lineHeight),
    ops.rotateAndSkewTextRadiansAndTranslate(toRadians(options.rotate), toRadians(options.xSkew), toRadians(options.ySkew), options.x, options.y),
  );
  for (const line of lines) operators.push(ops.showText(line), ops.nextLine());
  operators.push(ops.endText(), ops.popGraphicsState());
  return operators;
}

// An XObject drawn into the box (x, y, xScale, yScale), rotated then skewed.
function drawXObject(name, options, xScale, yScale) {
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ops.translate(options.x, options.y),
    ops.rotateRadians(toRadians(options.rotate)),
    ops.scale(xScale, yScale),
    ops.skewRadians(toRadians(options.xSkew), toRadians(options.ySkew)),
    ops.drawObject(name),
    ops.popGraphicsState(),
  );
}

const drawImage = (name, options) => drawXObject(name, options, options.width, options.height);
const drawPage = (name, options) => drawXObject(name, options, options.xScale, options.yScale);

function drawLine(options) {
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    options.color && api().setStrokingColor(options.color),
    ops.setLineWidth(options.thickness),
    ops.setDashPattern(options.dashArray ?? [], options.dashPhase ?? 0),
    ops.moveTo(options.start.x, options.start.y),
    options.lineCap && ops.setLineCap(options.lineCap),
    ops.moveTo(options.start.x, options.start.y),
    ops.lineTo(options.end.x, options.end.y),
    ops.stroke(),
    ops.popGraphicsState(),
  );
}

// Color, border width, line cap and dash pattern shared by the shapes.
function shapeStyle(options) {
  return [
    options.color && api().setFillingColor(options.color),
    options.borderColor && api().setStrokingColor(options.borderColor),
    ops.setLineWidth(options.borderWidth),
    options.borderLineCap && ops.setLineCap(options.borderLineCap),
    ops.setDashPattern(options.borderDashArray ?? [], options.borderDashPhase ?? 0),
  ];
}

function drawRectangle(options) {
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ...shapeStyle(options),
    ops.translate(options.x, options.y),
    ops.rotateRadians(toRadians(options.rotate)),
    ops.skewRadians(toRadians(options.xSkew), toRadians(options.ySkew)),
    ops.moveTo(0, 0),
    ops.lineTo(0, options.height),
    ops.lineTo(options.width, options.height),
    ops.lineTo(options.width, 0),
    ops.closePath(),
    paint(options.color, options.borderColor, options.borderWidth),
    ops.popGraphicsState(),
  );
}

// Four Bézier quarter-circles approximating an ellipse.
const KAPPA = 4.0 * ((Math.sqrt(2) - 1.0) / 3.0);

function ellipseCurves(x, y, xScale, yScale) {
  const ox = xScale * KAPPA;
  const oy = yScale * KAPPA;
  const xe = x + xScale * 2;
  const ye = y + yScale * 2;
  const xm = x + xScale;
  const ym = y + yScale;
  return [
    ops.moveTo(x, ym),
    ops.appendBezierCurve(x, ym - oy, xm - ox, y, xm, y),
    ops.appendBezierCurve(xm + ox, y, xe, ym - oy, xe, ym),
    ops.appendBezierCurve(xe, ym + oy, xm + ox, ye, xm, ye),
    ops.appendBezierCurve(xm - ox, ye, x, ym + oy, x, ym),
  ];
}

function drawEllipsePath(config) {
  const xScale = asNumber(config.xScale);
  const yScale = asNumber(config.yScale);
  return [ops.pushGraphicsState(), ...ellipseCurves(asNumber(config.x) - xScale, asNumber(config.y) - yScale, xScale, yScale), ops.popGraphicsState()];
}

function drawEllipse(options) {
  const path = options.rotate === undefined
    ? drawEllipsePath(options)
    : [
      ops.translate(asNumber(options.x), asNumber(options.y)),
      ops.rotateRadians(toRadians(options.rotate)),
      ...ellipseCurves(-asNumber(options.xScale), -asNumber(options.yScale), asNumber(options.xScale), asNumber(options.yScale)),
    ];
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ...shapeStyle(options),
    ...path,
    paint(options.color, options.borderColor, options.borderWidth),
    ops.popGraphicsState(),
  );
}

function drawSvgPath(path, options) {
  return sequence(
    ops.pushGraphicsState(),
    options.graphicsState && ops.setGraphicsState(options.graphicsState),
    ops.translate(options.x, options.y),
    ops.rotateRadians(toRadians(options.rotate ?? zero)),
    options.scale ? ops.scale(options.scale, -options.scale) : ops.scale(1, -1),
    options.color && api().setFillingColor(options.color),
    options.borderColor && api().setStrokingColor(options.borderColor),
    options.borderWidth && ops.setLineWidth(options.borderWidth),
    options.borderLineCap && ops.setLineCap(options.borderLineCap),
    ops.setDashPattern(options.borderDashArray ?? [], options.borderDashPhase ?? 0),
    ...svgPathToOperators(path),
    paint(options.color, options.borderColor, options.borderWidth),
    ops.popGraphicsState(),
  );
}

function drawCheckMark(options) {
  const size = asNumber(options.size);
  const p2x = -1 + 0.75;
  const p2y = -1 + 0.51;
  const p3y = 1 - 0.525;
  const p3x = 1 - 0.31;
  const p1x = -1 + 0.325;
  const p1y = -((p1x - p2x) * (p3x - p2x)) / (p3y - p2y) + p2y;
  return sequence(
    ops.pushGraphicsState(),
    options.color && api().setStrokingColor(options.color),
    ops.setLineWidth(options.thickness),
    ops.translate(options.x, options.y),
    ops.moveTo(p1x * size, p1y * size),
    ops.lineTo(p2x * size, p2y * size),
    ops.lineTo(p3x * size, p3y * size),
    ops.stroke(),
    ops.popGraphicsState(),
  );
}

// Rotates a widget's appearance about its box; other angles are a no-op.
function rotateInPlace({ width, height, rotation }) {
  switch (rotation) {
    case 0: return [ops.translate(0, 0), ops.rotateDegrees(0)];
    case 90: return [ops.translate(width, 0), ops.rotateDegrees(90)];
    case 180: return [ops.translate(width, height), ops.rotateDegrees(180)];
    case 270: return [ops.translate(0, height), ops.rotateDegrees(270)];
    default: return [];
  }
}

const unrotated = { rotate: zero, xSkew: zero, ySkew: zero };

function drawCheckBox(options) {
  const outline = drawRectangle({
    x: options.x, y: options.y, width: options.width, height: options.height,
    borderWidth: options.borderWidth, color: options.color, borderColor: options.borderColor, ...unrotated,
  });
  if (!options.filled) return outline;
  const width = asNumber(options.width);
  const height = asNumber(options.height);
  const mark = drawCheckMark({ x: width / 2, y: height / 2, size: Math.min(width, height) / 2, thickness: options.thickness, color: options.markColor });
  return [ops.pushGraphicsState(), ...outline, ...mark, ops.popGraphicsState()];
}

function drawRadioButton(options) {
  const radius = Math.min(asNumber(options.width), asNumber(options.height)) / 2;
  const outline = drawEllipse({ x: options.x, y: options.y, xScale: radius, yScale: radius, color: options.color, borderColor: options.borderColor, borderWidth: options.borderWidth });
  if (!options.filled) return outline;
  const dot = drawEllipse({ x: options.x, y: options.y, xScale: radius * 0.45, yScale: radius * 0.45, color: options.dotColor, borderColor: undefined, borderWidth: 0 });
  return [ops.pushGraphicsState(), ...outline, ...dot, ops.popGraphicsState()];
}

function drawTextLines(lines, options) {
  const operators = [ops.beginText(), api().setFillingColor(options.color), ops.setFontAndSize(options.font, options.size)];
  for (const { encoded, x, y } of lines) {
    operators.push(ops.rotateAndSkewTextRadiansAndTranslate(toRadians(options.rotate), toRadians(options.xSkew), toRadians(options.ySkew), x, y), ops.showText(encoded));
  }
  operators.push(ops.endText());
  return operators;
}

function background(options) {
  return drawRectangle({
    x: asNumber(options.x), y: asNumber(options.y), width: asNumber(options.width), height: asNumber(options.height),
    borderWidth: options.borderWidth, color: options.color, borderColor: options.borderColor, ...unrotated,
  });
}

const textOptions = options => ({ color: options.textColor, font: options.font, size: options.fontSize, ...unrotated });

function drawButton(options) {
  return [ops.pushGraphicsState(), ...background(options), ...drawTextLines(options.textLines, textOptions(options)), ops.popGraphicsState()];
}

// The area inside the border and padding, as a clipping path.
function clipInside(options) {
  const inset = asNumber(options.borderWidth) / 2 + asNumber(options.padding);
  const x = asNumber(options.x) + inset;
  const y = asNumber(options.y) + inset;
  const width = asNumber(options.width) - inset * 2;
  const height = asNumber(options.height) - inset * 2;
  return [ops.moveTo(x, y), ops.lineTo(x, y + height), ops.lineTo(x + width, y + height), ops.lineTo(x + width, y), ops.closePath(), ops.clip(), ops.endPath()];
}

const markedText = options => [ops.beginMarkedContent('Tx'), ops.pushGraphicsState(), ...drawTextLines(options.textLines, textOptions(options)), ops.popGraphicsState(), ops.endMarkedContent()];

function drawTextField(options) {
  return [ops.pushGraphicsState(), ...background(options), ...clipInside(options), ...markedText(options), ops.popGraphicsState()];
}

function drawOptionList(options) {
  const lineHeight = asNumber(options.lineHeight);
  const padding = asNumber(options.padding);
  const highlights = options.selectedLines.flatMap(index => {
    const line = options.textLines[index];
    return drawRectangle({
      x: line.x - padding,
      y: line.y - (lineHeight - line.height) / 2,
      width: asNumber(options.width) - asNumber(options.borderWidth),
      height: line.height + (lineHeight - line.height) / 2,
      borderWidth: 0, color: options.selectedColor, borderColor: undefined, ...unrotated,
    });
  });
  return [ops.pushGraphicsState(), ...background(options), ...highlights, ...clipInside(options), ...markedText(options), ops.popGraphicsState()];
}

// ------------------------------------------------------------ appearances

const normalizeAppearance = appearance => ('normal' in appearance ? appearance : { normal: appearance });

const sizePattern = /\/([^\0\t\n\f\r\ ]+)[\0\t\n\f\r\ ]+(\d*\.\d+|\d+)[\0\t\n\f\r\ ]+Tf/;
const colorPattern = /(\d*\.\d+|\d+)[\0\t\n\f\r\ ]*(\d*\.\d+|\d+)?[\0\t\n\f\r\ ]*(\d*\.\d+|\d+)?[\0\t\n\f\r\ ]*(\d*\.\d+|\d+)?[\0\t\n\f\r\ ]+(g|rg|k)/;

// The font size of the last Tf operator of a /DA string.
function defaultFontSize(field) {
  const match = findLastMatch(field.getDefaultAppearance() ?? '', sizePattern).match ?? [];
  const size = Number(match[2]);
  return Number.isFinite(size) ? size : undefined;
}

// The color of the last g, rg or k operator of a /DA string.
function defaultColor(field) {
  const [, c1, c2, c3, c4, space] = findLastMatch(field.getDefaultAppearance() ?? '', colorPattern).match ?? [];
  const { grayscale, rgb, cmyk } = api();
  if (space === 'g' && c1) return grayscale(Number(c1));
  if (space === 'rg' && c1 && c2 && c3) return rgb(Number(c1), Number(c2), Number(c3));
  if (space === 'k' && c1 && c2 && c3 && c4) return cmyk(Number(c1), Number(c2), Number(c3), Number(c4));
  return undefined;
}

function updateDefaultAppearance(field, color, font, fontSize = 0) {
  field.setDefaultAppearance([api().setFillingColor(color).toString(), ops.setFontAndSize(font?.name ?? 'dummy__noop', fontSize).toString()].join('\n'));
}

// What every provider reads from the widget: its colors, border, rotation
// and size, and the default text color and size of the widget or field.
function widgetStyle(field, widget) {
  const { rgb, componentsToColor } = api();
  const characteristics = widget.getAppearanceCharacteristics();
  const borderWidth = widget.getBorderStyle()?.getWidth() ?? 0;
  const rectangle = widget.getRectangle();
  const rotation = reduceRotation(characteristics?.getRotation());
  const widgetColor = defaultColor(widget);
  const widgetFontSize = defaultFontSize(widget);
  return {
    characteristics,
    borderWidth,
    ...adjustDimsForRotation(rectangle, rotation),
    rotate: rotateInPlace({ ...rectangle, rotation }),
    borderColor: componentsToColor(characteristics?.getBorderColor()),
    normalBackground: componentsToColor(characteristics?.getBackgroundColor()),
    downBackground: componentsToColor(characteristics?.getBackgroundColor(), 0.8),
    textColor: widgetColor ?? defaultColor(field.acroField) ?? rgb(0, 0, 0),
    fontSize: widgetFontSize ?? defaultFontSize(field.acroField),
    // The /DA to update: the widget's when it sets a color or size.
    appearanceOwner: widgetColor || widgetFontSize !== undefined ? widget : field.acroField,
    colorOwner: widgetColor ? widget : field.acroField,
  };
}

// On and off states, normal and down, of a check box or radio button.
function toggleAppearances(style, draw, options) {
  const states = color => ({
    on: [...style.rotate, ...draw({ ...options, color, filled: true })],
    off: [...style.rotate, ...draw({ ...options, color, filled: false })],
  });
  return { normal: states(style.normalBackground), down: states(style.downBackground) };
}

function defaultCheckBoxAppearanceProvider(checkBox, widget) {
  const style = widgetStyle(checkBox, widget);
  updateDefaultAppearance(style.colorOwner, style.textColor);
  const { borderWidth, width, height } = style;
  return toggleAppearances(style, drawCheckBox, {
    x: borderWidth / 2, y: borderWidth / 2, width: width - borderWidth, height: height - borderWidth,
    thickness: 1.5, borderWidth, borderColor: style.borderColor ?? api().rgb(0, 0, 0), markColor: style.textColor,
  });
}

function defaultRadioGroupAppearanceProvider(radioGroup, widget) {
  const style = widgetStyle(radioGroup, widget);
  updateDefaultAppearance(style.colorOwner, style.textColor);
  const { borderWidth, width, height } = style;
  return toggleAppearances(style, drawRadioButton, {
    x: width / 2, y: height / 2, width: width - borderWidth, height: height - borderWidth,
    borderWidth, borderColor: style.borderColor ?? api().rgb(0, 0, 0), dotColor: style.textColor,
  });
}

// Options for drawButton, drawTextField and drawOptionList.
function boxOptions(style, font, fontSize) {
  const { borderWidth, width, height } = style;
  return {
    x: borderWidth / 2, y: borderWidth / 2, width: width - borderWidth, height: height - borderWidth,
    borderWidth, borderColor: style.borderColor, textColor: style.textColor, font: font.name, fontSize,
  };
}

const textBounds = (style, padding) => ({
  x: style.borderWidth + padding,
  y: style.borderWidth + padding,
  width: style.width - (style.borderWidth + padding) * 2,
  height: style.height - (style.borderWidth + padding) * 2,
});

function defaultButtonAppearanceProvider(button, widget, font) {
  const style = widgetStyle(button, widget);
  const captions = style.characteristics?.getCaptions();
  const normalText = captions?.normal ?? '';
  const downText = captions?.down ?? normalText ?? '';
  const { borderWidth, width, height } = style;
  const bounds = { x: borderWidth, y: borderWidth, width: width - borderWidth * 2, height: height - borderWidth * 2 };
  const layout = text => layoutSinglelineText(text, { alignment: 1, fontSize: style.fontSize, font, bounds });
  const normal = layout(normalText);
  const down = layout(downText);
  const fontSize = Math.min(normal.fontSize, down.fontSize);
  updateDefaultAppearance(style.appearanceOwner, style.textColor, font, fontSize);
  const options = boxOptions(style, font, fontSize);
  return {
    normal: [...style.rotate, ...drawButton({ ...options, color: style.normalBackground, textLines: [normal.line] })],
    down: [...style.rotate, ...drawButton({ ...options, color: style.downBackground, textLines: [down.line] })],
  };
}

function defaultTextFieldAppearanceProvider(textField, widget, font) {
  const style = widgetStyle(textField, widget);
  const text = textField.getText() ?? '';
  const padding = textField.isCombed() ? 0 : 1;
  const bounds = textBounds(style, padding);
  let textLines;
  let fontSize;
  if (textField.isMultiline()) {
    const layout = layoutMultilineText(text, { alignment: textField.getAlignment(), fontSize: style.fontSize, font, bounds });
    textLines = layout.lines;
    fontSize = layout.fontSize;
  } else if (textField.isCombed()) {
    const layout = layoutCombedText(text, { fontSize: style.fontSize, font, bounds, cellCount: textField.getMaxLength() ?? 0 });
    textLines = layout.cells;
    fontSize = layout.fontSize;
  } else {
    const layout = layoutSinglelineText(text, { alignment: textField.getAlignment(), fontSize: style.fontSize, font, bounds });
    textLines = [layout.line];
    fontSize = layout.fontSize;
  }
  updateDefaultAppearance(style.appearanceOwner, style.textColor, font, fontSize);
  return [...style.rotate, ...drawTextField({ ...boxOptions(style, font, fontSize), color: style.normalBackground, textLines, padding })];
}

function defaultDropdownAppearanceProvider(dropdown, widget, font) {
  const style = widgetStyle(dropdown, widget);
  const text = dropdown.getSelected()[0] ?? '';
  const { line, fontSize } = layoutSinglelineText(text, { alignment: 0, fontSize: style.fontSize, font, bounds: textBounds(style, 1) });
  updateDefaultAppearance(style.appearanceOwner, style.textColor, font, fontSize);
  return [...style.rotate, ...drawTextField({ ...boxOptions(style, font, fontSize), color: style.normalBackground, textLines: [line], padding: 1 })];
}

function defaultOptionListAppearanceProvider(optionList, widget, font) {
  const style = widgetStyle(optionList, widget);
  const options = optionList.getOptions();
  const selected = optionList.getSelected();
  if (optionList.isSorted()) options.sort();
  const { lines, fontSize, lineHeight } = layoutMultilineText(options.join('\n'), { alignment: 0, fontSize: style.fontSize, font, bounds: textBounds(style, 1) });
  const selectedLines = [];
  lines.forEach((line, index) => {
    if (selected.includes(line.text)) selectedLines.push(index);
  });
  updateDefaultAppearance(style.appearanceOwner, style.textColor, font, fontSize);
  return [...style.rotate, ...drawOptionList({
    ...boxOptions(style, font, fontSize), color: style.normalBackground, textLines: lines, lineHeight,
    selectedColor: api().rgb(153 / 255, 193 / 255, 218 / 255), selectedLines, padding: 1,
  })];
}

module.exports = {
  drawText, drawLinesOfText, drawImage, drawPage, drawLine, drawRectangle, drawEllipsePath, drawEllipse, drawSvgPath, drawCheckMark,
  rotateInPlace, drawCheckBox, drawRadioButton, drawButton, drawTextLines, drawTextField, drawOptionList,
  normalizeAppearance, defaultCheckBoxAppearanceProvider, defaultRadioGroupAppearanceProvider, defaultButtonAppearanceProvider,
  defaultTextFieldAppearanceProvider, defaultDropdownAppearanceProvider, defaultOptionListAppearanceProvider,
};
