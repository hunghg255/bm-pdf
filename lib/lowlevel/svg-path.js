'use strict';
// pdf-lib's svgPathToOperators: an SVG path ("M 0 0 L 10 10 ...") as PDF
// path construction operators. Matches pdf-lib's output exactly, including
// how it tokenizes numbers and the control point it keeps after an arc.

const { moveTo, lineTo, appendBezierCurve, appendQuadraticCurve, closePath } = require('../core/primitives.js');

const argumentCounts = { A: 7, a: 7, C: 6, c: 6, H: 1, h: 1, L: 2, l: 2, M: 2, m: 2, Q: 4, q: 4, S: 4, s: 4, T: 2, t: 2, V: 1, v: 1, Z: 0, z: 0 };

// Splits a path into commands with numeric arguments. Extra argument groups
// repeat the command (after a move, as a line).
function parse(path) {
  const commands = [];
  let command;
  let args = [];
  let token = '';
  let sawPeriod = false;
  let count = 0;
  const finishArgument = () => {
    if (args.length === count) {
      commands.push({ command, args });
      args = [+token];
      if (command === 'M') command = 'L';
      if (command === 'm') command = 'l';
    } else {
      args.push(+token);
    }
  };
  for (const character of path) {
    if (Object.hasOwn(argumentCounts, character)) {
      count = argumentCounts[character];
      if (command) {
        if (token.length > 0) args.push(+token);
        commands.push({ command, args });
        args = [];
        token = '';
        sawPeriod = false;
      }
      command = character;
    } else if (character === ' ' || character === ',' || (character === '-' && token.length > 0 && token[token.length - 1] !== 'e') || (character === '.' && sawPeriod)) {
      if (token.length === 0) continue;
      finishArgument();
      sawPeriod = character === '.';
      token = character === '-' || character === '.' ? character : '';
    } else {
      token += character;
      if (character === '.') sawPeriod = true;
    }
  }
  if (token.length > 0) finishArgument();
  commands.push({ command, args });
  return commands;
}

// Converts parsed commands, tracking the current point (cx, cy), the last
// control point (px, py; null after non-curves) and the subpath start.
class PathState {
  constructor() {
    this.cx = 0;
    this.cy = 0;
    this.px = 0;
    this.py = 0;
    this.sx = 0;
    this.sy = 0;
  }

  // Reflection of the last control point, or the current point.
  reflected() {
    if (this.px === null || this.py === null) return [this.cx, this.cy];
    return [this.cx - (this.px - this.cx), this.cy - (this.py - this.cy)];
  }

  run(command, a) {
    switch (command) {
      case 'M': case 'm': {
        if (command === 'm') {
          this.cx += a[0];
          this.cy += a[1];
        } else {
          [this.cx, this.cy] = a;
        }
        this.px = this.py = null;
        this.sx = this.cx;
        this.sy = this.cy;
        return moveTo(this.cx, this.cy);
      }
      case 'C': {
        [, , this.px, this.py, this.cx, this.cy] = a;
        return appendBezierCurve(a[0], a[1], a[2], a[3], a[4], a[5]);
      }
      case 'c': {
        const { cx, cy } = this;
        const operator = appendBezierCurve(a[0] + cx, a[1] + cy, a[2] + cx, a[3] + cy, a[4] + cx, a[5] + cy);
        this.px = cx + a[2];
        this.py = cy + a[3];
        this.cx += a[4];
        this.cy += a[5];
        return operator;
      }
      case 'S': case 's': {
        if (this.px === null || this.py === null) {
          this.px = this.cx;
          this.py = this.cy;
        }
        const [x1, y1] = this.reflected();
        const dx = command === 's' ? this.cx : 0;
        const dy = command === 's' ? this.cy : 0;
        const operator = appendBezierCurve(x1, y1, dx + a[0], dy + a[1], dx + a[2], dy + a[3]);
        this.px = dx + a[0];
        this.py = dy + a[1];
        this.cx = dx + a[2];
        this.cy = dy + a[3];
        return operator;
      }
      case 'Q': {
        [this.px, this.py, this.cx, this.cy] = a;
        return appendQuadraticCurve(a[0], a[1], this.cx, this.cy);
      }
      case 'q': {
        const { cx, cy } = this;
        const operator = appendQuadraticCurve(a[0] + cx, a[1] + cy, a[2] + cx, a[3] + cy);
        this.px = cx + a[0];
        this.py = cy + a[1];
        this.cx += a[2];
        this.cy += a[3];
        return operator;
      }
      case 'T': case 't': {
        [this.px, this.py] = this.reflected();
        if (command === 't') {
          const operator = appendQuadraticCurve(this.px, this.py, this.cx + a[0], this.cy + a[1]);
          this.cx += a[0];
          this.cy += a[1];
          return operator;
        }
        const operator = appendQuadraticCurve(this.px, this.py, a[0], a[1]);
        [this.px, this.py] = this.reflected();
        [this.cx, this.cy] = a;
        return operator;
      }
      case 'A': case 'a': {
        if (command === 'a') {
          a[5] += this.cx;
          a[6] += this.cy;
        }
        const operators = this.arc(a);
        this.cx = a[5];
        this.cy = a[6];
        return operators;
      }
      case 'L': case 'l': case 'H': case 'h': case 'V': case 'v': {
        if (command === 'L') [this.cx, this.cy] = a;
        else if (command === 'l') {
          this.cx += a[0];
          this.cy += a[1];
        } else if (command === 'H') this.cx = a[0];
        else if (command === 'h') this.cx += a[0];
        else if (command === 'V') this.cy = a[0];
        else this.cy += a[0];
        this.px = this.py = null;
        return lineTo(this.cx, this.cy);
      }
      case 'Z': case 'z': {
        this.cx = this.sx;
        this.cy = this.sy;
        return closePath();
      }
      default: return undefined;
    }
  }

  // An elliptical arc from the current point as Bézier curves of at most a
  // quarter turn each. Like pdf-lib, leaves the half-chord vector in px/py.
  arc([rx, ry, rotation, large, sweep, ex, ey]) {
    const ox = this.cx;
    const oy = this.cy;
    const theta = rotation * (Math.PI / 180);
    const sin = Math.sin(theta);
    const cos = Math.cos(theta);
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    this.px = cos * (ox - ex) * 0.5 + sin * (oy - ey) * 0.5;
    this.py = cos * (oy - ey) * 0.5 - sin * (ox - ex) * 0.5;
    let lambda = (this.px * this.px) / (rx * rx) + (this.py * this.py) / (ry * ry);
    if (lambda > 1) {
      lambda = Math.sqrt(lambda);
      rx *= lambda;
      ry *= lambda;
    }
    const a00 = cos / rx;
    const a01 = sin / rx;
    const a10 = -sin / ry;
    const a11 = cos / ry;
    const x0 = a00 * ox + a01 * oy;
    const y0 = a10 * ox + a11 * oy;
    const x1 = a00 * ex + a01 * ey;
    const y1 = a10 * ex + a11 * ey;
    const d = (x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0);
    let factor = Math.sqrt(Math.max(1 / d - 0.25, 0));
    if (sweep === large) factor = -factor;
    const xc = 0.5 * (x0 + x1) - factor * (y1 - y0);
    const yc = 0.5 * (y0 + y1) + factor * (x1 - x0);
    const th0 = Math.atan2(y0 - yc, x0 - xc);
    const th1 = Math.atan2(y1 - yc, x1 - xc);
    let sweepAngle = th1 - th0;
    if (sweepAngle < 0 && sweep === 1) sweepAngle += 2 * Math.PI;
    else if (sweepAngle > 0 && sweep === 0) sweepAngle -= 2 * Math.PI;
    const segments = Math.ceil(Math.abs(sweepAngle / (Math.PI * 0.5 + 0.001)));
    const operators = [];
    for (let index = 0; index < segments; index++) {
      const start = th0 + (index * sweepAngle) / segments;
      const end = th0 + ((index + 1) * sweepAngle) / segments;
      operators.push(appendBezierCurve(...segmentToBezier(xc, yc, start, end, rx, ry, sin, cos)));
    }
    return operators;
  }
}

function segmentToBezier(cx, cy, th0, th1, rx, ry, sin, cos) {
  const a00 = cos * rx;
  const a01 = -sin * ry;
  const a10 = sin * rx;
  const a11 = cos * ry;
  const half = 0.5 * (th1 - th0);
  const t = ((8 / 3) * Math.sin(half * 0.5) * Math.sin(half * 0.5)) / Math.sin(half);
  const x1 = cx + Math.cos(th0) - t * Math.sin(th0);
  const y1 = cy + Math.sin(th0) + t * Math.cos(th0);
  const x3 = cx + Math.cos(th1);
  const y3 = cy + Math.sin(th1);
  const x2 = x3 + t * Math.sin(th1);
  const y2 = y3 - t * Math.cos(th1);
  return [a00 * x1 + a01 * y1, a10 * x1 + a11 * y1, a00 * x2 + a01 * y2, a10 * x2 + a11 * y2, a00 * x3 + a01 * y3, a10 * x3 + a11 * y3];
}

function svgPathToOperators(path) {
  const state = new PathState();
  const operators = [];
  for (const { command, args } of parse(path)) {
    if (!command) continue;
    const result = state.run(command, args);
    if (Array.isArray(result)) operators.push(...result);
    else if (result) operators.push(result);
  }
  return operators;
}

module.exports = { svgPathToOperators };
