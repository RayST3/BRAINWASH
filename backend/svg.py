"""Strict, deliberately small SVG subset for model-generated scenes."""

import math
import re
import xml.etree.ElementTree as ET

SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)
MAX_SVG_BYTES = 100_000
MAX_ELEMENTS = 300

COMMON = {"id", "fill", "stroke", "stroke-width", "opacity", "transform"}
ATTRIBUTES = {
    "svg": {"viewBox", "width", "height"},
    "g": COMMON,
    "rect": COMMON | {"x", "y", "width", "height", "rx", "ry"},
    "circle": COMMON | {"cx", "cy", "r"},
    "ellipse": COMMON | {"cx", "cy", "rx", "ry"},
    "line": COMMON | {"x1", "x2", "y1", "y2"},
    "polyline": COMMON | {"points"},
    "polygon": COMMON | {"points"},
    "path": COMMON | {"d"},
    "text": COMMON | {"x", "y", "font-size", "text-anchor", "font-family"},
    "animate": {"attributeName", "from", "to", "dur", "begin", "repeatCount", "fill"},
    "animateTransform": {"attributeName", "type", "from", "to", "dur", "begin", "repeatCount"},
}
NUMBERS = re.compile(r"[-+0-9.eE, ]+")
PATH = re.compile(r"[MmLlHhVvCcSsQqTtAaZz0-9eE+., \-]+")
COLOR = re.compile(r"(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20})")
TRANSFORM = re.compile(r"(?:translate|scale|rotate)\([-+0-9.eE, ]+\)(?: +(?:translate|scale|rotate)\([-+0-9.eE, ]+\))*")
TIME = re.compile(r"(?:[0-9]+(?:\.[0-9]+)?)(?:s|ms)")
ANIMATED = {"opacity", "x", "y", "cx", "cy", "r", "width", "height", "stroke-width"}


def validate_svg(svg: str) -> str:
    if len(svg.encode("utf-8")) > MAX_SVG_BYTES or "<!" in svg or "<?" in svg:
        raise ValueError("SVG exceeds the size limit or contains declarations")
    try:
        root = ET.fromstring(svg)
    except ET.ParseError as exc:
        raise ValueError("Invalid SVG XML") from exc
    if root.tag != f"{{{SVG_NS}}}svg":
        raise ValueError("SVG root and namespace are required")
    try:
        view_box = [float(part) for part in re.split(r"[\s,]+", root.attrib["viewBox"].strip())]
    except (KeyError, ValueError) as exc:
        raise ValueError("A valid SVG viewBox is required") from exc
    if len(view_box) != 4 or not all(math.isfinite(value) for value in view_box) or view_box[2] <= 0 or view_box[3] <= 0:
        raise ValueError("A valid SVG viewBox is required")
    elements = list(root.iter())
    if len(elements) > MAX_ELEMENTS:
        raise ValueError("SVG has too many elements")
    for element in elements:
        if not element.tag.startswith(f"{{{SVG_NS}}}"):
            raise ValueError("Unsupported SVG namespace")
        tag = element.tag.removeprefix(f"{{{SVG_NS}}}")
        if tag not in ATTRIBUTES or set(element.attrib) - ATTRIBUTES[tag]:
            raise ValueError(f"Unsupported SVG element or attribute: {tag}")
        if tag in {"animate", "animateTransform"}:
            target = element.get("attributeName")
            if (tag == "animate" and target not in ANIMATED) or (
                tag == "animateTransform" and (target != "transform" or element.get("type") not in {"translate", "scale", "rotate"})
            ):
                raise ValueError("Unsupported animation target")
            if element.get("repeatCount", "1") not in {"1", "2", "3", "indefinite"}:
                raise ValueError("Unsupported repeat count")
        for key, value in element.attrib.items():
            if len(value) > 20_000:
                raise ValueError("SVG attribute is too long")
            if key in {"id"}:
                valid = bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,40}", value))
            elif key in {"fill", "stroke"} and tag != "animate":
                valid = bool(COLOR.fullmatch(value))
            elif key == "fill" and tag == "animate":
                valid = value in {"freeze", "remove"}
            elif key == "d":
                valid = bool(PATH.fullmatch(value))
            elif key == "transform":
                valid = bool(TRANSFORM.fullmatch(value))
            elif key in {"dur", "begin"}:
                valid = bool(TIME.fullmatch(value))
                if valid:
                    seconds = float(value[:-2]) / 1000 if value.endswith("ms") else float(value[:-1])
                    valid = seconds <= 120
            elif key == "text-anchor":
                valid = value in {"start", "middle", "end"}
            elif key == "font-family":
                valid = value in {"sans-serif", "serif", "monospace"}
            elif key in {"attributeName", "type", "repeatCount"}:
                valid = True
            else:
                valid = bool(NUMBERS.fullmatch(value))
            if not valid:
                raise ValueError(f"Unsupported SVG value: {key}")
        if tag not in {"text"} and element.text and element.text.strip():
            raise ValueError("Text is only permitted in text elements")
        if element.tail and element.tail.strip():
            raise ValueError("Unexpected SVG text")
    return ET.tostring(root, encoding="unicode")
