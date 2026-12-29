// Places that are part of a bigger country on a whole-countries map (Regions: off). With Regions on they
// stay places of their own. Done here rather than in the map files, so a new export of those keeps it.
//   parties: their parties join the country's list. Not the Faroes': five of their seven have the same
//   ids as Danish parties (A, B, C, F, H), and a pick is only the country and that id.
export const MERGED = {
  euC: [
    { into: "GB", places: ["IM", "JE", "GG", "GI"], parties: true },
    { into: "DK", places: ["FO"], parties: false }
  ]
};

// svg: a map as text. The places' outlines are added to the country's, after its own pieces; their dots go.
export function mergeRegions(key, svg) {
  const pathOf = id => (svg.match(new RegExp(`<path\\b[^>]*\\sid="${id}"[^>]*>(?:</path>)?`)) || [])[0];
  for (const { into, places, parties } of MERGED[key] || []) {
    if (!pathOf(into)) throw new Error(`${into} isn't on the map ${key}, so nothing can be merged into it`);
    for (const id of places) {
      const path = pathOf(id);
      if (!path) continue; // the map doesn't draw it
      svg = svg.replace(path, "").replace(new RegExp(`<circle\\b[^>]*\\sdata-for="${id}"[^>]*>(?:</circle>)?`, "g"), "");
      const country = pathOf(into), members = path.match(/\sdata-members="([^"]*)"/)[1];
      let bigger = country.replace(/(\sd="[^"]*)"/, (_, d) => `${d}${path.match(/\sd="([^"]*)"/)[1]}"`);
      if (parties) bigger = bigger.replace(/(\sdata-members="[^"]*)"/, (_, m) => `${m} ${members}"`);
      svg = svg.replace(country, () => bigger);
    }
  }
  return svg;
}
