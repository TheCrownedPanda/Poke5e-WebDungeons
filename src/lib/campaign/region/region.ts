// Region generator for the overworld / single-player mode (owner requests 2026-11-16: "a LOT more busy … heavily feel
// like a fully fleshed-out" monster-collecting game map).
// Builds an ORIGINAL top-down region from a seed: climate bands (snowfields + pine forests, deserts with cacti, swamps,
// a volcano), coastline, lakes and rivers, forests and mountain ranges; cities, towns and villages scattered over the
// land; a main road between them in visiting order plus side routes that make loops; tall grass, flower meadows and
// tree lines along the routes; and an encounter zone per route (biome + level range) tied to the campaign's encounter
// tables. Nothing here copies any existing game's maps; the DM then edits the result.

export type Tile =
	| "W" // water
	| "S" // sand / beach
	| "G" // grass (open ground)
	| "T" // tall grass (wild encounters)
	| "F" // trees / forest (blocks)
	| "M" // mountain rock (blocks)
	| "K" // cave floor (tunnels through mountains; encounters)
	| "P" // path
	| "B" // bridge
	| "R" // town paving
	| "H" // house
	| "N" // Pokémon Center (heal)
	| "A" // Poké Mart (shop)
	| "Y" // gym
	| "L" // league hall
	| "O" // flowers
	| "I" // snow
	| "J" // snowy pine trees (blocks)
	| "D" // desert sand
	| "X" // cactus (blocks)
	| "Q" // swamp / marsh (encounters)
	| "V" // lava (blocks)

export const TILES: Tile[] = ["W", "S", "G", "T", "O", "F", "M", "K", "P", "B", "I", "J", "D", "X", "Q", "V", "R", "H", "N", "A", "Y", "L"]
export const TILE_NAMES: Record<Tile, string> = {
	W: "Water", S: "Sand", G: "Grass", T: "Tall grass", F: "Trees", M: "Mountain", K: "Cave", P: "Path", B: "Bridge",
	R: "Town", H: "House", N: "Pokémon Center", A: "Poké Mart", Y: "Gym", L: "League hall",
	O: "Flowers", I: "Snow", J: "Pine trees", D: "Desert", X: "Cactus", Q: "Swamp", V: "Lava",
}
/** tiles a trainer can walk on (buildings are entered from the tile below them, later) */
export const WALKABLE = new Set<Tile>(["S", "G", "T", "K", "P", "B", "R", "O", "I", "D", "Q"])
/** tiles where wild Pokémon can appear */
export const ENCOUNTER_TILES = new Set<Tile>(["T", "K", "Q"])
const BUILDINGS = new Set<Tile>(["H", "N", "A", "Y", "L"])

export type TownKind = "city" | "town" | "village"
export type Town = {
	id: string, name: string, x: number, y: number, w: number, h: number,
	/** 0 = home town; the order players are meant to visit them in */
	order: number, gym: boolean, league: boolean,
	/** missing on regions saved before cities and villages existed (= town) */
	kind?: TownKind,
}
export type Route = {
	id: string, name: string, from: string, to: string,
	/** carved tiles, in walking order */
	path: [number, number][],
	/** encounter zone: biome id from /data/biomes.json and level range */
	biome: string, minLevel: number, maxLevel: number,
	/** side routes branch off the main road */
	side?: boolean,
}
export type Region = {
	name: string, seed: string, size: RegionSize, width: number, height: number,
	/** width × height tile codes, row by row */
	tiles: string,
	towns: Town[], routes: Route[],
}
export type RegionSize = "compact" | "full" | "grand"
export const REGION_SIZES: Record<RegionSize, { label: string, width: number, height: number, towns: number, gyms: number, league: boolean }> = {
	compact: { label: "Compact (9 places, 5 gyms)", width: 120, height: 90, towns: 9, gyms: 5, league: false },
	full: { label: "Full (15 places, 8 gyms + league)", width: 176, height: 128, towns: 15, gyms: 8, league: true },
	grand: { label: "Grand (21 places, 8 gyms + league)", width: 224, height: 164, towns: 21, gyms: 8, league: true },
}
export const TOWN_DIMS: Record<TownKind | "league", { w: number, h: number }> = {
	city: { w: 18, h: 14 }, town: { w: 12, h: 10 }, village: { w: 8, h: 7 }, league: { w: 16, h: 12 },
}

// ---------------------------------------------------------------- seeded randomness + noise
export function hashSeed(seed: string): number {
	let h = 1779033703 ^ seed.length
	for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19) }
	return (h >>> 0) || 1
}
export function rng(seed: number) {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}
function valueNoise(width: number, height: number, cell: number, rand: () => number): Float32Array {
	const gw = Math.ceil(width / cell) + 2, gh = Math.ceil(height / cell) + 2
	const grid = Array.from({ length: gw * gh }, () => rand())
	const out = new Float32Array(width * height)
	const smooth = (t: number) => t * t * (3 - 2 * t)
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const gx = x / cell, gy = y / cell, x0 = Math.floor(gx), y0 = Math.floor(gy)
		const tx = smooth(gx - x0), ty = smooth(gy - y0)
		const v = (i: number, j: number) => grid[(y0 + j) * gw + (x0 + i)]
		const top = v(0, 0) + (v(1, 0) - v(0, 0)) * tx, bottom = v(0, 1) + (v(1, 1) - v(0, 1)) * tx
		out[y * width + x] = top + (bottom - top) * ty
	}
	return out
}
function fractal(width: number, height: number, rand: () => number, base: number): Float32Array {
	const out = new Float32Array(width * height)
	let amp = 1, total = 0
	for (const cell of [base, base / 2, base / 4, base / 8]) {
		const n = valueNoise(width, height, Math.max(2, cell), rand)
		for (let i = 0; i < out.length; i++) out[i] += n[i] * amp
		total += amp; amp /= 2
	}
	for (let i = 0; i < out.length; i++) out[i] /= total
	return out
}

// ---------------------------------------------------------------- names (original syllables)
const PREFIX = ["Moss", "Cinder", "Bram", "Dew", "Fern", "Ash", "Brine", "Gale", "Hollow", "Ivy", "Juniper", "Kiln", "Lark", "Marsh", "Quill",
	"Rush", "Slate", "Thistle", "Umber", "Willow", "Amber", "Coral", "Ember", "Frost", "Heron", "Pebble", "Sorrel", "Tansy", "Wren", "Clover",
	"Birch", "Copper", "Driftwood", "Elder", "Flint", "Glass", "Harbor", "Iron", "Kestrel", "Lantern", "Maple", "Nettle", "Opal", "Pine", "Rook",
	"Tide", "Velvet", "Whistle", "Yarrow"]
const SUFFIX = ["ford", "wick", "haven", "dale", "port", "vale", "brook", "stead", "field", "crest", "moor", "bury", "glen", "mere", "ton", "hollow", "reach", "cove"]
/** Place names from the official games that our syllables could produce: never used. */
const OFFICIAL_NAMES = new Set(["dewford", "slateport", "pewterton", "lavenderton", "petalburg", "rustboro", "lilycove", "mossdeep", "fallarbor",
	"fortree", "oldale", "littleroot", "mahogany", "olivine", "azalea", "violet", "cherrygrove", "blackthorn", "ecruteak", "goldenrod", "cianwood",
	"pallet", "viridian", "cerulean", "vermilion", "celadon", "fuchsia", "saffron", "cinnabar", "pewter", "lavender", "driftveil", "undella",
	"opelucid", "mistralton", "nacrene", "striaton", "accumula", "castelia", "nimbasa", "icirrus", "lacunosa", "humilau", "aspertia", "virbank",
	"floccesy", "twinleaf", "sandgem", "jubilife", "oreburgh", "floaroma", "eterna", "hearthome", "solaceon", "veilstone", "pastoria", "celestic",
	"canalave", "snowpoint", "sunyshore", "lumiose", "santalune", "ambrette", "cyllage", "geosenge", "shalour", "coumarine", "laverre",
	"dendemille", "anistar", "couriway", "snowbelle", "postwick", "wedgehurst", "motostoke", "turffield", "hulbury", "hammerlocke", "ballonlea",
	"circhester", "spikemuth", "wyndon", "mesagoza", "artazon", "levincia", "cascarrafa", "medali", "montenevera", "alfornada", "cortondo"])
const SUFFIX_RE = new RegExp(`(${SUFFIX.join("|")})$`)
function townNames(rand: () => number, n: number): string[] {
	const used = new Set<string>(), out: string[] = []
	while (out.length < n) {
		const name = PREFIX[Math.floor(rand() * PREFIX.length)] + SUFFIX[Math.floor(rand() * SUFFIX.length)]
		if (!used.has(name) && !OFFICIAL_NAMES.has(name.toLowerCase())) { used.add(name); out.push(name) }
	}
	return out
}

// ---------------------------------------------------------------- generator
export function generateRegion(opts: { seed: string, size?: RegionSize, name?: string }): Region {
	const size = opts.size ?? "compact"
	const spec = REGION_SIZES[size]
	const { width: W, height: H } = spec
	const rand = rng(hashSeed(`${opts.seed}:${size}`))
	const grid: Tile[] = new Array(W * H).fill("G")
	const at = (x: number, y: number) => grid[y * W + x]
	const set = (x: number, y: number, t: Tile) => { if (x >= 0 && y >= 0 && x < W && y < H) grid[y * W + x] = t }
	const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H
	const scale = Math.min(W, H) / 90

	// ---- climate + terrain
	const elev = fractal(W, H, rand, 26 * scale)
	const moist = fractal(W, H, rand, 20 * scale)
	const heat = fractal(W, H, rand, 34 * scale)
	const coast = Math.floor(rand() * 4) // 0 left, 1 right, 2 top, 3 bottom
	const cold = [2, 3, 0, 1][(coast + 1 + Math.floor(rand() * 2)) % 4] // the cold edge is never the coast
	const E = new Float32Array(W * H), TEMP = new Float32Array(W * H)
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const i = y * W + x
		const d = [x / W, 1 - x / W, y / H, 1 - y / H][coast] // 0 at the coast edge
		const edge = Math.min(x, y, W - 1 - x, H - 1 - y) / Math.min(W, H)
		E[i] = elev[i] - Math.max(0, 0.2 - d) * 2.4 + Math.min(0.08, edge) - 0.03
		const c = [x / W, 1 - x / W, y / H, 1 - y / H][cold] // 0 at the cold edge
		TEMP[i] = c * 0.75 + heat[i] * 0.5 - 0.12
	}
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const i = y * W + x, e = E[i], m = moist[i], t = TEMP[i]
		const isCold = t < 0.22, isHot = t > 0.62
		let tile: Tile
		if (e < 0.29) tile = "W"
		else if (e < 0.33) tile = isCold ? "I" : "S"
		else if (e > 0.7) tile = "M"
		else if (isCold) tile = m > 0.55 ? "J" : "I"
		else if (isHot && m < 0.5) tile = rand() < 0.035 ? "X" : "D"
		else if (m > 0.66 && e < 0.45) tile = rand() < 0.12 ? "W" : "Q"
		else if (m > 0.58) tile = "F"
		else tile = rand() < 0.02 ? "F" : "G"
		grid[i] = tile
	}
	// volcano: a hot mountain gets a lava crater
	const volcanoes = size === "compact" ? 1 : 2
	for (let v = 0; v < volcanoes; v++) {
		let best = -1, bestScore = -Infinity
		for (let k = 0; k < 400; k++) {
			const x = 12 + Math.floor(rand() * (W - 24)), y = 12 + Math.floor(rand() * (H - 24)), i = y * W + x
			const score = E[i] + TEMP[i] * 0.6
			if (grid[i] !== "W" && score > bestScore) { bestScore = score; best = i }
		}
		if (best < 0) continue
		const cx = best % W, cy = Math.floor(best / W), r = Math.round(5 * scale)
		for (let y = cy - r - 2; y <= cy + r + 2; y++) for (let x = cx - r - 2; x <= cx + r + 2; x++) {
			if (!inside(x, y)) continue
			const d = Math.hypot(x - cx, y - cy)
			if (d <= r * 0.45) set(x, y, "V")
			else if (d <= r) set(x, y, "M")
			else if (d <= r + 2 && at(x, y) !== "W") set(x, y, rand() < 0.5 ? "M" : "D")
		}
	}
	// rivers: from high ground downhill to the sea
	const rivers = size === "compact" ? 3 : size === "full" ? 4 : 6
	for (let rv = 0; rv < rivers; rv++) {
		let x = 0, y = 0
		for (let k = 0; k < 200; k++) {
			x = 8 + Math.floor(rand() * (W - 16)); y = 8 + Math.floor(rand() * (H - 16))
			if (E[y * W + x] > 0.58 && at(x, y) !== "V") break
		}
		const wide = rand() < 0.5
		for (let step = 0; step < W + H; step++) {
			if (!inside(x, y) || at(x, y) === "W" && step > 3) break
			if (at(x, y) !== "V") set(x, y, "W")
			if (wide && inside(x + 1, y) && at(x + 1, y) !== "V") set(x + 1, y, "W")
			// next: the lowest neighbour (with a little wander)
			let nx = x, ny = y, low = Infinity
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const ax = x + dx, ay = y + dy
				if (!inside(ax, ay)) continue
				const val = E[ay * W + ax] + rand() * 0.04
				if (val < low) { low = val; nx = ax; ny = ay }
			}
			E[y * W + x] = Math.min(E[y * W + x], 0.2) // carved: don't flow back
			x = nx; y = ny
		}
	}
	// border: trees / pines / rock all round (water stays open)
	const borderOf = (t: Tile): Tile => t === "W" ? "W" : t === "M" || t === "V" ? "M" : t === "I" || t === "J" ? "J" : "F"
	for (let x = 0; x < W; x++) for (const y of [0, 1, H - 2, H - 1]) set(x, y, borderOf(at(x, y)))
	for (let y = 0; y < H; y++) for (const x of [0, 1, W - 2, W - 1]) set(x, y, borderOf(at(x, y)))

	// ---- settlements
	const n = spec.towns
	const nCity = Math.max(2, Math.round(n * 0.28)), nVillage = Math.max(2, Math.round(n * 0.3))
	const centres: { x: number, y: number }[] = []
	let minDist = Math.sqrt((W * H) / n) * 0.82
	for (let tries = 0; centres.length < n && tries < 40000; tries++) {
		if (tries % 3000 === 2999) minDist *= 0.88
		const x = 13 + Math.floor(rand() * (W - 26)), y = 11 + Math.floor(rand() * (H - 22))
		const t = at(x, y)
		if (t === "W" || t === "M" || t === "V") continue
		if (centres.some((c) => Math.hypot(c.x - x, c.y - y) < minDist)) continue
		centres.push({ x, y })
	}
	// progression: start in the place nearest a corner, then always the nearest unvisited one
	const corner = [[0, H], [W, H], [0, 0], [W, 0]][Math.floor(rand() * 4)]
	const order: { x: number, y: number }[] = []
	const left = [...centres]
	let cur = left.reduce((a, b) => Math.hypot(a.x - corner[0], a.y - corner[1]) <= Math.hypot(b.x - corner[0], b.y - corner[1]) ? a : b)
	while (left.length) {
		order.push(cur); left.splice(left.indexOf(cur), 1)
		if (!left.length) break
		cur = left.reduce((a, b) => Math.hypot(a.x - cur.x, a.y - cur.y) <= Math.hypot(b.x - cur.x, b.y - cur.y) ? a : b)
	}
	// kinds: home is a small town; the league (if any) is last; cities spread through the middle; villages fill in
	const last = order.length - 1
	const kinds: (TownKind | "league")[] = order.map(() => "town")
	if (spec.league) kinds[last] = "league"
	const middle = order.map((_, i) => i).filter((i) => i > 0 && kinds[i] !== "league")
	for (let c = 0; c < nCity && middle.length; c++) {
		const i = middle[Math.min(middle.length - 1, Math.round(((c + 1) * middle.length) / (nCity + 1)))]
		kinds[i] = "city"; middle.splice(middle.indexOf(i), 1)
	}
	for (let v = 0; v < nVillage && middle.length; v++) { const i = middle.splice(Math.floor(rand() * middle.length), 1)[0]; kinds[i] = "village" }
	// gyms: cities first, then towns, spread along the way (never the home town or a village)
	const gymCandidates = order.map((_, i) => i).filter((i) => i > 0 && (kinds[i] === "city" || kinds[i] === "town"))
	const gymSet = new Set<number>(gymCandidates.filter((i) => kinds[i] === "city"))
	for (const i of gymCandidates) { if (gymSet.size >= spec.gyms) break; gymSet.add(i) }
	while (gymSet.size > spec.gyms) gymSet.delete([...gymSet].find((i) => kinds[i] !== "city") ?? [...gymSet].pop()!)
	const names = townNames(rand, order.length)
	const towns: Town[] = order.map((c, i) => {
		const k = kinds[i], { w, h } = TOWN_DIMS[k]
		const x = Math.max(3, Math.min(W - w - 3, c.x - Math.floor(w / 2))), y = Math.max(3, Math.min(H - h - 3, c.y - Math.floor(h / 2)))
		const name = k === "league" ? `${names[i].replace(SUFFIX_RE, "")} Summit` : k === "city" ? `${names[i]} City` : names[i]
		return { id: `town-${i}`, name, x, y, w, h, order: i, gym: gymSet.has(i), league: k === "league", kind: k === "league" ? "city" : k }
	})
	for (const t of towns) stampTown(grid, W, H, t, rand)

	// ---- routes
	const townAt = new Int16Array(W * H).fill(-1)
	towns.forEach((t, i) => { for (let y = t.y - 2; y <= t.y + t.h + 1; y++) for (let x = t.x - 2; x <= t.x + t.w + 1; x++) if (inside(x, y)) townAt[y * W + x] = i })
	const cost = (x: number, y: number, from: number, to: number): number => {
		const owner = townAt[y * W + x]
		if (owner >= 0 && owner !== from && owner !== to) return 80 // go around other towns
		const t = at(x, y)
		if (t === "R" || t === "P" || t === "B" || t === "K") return 0.7
		if (BUILDINGS.has(t)) return 300
		if (t === "V") return 60
		return t === "W" ? 7 : t === "M" ? 5 : t === "F" || t === "J" || t === "X" ? 2.5 : t === "Q" ? 1.6 : t === "S" || t === "D" || t === "I" ? 1.2 : 1 + rand() * 0.6
	}
	const centreOf = (t: Town): [number, number] => [t.x + Math.floor(t.w / 2), t.y + t.h - 1]
	const routes: Route[] = []
	const connected = new Set<string>()
	const carveRoute = (ai: number, bi: number, side: boolean) => {
		const a = towns[ai], b = towns[bi]
		connected.add(`${Math.min(ai, bi)}-${Math.max(ai, bi)}`)
		const path = astar(W, H, centreOf(a), centreOf(b), (x, y) => cost(x, y, ai, bi))
		const carved: [number, number][] = []
		const widthCells = side ? [[0, 0]] : [[0, 0], [1, 0], [0, 1]]
		for (const [x, y] of path) {
			const owner = townAt[y * W + x]
			if (owner === ai || owner === bi) {
				// inside a town square or its margin: open a way in without touching buildings
				const t = at(x, y)
				if (!BUILDINGS.has(t) && t !== "R") set(x, y, t === "W" ? "B" : t === "M" || t === "V" ? "K" : "R")
				continue
			}
			for (const [dx, dy] of widthCells) {
				const nx = x + dx, ny = y + dy
				if (!inside(nx, ny) || townAt[ny * W + nx] >= 0) continue
				const t = at(nx, ny)
				if (t === "R" || BUILDINGS.has(t)) continue
				set(nx, ny, t === "W" || t === "B" ? "B" : t === "M" || t === "K" || t === "V" ? "K" : "P")
			}
			carved.push([x, y])
		}
		// route dressing: tall grass meadows, flower patches, tree lines
		for (let k = 2; k < carved.length - 2; k += 4 + Math.floor(rand() * 4)) {
			const [cx, cy] = carved[k]
			const roll = rand()
			const r = 1 + Math.floor(rand() * (side ? 3 : 4))
			const ox = cx + Math.round((rand() - 0.5) * 6), oy = cy + Math.round((rand() - 0.5) * 6)
			for (let y = oy - r - 1; y <= oy + r + 1; y++) for (let x = ox - r - 1; x <= ox + r + 1; x++) {
				if (!inside(x, y) || townAt[y * W + x] >= 0 || Math.hypot(x - ox, y - oy) > r + 0.5) continue
				const t = at(x, y)
				if (roll < 0.62) { if (t === "G" || t === "I" || t === "D" || t === "S") set(x, y, "T") }
				else if (roll < 0.78) { if (t === "G") set(x, y, "O") }
				else if (t === "G" && Math.hypot(x - ox, y - oy) > 1.2) set(x, y, rand() < 0.5 ? "F" : "G")
			}
		}
		// zone: biome from the terrain the route crosses
		const counts: Partial<Record<Tile, number>> = {}
		for (const [x, y] of carved) for (const [dx, dy] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) {
			const nx = x + dx, ny = y + dy
			if (inside(nx, ny)) counts[at(nx, ny)] = (counts[at(nx, ny)] ?? 0) + 1
		}
		const c = (t: Tile) => counts[t] ?? 0, total = Math.max(1, carved.length * 5)
		const share = (...ts: Tile[]) => ts.reduce((s, t) => s + c(t), 0) / total
		const biome = share("V") > 0.02 ? "volcano"
			: share("K") > 0.15 ? "cave"
				: share("I", "J") > 0.3 ? (share("J") > share("I") ? "tundra" : "glacier")
					: share("D", "X") > 0.3 ? (share("M") > 0.08 ? "badland" : "desert")
						: share("Q") > 0.12 ? "swamp"
							: share("W", "B") > 0.25 ? (share("S") > 0.08 ? "beach" : share("B") > 0.1 ? "river" : "lake")
								: share("F") > 0.18 ? (rand() < 0.3 ? "woodland" : "forest")
									: share("M") > 0.1 ? "mountain"
										: rand() < 0.5 ? "field" : "grassland"
		routes.push({ id: `route-${routes.length + 1}`, name: `Route ${routes.length + 1}`, from: a.id, to: b.id, path: carved, biome, minLevel: 0, maxLevel: 0, side })
	}
	for (let i = 0; i + 1 < towns.length; i++) carveRoute(i, i + 1, false)
	// side routes: loops to a nearby place that isn't next in line
	const extra = Math.round(towns.length * (size === "compact" ? 0.35 : 0.45))
	for (let k = 0, tries = 0; k < extra && tries < towns.length * 6; tries++) {
		const ai = Math.floor(rand() * towns.length)
		const a = towns[ai]
		const near = towns.map((t, j) => ({ j, d: Math.hypot(t.x - a.x, t.y - a.y) }))
			.filter(({ j }) => Math.abs(j - ai) > 1 && !connected.has(`${Math.min(ai, j)}-${Math.max(ai, j)}`))
			.sort((p, q) => p.d - q.d)[0]
		if (!near || near.d > minDist * 2.2) continue
		carveRoute(ai, near.j, true); k++
	}
	// levels: by how far along the visiting order a route goes
	const lo = 2, hi = size === "compact" ? 16 : 18
	for (const r of routes) {
		const step = Math.max(towns.findIndex((t) => t.id === r.from), towns.findIndex((t) => t.id === r.to))
		r.minLevel = Math.round(lo + (Math.max(0, step - 1) * (hi - lo)) / Math.max(1, towns.length - 2))
		r.maxLevel = Math.min(20, r.minLevel + 4)
	}

	return { name: opts.name?.trim() || "New Region", seed: opts.seed, size, width: W, height: H, tiles: grid.join(""), towns, routes }
}

/** Lays a settlement out on the grid: grass margin, paved square, buildings by kind (city / town / village / league). */
export function stampTown(grid: Tile[], W: number, H: number, t: Pick<Town, "x" | "y" | "w" | "h" | "gym" | "league" | "kind">, rand: () => number = Math.random) {
	const set = (x: number, y: number, tile: Tile) => { if (x >= 0 && y >= 0 && x < W && y < H) grid[y * W + x] = tile }
	for (let y = t.y - 1; y <= t.y + t.h; y++) for (let x = t.x - 1; x <= t.x + t.w; x++) set(x, y, "G")
	for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) set(x, y, "R")
	const block = (bx: number, by: number, bw: number, bh: number, tile: Tile) => {
		for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) set(x, y, tile)
	}
	// a flower border round the edge of the square, with gaps for the roads in
	const flowerRing = () => {
		for (let x = t.x - 1; x <= t.x + t.w; x++) for (const y of [t.y - 1, t.y + t.h]) if (rand() < 0.45) set(x, y, "O")
		for (let y = t.y; y < t.y + t.h; y++) for (const x of [t.x - 1, t.x + t.w]) if (rand() < 0.45) set(x, y, "O")
	}
	const kind = t.league ? "league" : t.kind ?? "town"
	if (kind === "league") {
		block(t.x + 4, t.y + 1, 8, 5, "L")
		block(t.x + 1, t.y + 8, 2, 2, "N"); block(t.x + t.w - 3, t.y + 8, 2, 2, "A")
		block(t.x + 6, t.y + 8, 4, 2, "O")
		return
	}
	if (kind === "village") {
		block(t.x + 1, t.y + 1, 2, 2, "N")
		block(t.x + t.w - 3, t.y + 1, 2, 2, "H")
		block(t.x + 1, t.y + t.h - 3, 2, 2, "H")
		if (rand() < 0.6) block(t.x + t.w - 3, t.y + t.h - 3, 2, 2, "O")
		flowerRing()
		return
	}
	if (kind === "town") {
		block(t.x + 1, t.y + 1, 2, 2, "N")
		block(t.x + 4, t.y + 1, 2, 2, "A")
		block(t.x + t.w - 3, t.y + 1, 2, 2, "H")
		block(t.x + 1, t.y + t.h - 3, 2, 2, "H")
		block(t.x + 4, t.y + t.h - 3, 2, 2, "H")
		if (t.gym) block(t.x + t.w - 4, t.y + t.h - 4, 3, 3, "Y")
		else { block(t.x + t.w - 3, t.y + t.h - 3, 2, 2, "H"); block(t.x + t.w - 5, t.y + 4, 2, 2, "O") }
		flowerRing()
		return
	}
	// city: blocks of houses on a street grid, Center + Mart, a gym, and a plaza with a fountain
	block(t.x + 1, t.y + 1, 2, 2, "N")
	block(t.x + 4, t.y + 1, 2, 2, "A")
	if (t.gym) block(t.x + t.w - 5, t.y + 1, 4, 3, "Y")
	else block(t.x + t.w - 4, t.y + 1, 3, 2, "H")
	for (const [hx, hy] of [[7, 1], [10, 1], [1, 5], [4, 5], [t.w - 4, 5], [t.w - 7, 5], [1, t.h - 3], [4, t.h - 3], [t.w - 4, t.h - 3], [t.w - 7, t.h - 3], [7, t.h - 3], [10, t.h - 3]]) {
		if (hx + 2 <= t.w - 1 && hy + 2 <= t.h - 1 && !(t.gym && hx >= t.w - 5 && hy < 4)) block(t.x + hx, t.y + hy, 2, 2, "H")
	}
	// plaza in the middle: flowers round a fountain
	const px = t.x + Math.floor(t.w / 2) - 2, py = t.y + Math.floor(t.h / 2) - 2
	block(px, py, 4, 4, "O"); block(px + 1, py + 1, 2, 2, "W")
}

// ---------------------------------------------------------------- editing (stage 2): all return a new Region
const gridOf = (r: Region) => r.tiles.split("") as Tile[]
const withGrid = (r: Region, grid: Tile[], patch: Partial<Region> = {}): Region => ({ ...r, ...patch, tiles: grid.join("") })

/** Paints a square brush (size 1–3, centred on x, y). The outer border can't be painted walkable. */
export function paint(r: Region, x: number, y: number, tile: Tile, brush = 1): Region {
	const grid = gridOf(r)
	const lo = -Math.floor((brush - 1) / 2), hi = lo + brush - 1
	for (let dy = lo; dy <= hi; dy++) for (let dx = lo; dx <= hi; dx++) {
		const nx = x + dx, ny = y + dy
		if (nx < 0 || ny < 0 || nx >= r.width || ny >= r.height) continue
		grid[ny * r.width + nx] = tile
	}
	return withGrid(r, grid)
}

/** Flood-fills the connected area of the same tile (4-way). */
export function fill(r: Region, x: number, y: number, tile: Tile): Region {
	const from = tileAt(r, x, y)
	if (!from || from === tile) return r
	const grid = gridOf(r)
	const stack = [[x, y]]
	while (stack.length) {
		const [cx, cy] = stack.pop()!
		if (cx < 0 || cy < 0 || cx >= r.width || cy >= r.height || grid[cy * r.width + cx] !== from) continue
		grid[cy * r.width + cx] = tile
		stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1])
	}
	return withGrid(r, grid)
}

const clampTown = (r: Region, t: Pick<Town, "w" | "h">, x: number, y: number) => ({
	x: Math.max(2, Math.min(r.width - t.w - 2, x)), y: Math.max(2, Math.min(r.height - t.h - 2, y)),
})

/** Moves a town (its whole square, buildings included) so its centre is at (cx, cy); the old spot becomes grass. */
export function moveTown(r: Region, id: string, cx: number, cy: number): Region {
	const t = r.towns.find((x) => x.id === id)
	if (!t) return r
	const grid = gridOf(r)
	const block: Tile[] = []
	for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) block.push(grid[(t.y + y) * r.width + t.x + x])
	for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) grid[y * r.width + x] = "G"
	const { x: nx, y: ny } = clampTown(r, t, cx - Math.floor(t.w / 2), cy - Math.floor(t.h / 2))
	for (let y = ny - 1; y <= ny + t.h; y++) for (let x = nx - 1; x <= nx + t.w; x++) grid[y * r.width + x] = "G"
	for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) grid[(ny + y) * r.width + nx + x] = block[y * t.w + x]
	return withGrid(r, grid, { towns: r.towns.map((x) => x.id === id ? { ...x, x: nx, y: ny } : x) })
}

/** Adds a standard town centred on (cx, cy) at the end of the order. */
export function addTown(r: Region, cx: number, cy: number, name: string, gym = true): Region {
	const { w, h } = TOWN_DIMS.town
	const { x, y } = clampTown(r, { w, h }, cx - Math.floor(w / 2), cy - Math.floor(h / 2))
	const id = `town-${Date.now().toString(36)}`
	const town: Town = { id, name, x, y, w, h, order: r.towns.length, gym, league: false, kind: "town" }
	const grid = gridOf(r)
	stampTown(grid, r.width, r.height, town)
	return withGrid(r, grid, { towns: [...r.towns, town] })
}

/** Removes a town: its square becomes grass, routes to it stay as drawn (paths), and the order closes up. */
export function removeTown(r: Region, id: string): Region {
	const t = r.towns.find((x) => x.id === id)
	if (!t) return r
	const grid = gridOf(r)
	for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) grid[y * r.width + x] = "G"
	const towns = r.towns.filter((x) => x.id !== id).map((x, i) => ({ ...x, order: i }))
	return withGrid(r, grid, { towns })
}

/** Re-lays a town's buildings (after switching its gym on or off). */
export function setTownGym(r: Region, id: string, gym: boolean): Region {
	const t = r.towns.find((x) => x.id === id)
	if (!t || t.league) return r
	const grid = gridOf(r)
	const next = { ...t, gym }
	stampTown(grid, r.width, r.height, next)
	return withGrid(r, grid, { towns: r.towns.map((x) => x.id === id ? next : x) })
}

/** A* on the tile grid (4-way). Returns the path from start to goal inclusive. */
export function astar(W: number, H: number, start: [number, number], goal: [number, number], cost: (x: number, y: number) => number): [number, number][] {
	const key = (x: number, y: number) => y * W + x
	const g = new Float64Array(W * H).fill(Infinity)
	const came = new Int32Array(W * H).fill(-1)
	const open = new MinHeap()
	const h = (x: number, y: number) => (Math.abs(x - goal[0]) + Math.abs(y - goal[1])) * 0.6
	g[key(...start)] = 0
	open.push(h(...start), key(...start))
	const goalKey = key(...goal)
	while (open.size) {
		const cur = open.pop()
		if (cur === goalKey) break
		const cx = cur % W, cy = Math.floor(cur / W)
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
			const nx = cx + dx, ny = cy + dy
			if (nx < 1 || ny < 1 || nx >= W - 1 || ny >= H - 1) continue
			const nk = key(nx, ny), ng = g[cur] + cost(nx, ny)
			if (ng < g[nk]) { g[nk] = ng; came[nk] = cur; open.push(ng + h(nx, ny), nk) }
		}
	}
	const out: [number, number][] = []
	for (let k = goalKey; k !== -1; k = came[k]) { out.push([k % W, Math.floor(k / W)]); if (k === key(...start)) break }
	return out.reverse()
}

class MinHeap {
	private keys: number[] = []
	private vals: number[] = []
	get size() { return this.vals.length }
	push(k: number, v: number) {
		this.keys.push(k); this.vals.push(v)
		let i = this.vals.length - 1
		while (i > 0) {
			const p = (i - 1) >> 1
			if (this.keys[p] <= this.keys[i]) break
			this.swap(i, p); i = p
		}
	}
	pop(): number {
		const top = this.vals[0]
		const lk = this.keys.pop()!, lv = this.vals.pop()!
		if (this.vals.length) {
			this.keys[0] = lk; this.vals[0] = lv
			let i = 0
			for (;;) {
				const l = 2 * i + 1, r = l + 1
				let m = i
				if (l < this.vals.length && this.keys[l] < this.keys[m]) m = l
				if (r < this.vals.length && this.keys[r] < this.keys[m]) m = r
				if (m === i) break
				this.swap(i, m); i = m
			}
		}
		return top
	}
	private swap(a: number, b: number) {
		[this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
		[this.vals[a], this.vals[b]] = [this.vals[b], this.vals[a]]
	}
}

// ---------------------------------------------------------------- queries
export const tileAt = (r: Pick<Region, "tiles" | "width" | "height">, x: number, y: number): Tile | null =>
	x < 0 || y < 0 || x >= r.width || y >= r.height ? null : r.tiles[y * r.width + x] as Tile

/** Tiles reachable on foot from (x, y). */
export function reachable(r: Pick<Region, "tiles" | "width" | "height">, x: number, y: number): Uint8Array {
	const seen = new Uint8Array(r.width * r.height)
	const stack = [[x, y]]
	while (stack.length) {
		const [cx, cy] = stack.pop()!
		const t = tileAt(r, cx, cy)
		if (!t || !WALKABLE.has(t) || seen[cy * r.width + cx]) continue
		seen[cy * r.width + cx] = 1
		stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1])
	}
	return seen
}

/** The town or route a tile belongs to (for labels and encounter zones). */
export function zoneAt(r: Region, x: number, y: number): { kind: "town", town: Town } | { kind: "route", route: Route } | null {
	const town = r.towns.find((t) => x >= t.x && y >= t.y && x < t.x + t.w && y < t.y + t.h)
	if (town) return { kind: "town", town }
	let best: Route | null = null, bestD = 7
	for (const route of r.routes) {
		for (let i = 0; i < route.path.length; i += 2) {
			const d = Math.abs(route.path[i][0] - x) + Math.abs(route.path[i][1] - y)
			if (d < bestD) { bestD = d; best = route }
		}
	}
	return best ? { kind: "route", route: best } : null
}
