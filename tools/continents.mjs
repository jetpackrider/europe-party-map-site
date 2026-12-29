// Which continent's maps each key of PARTIES (a country or a region) is needed on. Shared by the build
// steps that split data by continent, so they always agree. A key can be needed on more than one (Greenland).
export const CONTINENTS = ["eu", "na", "as"];

// parties: window.PARTIES; index: window.REGION_INDEX (regions.js). Returns { eu: [keys], na: [keys], as: [keys] },
// each in the order of parties.js. Stops when a key is on no map: its parties would never be downloaded.
export function keysByContinent(parties, index) {
  const keys = Object.keys(parties), out = {};
  for (const c of CONTINENTS) {
    const on = new Set();
    for (const [id, , group, members] of [...index[c], ...index[c + "C"]]) [id, group || id, ...(members ? members.split(/[ ,]+/) : [])].forEach(k => on.add(k));
    out[c] = keys.filter(k => on.has(k) || on.has(k.split("-")[0]));
  }
  const lost = keys.filter(k => !CONTINENTS.some(c => out[c].includes(k)));
  if (lost.length) throw new Error(`in parties.js but on no map: ${lost.join(", ")}`);
  return out;
}
