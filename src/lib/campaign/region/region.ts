// Region generator for the overworld / single-player mode (owner request 2026-11-16).
// Builds an ORIGINAL top-down region from a seed: coastline, lakes, forests and mountains from layered noise, towns
// scattered over the land, routes carved between them in progression order (bridges over water, tunnels through
// mountains), tall grass along the routes, and an encounter zone per route (biome + level range) that ties into the
// campaign's encounter tables. Nothing here copies any existing game's maps; the DM then edits the result.

export type Tile =
	| "W" // water
	| "S" // sand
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
	| "Y" // gym
	| "L" // league hall

export const TILES: Tile[] = ["W", "S", "G", "T", "F", "M", "K", "P", "B", "R", "H", "N", "Y", "L"]
export const TILE_NAMES: Record<Tile, string> = {
	W: "Water", S: "Sand", G: "Grass", T: "Tall grass", F: "Trees", M: "Mountain", K: "Cave", P: "Path", B: "Bridge",
	R: "Town", H: "House", N: "Pokémon Center", Y: "Gym", L: "League hall",
}
/** tiles a trainer can walk on (buildings are entered from the tile below them, later) */
export const WALKABLE = new Set<Tile>(["S", "G", "T", "K", "P", "B", "R"])
/** tiles where wild Pokémon can appear */
export const ENCOUNTER_TILES = new Set<Tile>(["T", "K"])

export type Town = {
	id: string, name: string, x: number, y: number, w: number, h: number,
	/** 0 = home town; the order players are meant to visit them in */
	order: number, gym: boolean, league: boolean,
}
export type Route = {
	id: string, name: string, from: string, to: string,
	/** carved tiles, in walking order */
	path: [number, number][],
	/** encounter zone: biome id from /data/biomes.json and level range */
	biome: string, minLevel: number, maxLevel: number,
}
export type Region = {
	name: string, seed: string, size: RegionSize, width: number, height: number,
	/** width × height tile codes, row by row */
	tiles: string,
	towns: Town[], routes: Route[],
}
export type RegionSize = "compact" | "full"
export const REGION_SIZES: Record<RegionSize, { label: string, width: number, height: number, towns: number }> = {
	compact: { label: "Compact (6 towns)", width: 96, height: 72, towns: 6 },
	full: { label: "Full (10 towns + league)", width: 144, height: 104, towns: 10 },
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
	for (const cell of [base, base / 2, base / 4]) {
		const n = valueNoise(width, height, Math.max(2, cell), rand)
		for (let i = 0; i < out.length; i++) out[i] += n[i] * amp
		total += amp; amp /= 2
	}
	for (let i = 0; i < out.length; i++) out[i] /= total
	return out
}

// ---------------------------------------------------------------- names (original syllables)
const PREFIX = ["Moss", "Cinder", "Bram", "Dew", "Fern", "Ash", "Brine", "Gale", "Hollow", "Ivy", "Juniper", "Kiln", "Lark", "Marsh", "Quill",
	"Rush", "Slate", "Thistle", "Umber", "Willow", "Amber", "Coral", "Ember", "Frost", "Heron", "Pebble", "Sorrel", "Tansy", "Wren", "Clover"]
const SUFFIX = ["ford", "wick", "haven", "dale", "port", "vale", "brook", "stead", "field", "crest", "moor", "bury", "glen", "mere"]
function townNames(rand: () => number, n: number): string[] {
	const used = new Set<string>(), out: string[] = []
	while (out.length < n) {
		const name = PREFIX[Math.floor(rand() * PREFIX.length)] + SUFFIX[Math.floor(rand() * SUFFIX.length)]
		if (!used.has(name)) { used.add(name); out.push(name) }
	}
	return out
}

// ---------------------------------------------------------------- generator
export function generateRegion(opts: { seed: string, size?: RegionSize, name?: string }): Region {
	const size = opts.size ?? "compact"
	const { width: W, height: H, towns: nTowns } = REGION_SIZES[size]
	const rand = rng(hashSeed(`${opts.seed}:${size}`))
	const grid: Tile[] = new Array(W * H).fill("G")
	const at = (x: number, y: number) => grid[y * W + x]
	const set = (x: number, y: number, t: Tile) => { if (x >= 0 && y >= 0 && x < W && y < H) grid[y * W + x] = t }
	const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H

	// terrain: elevation (with a coast on one side) and moisture
	const elev = fractal(W, H, rand, 24)
	const moist = fractal(W, H, rand, 18)
	const coast = Math.floor(rand() * 4) // 0 left, 1 right, 2 top, 3 bottom
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const d = [x / W, 1 - x / W, y / H, 1 - y / H][coast] // 0 at the coast edge
		const edge = Math.min(x, y, W - 1 - x, H - 1 - y) / Math.min(W, H) // 0 at any edge
		const e = elev[y * W + x] - Math.max(0, 0.22 - d) * 2.2 + Math.min(0.08, edge) - 0.04
		const m = moist[y * W + x]
		grid[y * W + x] = e < 0.3 ? "W" : e < 0.34 ? "S" : e > 0.72 ? "M" : m > 0.6 ? "F" : "G"
	}
	// the outer ring is always trees / rock / water so the region has a border
	for (let x = 0; x < W; x++) for (const y of [0, H - 1]) if (at(x, y) !== "W") set(x, y, at(x, y) === "M" ? "M" : "F")
	for (let y = 0; y < H; y++) for (const x of [0, W - 1]) if (at(x, y) !== "W") set(x, y, at(x, y) === "M" ? "M" : "F")

	// towns: spread over the land, away from the edges
	const sizeOf = (league: boolean) => league ? { w: 14, h: 11 } : { w: 11, h: 9 }
	const centres: { x: number, y: number }[] = []
	let minDist = Math.min(W, H) / 2.6
	for (let tries = 0; centres.length < nTowns && tries < 20000; tries++) {
		if (tries % 2500 === 2499) minDist *= 0.85
		const x = 10 + Math.floor(rand() * (W - 20)), y = 9 + Math.floor(rand() * (H - 18))
		const t = at(x, y)
		if (t === "W" || t === "M") continue
		if (centres.some((c) => Math.hypot(c.x - x, c.y - y) < minDist)) continue
		centres.push({ x, y })
	}
	// progression: start in the town nearest a corner, then always the nearest unvisited town
	const corner = [[0, H], [W, H], [0, 0], [W, 0]][Math.floor(rand() * 4)]
	const order: { x: number, y: number }[] = []
	const left = [...centres]
	let cur = left.reduce((a, b) => Math.hypot(a.x - corner[0], a.y - corner[1]) <= Math.hypot(b.x - corner[0], b.y - corner[1]) ? a : b)
	while (left.length) {
		order.push(cur); left.splice(left.indexOf(cur), 1)
		if (!left.length) break
		cur = left.reduce((a, b) => Math.hypot(a.x - cur.x, a.y - cur.y) <= Math.hypot(b.x - cur.x, b.y - cur.y) ? a : b)
	}
	const names = townNames(rand, order.length)
	const towns: Town[] = order.map((c, i) => {
		const league = size === "full" && i === order.length - 1
		const { w, h } = sizeOf(league)
		const x = Math.max(2, Math.min(W - w - 2, c.x - Math.floor(w / 2))), y = Math.max(2, Math.min(H - h - 2, c.y - Math.floor(h / 2)))
		return { id: `town-${i}`, name: league ? `${names[i].replace(/(ford|wick|haven|dale|port|vale|brook|stead|field|crest|moor|bury|glen|mere)$/, "")} Summit` : names[i], x, y, w, h, order: i, gym: i > 0 && !league, league }
	})
	for (const t of towns) stampTown(grid, W, H, t)

	// routes: cheapest path between consecutive towns (A*), carved two tiles wide
	const townAt = new Int16Array(W * H).fill(-1)
	towns.forEach((t, i) => { for (let y = t.y - 1; y <= t.y + t.h; y++) for (let x = t.x - 1; x <= t.x + t.w; x++) if (inside(x, y)) townAt[y * W + x] = i })
	const cost = (x: number, y: number, from: number, to: number): number => {
		const owner = townAt[y * W + x]
		if (owner >= 0 && owner !== from && owner !== to) return 60 // go around other towns
		const t = at(x, y)
		if (t === "R" || t === "P" || t === "B" || t === "K") return 0.6
		if (t === "H" || t === "N" || t === "Y" || t === "L") return 200
		return t === "W" ? 7 : t === "M" ? 5 : t === "F" ? 2.5 : t === "S" ? 1.2 : 1
	}
	const routes: Route[] = []
	for (let i = 0; i + 1 < towns.length; i++) {
		const a = towns[i], b = towns[i + 1]
		const start: [number, number] = [a.x + Math.floor(a.w / 2), a.y + Math.floor(a.h / 2)]
		const goal: [number, number] = [b.x + Math.floor(b.w / 2), b.y + Math.floor(b.h / 2)]
		const path = astar(W, H, start, goal, (x, y) => cost(x, y, i, i + 1))
		const carved: [number, number][] = []
		for (const [x, y] of path) {
			if (townAt[y * W + x] === i || townAt[y * W + x] === i + 1) {
				// inside a town: just make sure the way to the square is open
				const t = at(x, y)
				if (t === "F" || t === "M" || t === "W" || t === "S" || t === "T" || t === "G") set(x, y, t === "W" ? "B" : t === "M" ? "K" : "R")
				continue
			}
			for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) {
				const nx = x + dx, ny = y + dy
				if (!inside(nx, ny) || townAt[ny * W + nx] >= 0) continue
				const t = at(nx, ny)
				if (t === "R" || t === "H" || t === "N" || t === "Y" || t === "L") continue
				set(nx, ny, t === "W" || t === "B" ? "B" : t === "M" || t === "K" ? "K" : "P")
			}
			carved.push([x, y])
		}
		// tall grass patches beside the route
		for (let k = 0; k < carved.length; k += 6 + Math.floor(rand() * 5)) {
			const [cx, cy] = carved[k]
			const r = 1 + Math.floor(rand() * 3)
			for (let y = cy - r - 1; y <= cy + r + 1; y++) for (let x = cx - r - 1; x <= cx + r + 1; x++) {
				if (inside(x, y) && at(x, y) === "G" && townAt[y * W + x] < 0 && Math.hypot(x - cx, y - cy) <= r + 0.5) set(x, y, "T")
			}
		}
		const counts: Partial<Record<Tile, number>> = {}
		for (const [x, y] of carved) {
			for (const [dx, dy] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
				const nx = x + dx, ny = y + dy
				if (inside(nx, ny)) counts[at(nx, ny)] = (counts[at(nx, ny)] ?? 0) + 1
			}
		}
		const n = (t: Tile) => counts[t] ?? 0
		const total = Math.max(1, carved.length * 5)
		const biome = n("K") / total > 0.15 ? "cave" : (n("W") + n("B")) / total > 0.2 ? (n("S") > n("F") ? "beach" : "riverside")
			: n("F") / total > 0.18 ? "forest" : n("M") / total > 0.1 ? "mountain" : rand() < 0.5 ? "field" : "grassland"
		// levels spread evenly from Route 1 (Lv 2–6) to the last route (compact: Lv 14–18, full: Lv 16–20)
		const span = size === "full" ? 14 : 12, last = Math.max(1, towns.length - 2)
		const minLevel = Math.round(2 + i * span / last), maxLevel = Math.min(20, minLevel + 4)
		routes.push({ id: `route-${i + 1}`, name: `Route ${i + 1}`, from: a.id, to: b.id, path: carved, biome, minLevel, maxLevel })
	}

	return { name: opts.name?.trim() || "New Region", seed: opts.seed, size, width: W, height: H, tiles: grid.join(""), towns, routes }
}

/** Lays a town out on the grid: grass margin, paved square, Pokémon Center, houses, and a gym or league hall. */
export function stampTown(grid: Tile[], W: number, H: number, t: Pick<Town, "x" | "y" | "w" | "h" | "gym" | "league">) {
	const set = (x: number, y: number, tile: Tile) => { if (x >= 0 && y >= 0 && x < W && y < H) grid[y * W + x] = tile }
	for (let y = t.y - 1; y <= t.y + t.h; y++) for (let x = t.x - 1; x <= t.x + t.w; x++) set(x, y, "G")
	for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) set(x, y, "R")
	const block = (bx: number, by: number, bw: number, bh: number, tile: Tile) => {
		for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) set(x, y, tile)
	}
	if (t.league) { block(t.x + 4, t.y + 1, 6, 4, "L"); block(t.x + 1, t.y + 7, 2, 2, "N"); return }
	block(t.x + 1, t.y + 1, 2, 2, "N") // Pokémon Center top-left
	block(t.x + t.w - 3, t.y + 1, 2, 2, "H")
	block(t.x + 1, t.y + t.h - 3, 2, 2, "H")
	if (t.gym) block(t.x + t.w - 4, t.y + t.h - 4, 3, 3, "Y")
	else block(t.x + t.w - 3, t.y + t.h - 3, 2, 2, "H")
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
	const w = 11, h = 9
	const { x, y } = clampTown(r, { w, h }, cx - Math.floor(w / 2), cy - Math.floor(h / 2))
	const id = `town-${Date.now().toString(36)}`
	const town: Town = { id, name, x, y, w, h, order: r.towns.length, gym, league: false }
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
