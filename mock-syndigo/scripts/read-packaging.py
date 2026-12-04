"""Read the reviewed Thames & Kosmos workbook into field-level catalog evidence."""

import hashlib
import io
import json
import math
from pathlib import Path
import sys
from urllib.request import urlopen
from xml.etree import ElementTree as ET
from zipfile import ZipFile


SOURCE = "https://www.sonassociates.com/_files/ugd/e69021_92117343acba4033a7196b1ccf171de0.xlsx"
DIGEST = "8988add6bb2e88797099f6fb57af48bcb550c35e70582e7a1ca9b8c937f1c00a"
SHEET = "IMD_ALL"
# Column definitions for the IMD_ALL worksheet in the verified supplier workbook.
MEASURES = {
    "S": ("Package Width", "in", "Single Retail Unit Width, Front Panel (Inches)"),
    "T": ("Package Height", "in", "Single Retail Unit Height, Front Panel (Inches)"),
    "U": ("Package Depth", "in", "Single Retail Unit Depth, On Shelf (Inches)"),
    "W": ("Package Weight", "lb", "Single Retail Unit Weight (Pounds)"),
}
HEADERS = {
    "A": "Item Number", "B": "Scannable Code (UPC, EAN, ISBN)", "R": "Selling Unit Qty",
    **{column: spec[2] for column, spec in MEASURES.items()},
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def worksheet(payload):
    with ZipFile(io.BytesIO(payload)) as book:
        workbook = ET.fromstring(book.read("xl/workbook.xml"))
        sheet = workbook.find(f".//{{*}}sheet[@name='{SHEET}']")
        require(sheet is not None, f"Missing worksheet {SHEET}")
        rel_id = sheet.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
        rels = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        target = rels.find(f"{{*}}Relationship[@Id='{rel_id}']").attrib["Target"]
        xml = ET.fromstring(book.read("xl/" + target))
        shared = ET.fromstring(book.read("xl/sharedStrings.xml"))
        strings = ["".join(t.text or "" for t in item.findall(".//{*}t")) for item in shared]
    for row in xml.findall(".//{*}sheetData/{*}row"):
        cells = {}
        for cell in row.findall("{*}c"):
            col = cell.attrib["r"].rstrip("0123456789")
            value = cell.findtext("{*}v")
            if col in HEADERS and value is not None:
                cells[col] = strings[int(value)] if cell.get("t") == "s" else value
        yield int(row.attrib["r"]), cells


def extract(payload, reviewed):
    identities = {c["mpn"]: c for c in reviewed}
    gtins = {c["gtin"] for c in reviewed}
    require(len(identities) == len(gtins) == len(reviewed) == 7, "Expected seven unique reviewed selling units")
    rows = worksheet(payload)
    require(next(rows) == (1, {"A": "THAMES & KOSMOS - 2026 ITEM MASTER DATA (ALL ITEMS)"}),
            "The workbook title changed")
    require(next(rows) == (2, HEADERS), "The selling-unit headers, axes or units changed")
    matched = {}
    for number, cells in rows:
        sku = cells.get("A")
        gtin = cells.get("B", "").zfill(14)
        if sku not in identities and gtin not in gtins:
            continue
        card = identities.get(sku)
        require(card and card["gtin"] == gtin, f"Conflicting SKU and GTIN on row {number}")
        require(sku not in matched, f"Duplicate selling unit on row {number}")
        require(cells.get("R") == "1" and card["packageType"] == "BaseUnit",
                f"Row {number} is not a single consumer package")
        claims = []
        for col, (attribute, unit, heading) in MEASURES.items():
            coordinate = f"{SHEET}!{col}{number}"
            raw = cells.get(col, "")
            value = float(raw)
            require(math.isfinite(value) and value > 0, f"Invalid measurement at {coordinate}")
            claims.append({
                "attribute": attribute, "value": {"Value": value, "UOM": unit},
                "expectedOldValue": None, "fillOnly": True,
                "measurement": {"scope": "consumer-package", "axis": attribute.split()[1].lower(), "unit": unit,
                                **({"weightBasis": "gross"} if attribute == "Package Weight" else {})},
                "sourceFact": f"{coordinate} gives {raw} under '{heading}'.",
            })
        # Reuse the reviewed manufacturer variant identity. All four values come from this download.
        matched[sku] = {**card, "claims": claims}
    require(matched.keys() == identities.keys(), "Missing reviewed selling units in the workbook")
    return list(matched.values())


def main():
    seeds = Path(__file__).resolve().parents[1] / "seed" / "manufacturer-evidence.json"
    reviewed = [card for card in json.loads(seeds.read_text()) if card.get("sourceUrl") == SOURCE]
    with urlopen(SOURCE, timeout=8) as response:
        require(response.geturl() == SOURCE, "The publisher redirected the reviewed workbook URL")
        payload = response.read(2_000_001)
        require(len(payload) <= 2_000_000, "Unexpected workbook size")
    digest = hashlib.sha256(payload).hexdigest()
    require(digest == DIGEST, f"Workbook version changed (SHA-256 {digest}). Review the new source and mapping.")
    print(json.dumps({"url": SOURCE, "sha256": digest, "cards": extract(payload, reviewed)}))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"Packaging intake stopped: {error}")
