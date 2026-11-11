#!/usr/bin/env python3
"""Mechanical decomposition of document-parser.ts into thematic modules.
Line-surgery from the precise declaration map; generates new modules with
computed import headers; rewrites the dispatcher with imports + re-exports.
Pure moves: no behavior change, PARSER_VERSION untouched."""
import re, os

SRC = "worker/src/services/document-parser.ts"
lines = open(SRC).read().split("\n")

# --- 1. declaration map: every top-level start line (1-indexed) ---
decls = []
for i, line in enumerate(lines):
    if re.match(r"^(export )?(async )?(function |const [A-Za-z_$][\w$]* =|class |type |interface |export type |export interface )", line):
        decls.append(i + 1)  # 1-indexed start
# dedupe adjacent (multiline const declarations register once)
# assign each declaration to the next one's start; last one ends at EOF
segments = []
for idx, start in enumerate(decls):
    end = decls[idx + 1] - 1 if idx + 1 < len(decls) else len(lines)
    segments.append({"start": start, "end": end, "lines": lines[start - 1:end]})

# --- 2. module assignment by declaration line (1-indexed) ---
def module_for(start):
    if 74 <= start <= 266: return "pdf"          # PdfPageEntry + parsePdfDocument
    if 265 <= start <= 266: return "pdf"          # execFileAsync
    if 267 <= start <= 353: return "types"        # exported types + cues
    if 354 <= start <= 392: return "types"        # chunk cues + PARSER_VERSION (types-adjacent)
    if 394 <= start <= 451: return "dispatcher"   # parseDocumentBuffer
    if 452 <= start <= 511: return "text"         # parseTextDocument
    if 512 <= start <= 644: return "docx"         # parseDocxDocument
    if 645 <= start <= 1423: return "xlsx"        # parseXlsxDocument + workbook utils
    if 1286 <= start <= 1305: return "xlsx"       # FormulaCacheStatus/WorkbookCell types
    if 1424 <= start <= 1557: return "xlsx"       # AmbiguityReason + diagnoseTableAmbiguity
    if 1558 <= start <= 1666: return "pptx"       # parsePptxDocument + slidePaths
    if 1667 <= start <= 1756: return "image"      # parseImageDocument
    if 1757 <= start <= 1920: return "ocr"        # ghostscript + OCR
    if 1921 <= start <= 1999: return "text"       # isHeadingText, paragraphBlocks, csvBlocks
    if 2000 <= start <= 2308: return "chunking"   # chunkSourceBlocks → mergeSourceLocations
    if 2309 <= start <= 2368: return "common"     # parseXml, childElements, elementText
    if 2333 <= start <= 2332: return "common"
    if 2333 <= start <= 2375: return "common"     # hasExpectedFileSignature, normalizeText
    if 27 <= start <= 73: return "common"         # OfficePackageError + loadOfficePackage
    if 1206 <= start <= 1235: return "common"     # columnNumber, columnLetters, excelSerialToIsoDate
    if 1335 <= start <= 1423: return "common"     # classifyFormulaCache, isPercent, percentFormatted
    return "dispatcher"

for seg in segments:
    seg["module"] = module_for(seg["start"])

# --- 3. group segments per module, preserve order ---
modules = {}
for seg in segments:
    modules.setdefault(seg["module"], []).append(seg)

# --- 4. compute cross-module identifier references for import headers ---
# collect: which top-level identifiers live in which module
IDENT_OWNERS = {}
for seg in segments:
    for line in seg["lines"]:
        m = re.match(r"^(?:export )?(?:async )?function (\w+)", line)
        c = re.match(r"^(?:export )?const ([A-Za-z_$][\w$]*) =", line)
        cl = re.match(r"^(?:export )?class (\w+)", line)
        t = re.match(r"^(?:export )?type (\w+)", line)
        i = re.match(r"^(?:export )?interface (\w+)", line)
        for pat in (m, c, cl, t, i):
            if pat: IDENT_OWNERS.setdefault(pat.group(1), seg["module"]); break

# module file order for import generation (no cycles by design:
# types ← common ← {text,docx,pptx,image,ocr,pdf,xlsx,chunking} ← dispatcher)
MODULE_ORDER = ["types", "common", "chunking", "ocr", "pdf", "docx", "pptx", "image", "text", "xlsx", "dispatcher"]

def imports_for(module_name):
    """Identifiers this module references that are declared in other modules."""
    body = "\n".join(line for seg in modules.get(module_name, []) for line in seg["lines"])
    needed = {}
    for ident, owner in IDENT_OWNERS.items():
        if owner == module_name: continue
        # word-boundary reference check
        if re.search(rf"\b{re.escape(ident)}\b", body):
            needed.setdefault(owner, set()).add(ident)
    return needed

# --- 5. generate new module files ---
os.makedirs("worker/src/services/document-parser", exist_ok=True)
HEADER = "// Extracted from document-parser.ts: mechanical decomposition, no behavior change.\n"

generated = []
for mod in MODULE_ORDER:
    if mod == "dispatcher" or mod not in modules: continue
    segs = modules[mod]
    body = "\n".join(line for seg in segs for line in seg["lines"])
    # import header: identifiers from other modules
    needed = imports_for(mod)
    import_lines = []
    for owner in MODULE_ORDER:
        if owner == mod or owner not in needed: continue
        ident_list = sorted(needed[owner])
        path = "./types" if owner == "types" else "./common" if owner == "common" else f"./{owner}"
        import_lines.append(f'import {{ {", ".join(ident_list)} }} from "{path}";')
    # node:fs/promises etc. needed by some modules — scan original imports
    file = f"worker/src/services/document-parser/{mod}.ts"
    content = HEADER + "\n".join(import_lines) + "\n\n" + body + "\n"
    open(file, "w").write(content)
    generated.append(file)

# --- 6. rewrite the dispatcher ---
disp_segs = modules.get("dispatcher", [])
disp_body = "\n".join(line for seg in disp_segs for line in seg["lines"])
# import header: identifiers the dispatcher references from other modules
needed = imports_for("dispatcher")
import_lines = []
for owner in MODULE_ORDER:
    if owner == "dispatcher" or owner not in needed: continue
    idents = sorted(needed[owner])
    import_lines.append(f'import {{ {", ".join(idents)} }} from "./document-parser/{owner}";')
# re-export types for document-extraction.ts compatibility
type_idents = sorted(i for i, owner in IDENT_OWNERS.items() if owner == "types" and i in
    {"ParsedSourceLocation", "ParsedSourceCell", "ParsedSourceReference", "ParsedChunk", "ParseResult"})
reexport = f'export type {{ {", ".join(type_idents)} }} from "./document-parser/types";' if type_idents else ""

# keep original node imports that the dispatcher body still uses
node_imports = []
body_check = disp_body
for stmt in [
    'import { execFile as execFileCallback } from "node:child_process";',
    'import { mkdtemp, rm, writeFile } from "node:fs/promises";',
    'import { join, posix } from "node:path";',
    'import { tmpdir } from "node:os";',
    'import { pathToFileURL } from "node:url";',
    'import { promisify } from "node:util";',
    'import JSZip from "jszip";',
    'import { DOMParser, type Element } from "@xmldom/xmldom";',
    'import { GlobalWorkerOptions, getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";',
    'import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";',
    'import { inspectZipDirectory } from "../../../src/features/documents/lib/zip-safety";',
]:
    ident = re.search(r'import \{([^}]+)\}', stmt)
    default = re.search(r'import (\w+) from', stmt)
    used = False
    if ident:
        names = [n.strip().split(" as ")[0].split(": ")[-1] for n in ident.group(1).split(",")]
        used = any(re.search(rf"\b{n.strip()}\b", disp_body) for n in names if n.strip() and not n.strip().startswith("type "))
    elif default:
        used = bool(re.search(rf"\b{default.group(1)}\b", disp_body))
    if used: node_imports.append(stmt)

content = "\n".join(node_imports) + "\n\n" + reexport + "\n\n" + "\n".join(import_lines) + "\n\n" + disp_body + "\n"
open(SRC, "w").write(content)

print(f"generated {len(generated)} modules + dispatcher rewrite")
for g in generated: print("  ", g)
