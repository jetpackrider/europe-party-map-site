  // ---------- The picks as a list ----------
  // #selected-parties says in words what the map shows: every picked party, on every map. It isn't visible,
  // but an assistant reading the page (or a screen reader) finds it, and so does "Inspect".
  // The same list is kept in localStorage, so a pick on a continent that isn't downloaded has its name.
  const PICKED_KEY = "europe-party-map:selected";
  const pickedEl = document.getElementById("selected-parties");
  let picked = {}; // region id -> { region, party, short, groups, id (the party's) }
  try { picked = JSON.parse(localStorage.getItem(PICKED_KEY)) || {}; } catch (e) {}

  // "JP" -> "Japan", "US-TX" -> "TX, United States": for a region whose map isn't downloaded.
  function codeName(id) {
    const [country, ...rest] = id.split("-");
    let name = NAMES[country];
    try { name = name || new Intl.DisplayNames(["en"], { type: "region" }).of(country); } catch (e) {}
    return [...rest, name || country].join(", ");
  }
  function pickedEntry(id) {
    const pid = state.choices[id], r = regionOf(id);
    let p = findParty(id, pid), old = picked[id];
    // On the other kind of map (Regions on or off) the pick can be another region's of that country.
    if (!p) Object.keys(DATA).some(k => countryOf(k) === countryOf(id) && (p = entry(k).parties.find(x => x.id === pid)));
    if (!old || old.id !== pid || typeof old.region !== "string" || typeof old.party !== "string") old = null;
    const region = r ? r.name + (r.group && r.group !== id ? `, ${groupName(r.group)}` : "") : old ? old.region : codeName(id);
    if (!p) return old ? Object.assign({}, old, { region }) : { region, party: pid, id: pid };
    return { region, party: p.name, short: p.abbr || undefined, groups: epsOf(p).map(k => EP[k].name).join(", ") || undefined, id: pid };
  }
  function listPicks() {
    const now = {}, here = new Set(picksHere());
    Object.keys(state.choices).forEach(id => { now[id] = pickedEntry(id); });
    const text = JSON.stringify(now);
    if (text !== JSON.stringify(picked)) try { localStorage.setItem(PICKED_KEY, text); } catch (e) {}
    picked = now;
    const ids = Object.keys(now).sort((a, b) => now[a].region.localeCompare(now[b].region));
    const part = (title, list) => list.length ? `<h3>${esc(title)}: ${list.length}</h3><ul>${list.map(id => {
      const { region, party, short, groups } = now[id];
      return `<li data-region="${esc(id)}" data-party="${esc(now[id].id)}">${esc(region)}: ${esc(party)}${short && short !== party ? ` (${esc(short)})` : ""}${groups ? `. European Parliament group: ${esc(groups)}` : ""}</li>`;
    }).join("")}</ul>` : "";
    pickedEl.innerHTML = `<h2>Selected parties: ${ids.length}</h2>` + (ids.length
      ? part(`On the map on screen (${cur.title})`, ids.filter(id => here.has(id))) + part("On other maps", ids.filter(id => !here.has(id)))
      : "<p>No party is selected yet.</p>");
  }
