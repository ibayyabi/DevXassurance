// Parses the prompt's SOURCE_REFERENCES block. The worker emits one compact
// line per reference (`[source_id] chunk=0;kind=xlsx;... | text`); multi-line
// text continues on the following lines, and a trailing `[layout_drift]`
// marks a drifted row. The legacy JSON form is still accepted.
const NUMERIC_LOCATION_KEYS = /^(?:pageNumber|tableNumber|rowStart|rowEnd|tableIndex|slideNumber)$/;

export function parsePromptSourceReferences(prompt) {
  const text = prompt ?? "";
  const legacy = /^SOURCE_REFERENCES_JSON=(.+)$/m.exec(text);
  if (legacy) return JSON.parse(legacy[1]);
  const block = /^SOURCE_REFERENCES:\n([\s\S]*?)(?:\n\n|$(?!\n))/m.exec(text);
  if (!block) return [];
  const references = [];
  for (const line of block[1].split("\n")) {
    if (!line.trim()) continue;
    if (!line.startsWith("[")) {
      if (references.length) references.at(-1).text += `\n${line}`;
      continue;
    }
    const idEnd = line.indexOf("] ");
    const sourceId = line.slice(1, idEnd);
    const separator = line.indexOf(" | ", idEnd);
    const location = line.slice(idEnd + 2, separator);
    const value = line.slice(separator + 3);
    const reference = { source_id: sourceId, text: value };
    const locationFields = {};
    let layoutDrift = false;
    for (const pair of location.split(";")) {
      const equals = pair.indexOf("=");
      if (equals < 0) continue;
      const key = pair.slice(0, equals);
      const raw = pair.slice(equals + 1);
      if (key === "chunk") reference.chunk_index = Number(raw);
      else if (key === "layout_drift") layoutDrift = raw === "true";
      else locationFields[key] = NUMERIC_LOCATION_KEYS.test(key) ? Number(raw) : raw;
    }
    reference.source_location = Object.keys(locationFields).length ? locationFields : null;
    if (layoutDrift) reference.layout_drift = true;
    references.push(reference);
  }
  return references;
}
