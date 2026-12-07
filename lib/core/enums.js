'use strict';

// TypeScript numeric enums from pdf-lib, including their reverse mappings.
// Members are inserted in upstream declaration order so key order matches.
function numericEnum(entries) {
  const result = {};
  for (const [name, value] of entries) result[result[name] = value] = name;
  return result;
}

const AcroFieldFlags = numericEnum([['ReadOnly', 1 << 0], ['Required', 1 << 1], ['NoExport', 1 << 2]]);
const AcroButtonFlags = numericEnum([['NoToggleToOff', 1 << 14], ['Radio', 1 << 15], ['PushButton', 1 << 16], ['RadiosInUnison', 1 << 25]]);
const AcroTextFlags = numericEnum([['Multiline', 1 << 12], ['Password', 1 << 13], ['FileSelect', 1 << 20], ['DoNotSpellCheck', 1 << 22], ['DoNotScroll', 1 << 23], ['Comb', 1 << 24], ['RichText', 1 << 25]]);
const AcroChoiceFlags = numericEnum([['Combo', 1 << 17], ['Edit', 1 << 18], ['Sort', 1 << 19], ['MultiSelect', 1 << 21], ['DoNotSpellCheck', 1 << 22], ['CommitOnSelChange', 1 << 26]]);
const AnnotationFlags = numericEnum([['Invisible', 1 << 0], ['Hidden', 1 << 1], ['Print', 1 << 2], ['NoZoom', 1 << 3], ['NoRotate', 1 << 4], ['NoView', 1 << 5], ['ReadOnly', 1 << 6], ['Locked', 1 << 7], ['ToggleNoView', 1 << 8], ['LockedContents', 1 << 9]]);
const ParseSpeeds = numericEnum([['Fastest', Infinity], ['Fast', 1500], ['Medium', 500], ['Slow', 100]]);

const charCodeEntries = [
  ['Null', 0], ['Backspace', 8], ['Tab', 9], ['Newline', 10], ['FormFeed', 12], ['CarriageReturn', 13], ['Space', 32],
  ['ExclamationPoint', 33], ['Hash', 35], ['Percent', 37], ['LeftParen', 40], ['RightParen', 41], ['Plus', 43], ['Minus', 45],
  ['Dash', 45], ['Period', 46], ['ForwardSlash', 47], ['Zero', 48], ['One', 49], ['Two', 50], ['Three', 51], ['Four', 52],
  ['Five', 53], ['Six', 54], ['Seven', 55], ['Eight', 56], ['Nine', 57], ['LessThan', 60], ['GreaterThan', 62], ['A', 65],
  ['D', 68], ['E', 69], ['F', 70], ['O', 79], ['P', 80], ['R', 82], ['LeftSquareBracket', 91], ['BackSlash', 92],
  ['RightSquareBracket', 93], ['a', 97], ['b', 98], ['d', 100], ['e', 101], ['f', 102], ['i', 105], ['j', 106], ['l', 108],
  ['m', 109], ['n', 110], ['o', 111], ['r', 114], ['s', 115], ['t', 116], ['u', 117], ['x', 120], ['LeftCurly', 123],
  ['RightCurly', 125], ['Tilde', 126],
];
const CharCodes = numericEnum(charCodeEntries);

module.exports = { AcroFieldFlags, AcroButtonFlags, AcroTextFlags, AcroChoiceFlags, AnnotationFlags, ParseSpeeds, CharCodes };
