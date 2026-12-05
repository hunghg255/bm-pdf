import base64
import io
import json
from pathlib import Path

import uharfbuzz as hb
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.ttLib.reorderGlyphs import reorderGlyphs


texts = ["AVATAR office", "office", "office AVATAR", "Tiếng Việt ΩЖ", "Hello font", "ABBA", "A", "V", "fi", "ffi", "日本語", "ﬀﬁﬂﬃﬄ"]
sources = [
    ("ttf", "ubuntu/Ubuntu-R.ttf", "BMTestTrueType"),
    ("cff", "hussar_3d/Hussar3DFour.otf", "BMTestCFF"),
]


def serialize(font):
    output = io.BytesIO()
    font.recalcTimestamp = False
    font.save(output)
    return output.getvalue()


def shape(data, text, features=None):
    face = hb.Face(data)
    font = hb.Font(face)
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.guess_segment_properties()
    hb.shape(font, buffer, features)
    return [glyph.codepoint for glyph in buffer.glyph_infos]


def subset_program(data, ids):
    font = TTFont(io.BytesIO(data))
    order = font.getGlyphOrder()
    names = [order[index] for index in ids]
    options = subset.Options()
    options.recalc_timestamp = False
    processor = subset.Subsetter(options=options)
    processor.populate(glyphs=names)
    processor.subset(font)
    wanted = [".notdef"] + [name for name in names if name != ".notdef"]
    wanted += [name for name in font.getGlyphOrder() if name not in wanted]
    reorderGlyphs(font, wanted)
    return base64.b64encode(serialize(font)).decode()


records = {}
for kind, relative, family in sources:
    font = TTFont("reference/pdf-lib/assets/fonts/" + relative)
    options = subset.Options()
    options.recalc_timestamp = False
    processor = subset.Subsetter(options=options)
    processor.populate(text="".join(texts))
    processor.subset(font)
    if kind == "cff":
        font["CFF "].cff.fontNames = [family]
        font["CFF "].cff.topDictIndex[0].FamilyName = family
        font["CFF "].cff.topDictIndex[0].FullName = family
    for record in font["name"].names:
        if record.nameID in [1, 2, 3, 4, 6, 16, 17]:
            value = "Regular" if record.nameID in [2, 17] else family
            record.string = value.encode(record.getEncoding())
    data = serialize(font)
    font = TTFont(io.BytesIO(data))
    cmap = font.getBestCmap()
    order = font.getGlyphOrder()
    ids = {name: index for index, name in enumerate(order)}
    points = {}
    for point, name in sorted(cmap.items()):
        points.setdefault(ids[name], []).append(point)
    glyphs = [{"id": index, "advanceWidth": font["hmtx"][name][0], "codePoints": points.get(index, [])} for index, name in enumerate(order)]
    head = font["head"]
    os2 = font["OS/2"]
    post = font["post"]
    info = {
        "postscriptName": family, "unitsPerEm": head.unitsPerEm,
        "ascent": font["hhea"].ascent, "descent": font["hhea"].descent,
        "capHeight": getattr(os2, "sCapHeight", 0), "xHeight": getattr(os2, "sxHeight", 0),
        "italicAngle": post.italicAngle,
        "bbox": {"minX": head.xMin, "minY": head.yMin, "maxX": head.xMax, "maxY": head.yMax},
        "post": {"isFixedPitch": bool(post.isFixedPitch)},
        "head": {"macStyle": {"italic": bool(head.macStyle & 2)}},
        "OS/2": {"sFamilyClass": os2.sFamilyClass}, "cff": kind == "cff",
    }
    shapes = {text: shape(data, text) for text in texts}
    shapes["office|liga=false"] = shape(data, "office", {"liga": False})
    programs = {"": subset_program(data, [])}
    for sequence in ["office", "office AVATAR", "AVATAR office"]:
        selected = list(dict.fromkeys(shapes[sequence]))
        programs[",".join(map(str, selected))] = subset_program(data, selected)
    records[kind] = {"data": base64.b64encode(data).decode(), "info": info, "glyphs": glyphs,
                     "cmap": {str(point): ids[name] for point, name in cmap.items()}, "shapes": shapes, "programs": programs}

Path("test-output").mkdir(exist_ok=True)
Path("test-output/custom-fonts.json").write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
