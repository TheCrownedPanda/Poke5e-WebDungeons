// Draws a region with our own procedural pixel tiles (no game art): each tile is a base colour plus a few
// deterministic details (grass specks, tall-grass blades, tree canopies, waves, roofs…) so the map reads at a glance.
import type { Region, Tile } from "./region"

const C = {
	grass: "#6fbf5a", grassDark: "#5aa848", grassLight: "#8ad06f",
	tall: "#3f9a3a", tallDark: "#2c7a2a", tallLight: "#66c24f",
	treeGround: "#4f9a44", tree: "#2f7a33", treeDark: "#1f5524", treeLight: "#4aa04a", trunk: "#6b4a2b",
	water: "#3f86d6", waterDark: "#2f6fbd", waterLight: "#8cc4f2",
	sand: "#e6d39a", sandDark: "#d1bb7c",
	rock: "#9a7b56", rockDark: "#735a3d", rockLight: "#b99a72",
	cave: "#4a3b2e", caveDark: "#33281f", caveLight: "#6a5644",
	path: "#d9c08c", pathDark: "#c4a874",
	plank: "#a87a48", plankDark: "#7d5932",
	pave: "#cfc6b4", paveDark: "#b5ab97",
	wall: "#efe7d6", wallDark: "#c9bfa9", door: "#5b3d27",
	roofHouse: ["#c8553d", "#3d7cc8", "#5aa05a", "#b0569e"], roofCenter: "#e04848", roofGym: "#6b5bd6", roofLeague: "#d9a521", roofMart: "#3f8fd9",
	flowerRed: "#e8566b", flowerYellow: "#f2d54a", flowerWhite: "#fbf6ec",
	snow: "#eef3fa", snowShade: "#cfdcec", pine: "#2f6b55", pineDark: "#1f4a3b", pineSnow: "#f4f8fc",
	desert: "#e9c27a", desertDark: "#d4a85e", cactus: "#4f9a52", cactusDark: "#357a3a",
	swamp: "#5d7a45", swampDark: "#46602f", swampWater: "#4f7e78",
	lava: "#e2531f", lavaLight: "#ffb13b", lavaDark: "#a8300f",
}

/** small deterministic hash for per-tile variation */
const hash = (x: number, y: number) => {
	let h = (x * 374761393 + y * 668265263) >>> 0
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Which 2×2 / 3×3 / 6×4 building a building tile belongs to, so roofs and doors line up. */
function buildingPart(r: Region, x: number, y: number, t: Tile) {
	let left = x, top = y
	while (left > 0 && r.tiles[y * r.width + left - 1] === t) left--
	while (top > 0 && r.tiles[(top - 1) * r.width + x] === t) top--
	let right = x, bottom = y
	while (right + 1 < r.width && r.tiles[y * r.width + right + 1] === t) right++
	while (bottom + 1 < r.height && r.tiles[(bottom + 1) * r.width + x] === t) bottom++
	return { dx: x - left, dy: y - top, w: right - left + 1, h: bottom - top + 1, ox: left, oy: top }
}

export function drawTile(g: CanvasRenderingContext2D, r: Region, x: number, y: number, s: number) {
	const t = r.tiles[y * r.width + x] as Tile
	const px = x * s, py = y * s, u = s / 8 // one "pixel" of the 8×8 tile
	const rect = (c: string, ax: number, ay: number, w: number, h: number) => { g.fillStyle = c; g.fillRect(px + ax * u, py + ay * u, w * u, h * u) }
	const v = hash(x, y)
	switch (t) {
	case "O":
		rect(C.grass, 0, 0, 8, 8)
		for (const [fx, fy, c] of [[1, 1, C.flowerRed], [5, 2, C.flowerYellow], [2, 5, C.flowerWhite], [6, 6, C.flowerRed]] as const) {
			rect(v < 0.5 ? c : c === C.flowerRed ? C.flowerYellow : C.flowerRed, fx, fy, 1, 1); rect(C.grassDark, fx, fy + 1, 1, 1)
		}
		break
	case "I":
		rect(C.snow, 0, 0, 8, 8)
		if (v < 0.5) rect(C.snowShade, Math.floor(v * 14) % 6, Math.floor(v * 29) % 7, 2, 1)
		break
	case "J":
		rect(C.snow, 0, 0, 8, 8)
		rect(C.pineDark, 2, 1, 4, 6); rect(C.pine, 3, 0, 2, 2); rect(C.pine, 2, 2, 4, 2); rect(C.pine, 1, 4, 6, 2)
		rect(C.pineSnow, 3, 0, 2, 1); rect(C.pineSnow, 2, 2, 2, 1); rect(C.pineSnow, 1, 4, 2, 1)
		rect(C.trunk, 3, 6, 2, 2)
		break
	case "D":
		rect(C.desert, 0, 0, 8, 8)
		if ((x * 3 + y) % 4 === 0) rect(C.desertDark, 1, 3, 4, 1)
		if (v > 0.6) rect(C.desertDark, Math.floor(v * 17) % 7, Math.floor(v * 41) % 7, 1, 1)
		break
	case "X":
		rect(C.desert, 0, 0, 8, 8)
		rect(C.cactusDark, 3, 1, 2, 7); rect(C.cactus, 3, 1, 1, 6)
		rect(C.cactusDark, 1, 3, 2, 1); rect(C.cactusDark, 1, 2, 1, 2); rect(C.cactusDark, 5, 4, 2, 1); rect(C.cactusDark, 6, 3, 1, 2)
		break
	case "Q":
		rect(C.swamp, 0, 0, 8, 8)
		rect(C.swampWater, 1 + Math.floor(v * 3), 4, 4, 2)
		rect(C.swampDark, 1, 1, 1, 2); rect(C.swampDark, 5, 1, 1, 3); rect(C.swampDark, 6, 5, 1, 2)
		break
	case "V":
		rect(C.lava, 0, 0, 8, 8)
		rect(C.lavaLight, 1 + Math.floor(v * 4), 2, 3, 1); rect(C.lavaDark, 2, 6, 4, 1)
		if (v > 0.5) rect(C.lavaLight, 5, 4, 2, 1)
		break
	case "G":
		rect(C.grass, 0, 0, 8, 8)
		if (v < 0.5) rect(C.grassLight, Math.floor(v * 14), Math.floor(v * 31) % 7, 1, 1)
		if (v > 0.7) rect(C.grassDark, Math.floor(v * 23) % 7, Math.floor(v * 11) % 7, 1, 1)
		break
	case "T":
		rect(C.tall, 0, 0, 8, 8)
		for (const [bx, by] of [[1, 2], [4, 1], [2, 5], [5, 4]]) { rect(C.tallLight, bx, by, 1, 2); rect(C.tallDark, bx + 1, by + 1, 1, 2) }
		break
	case "F":
		rect(C.treeGround, 0, 0, 8, 8)
		rect(C.treeDark, 1, 1, 6, 6); rect(C.tree, 1, 1, 5, 5); rect(C.treeLight, 2, 2, 2, 1)
		rect(C.trunk, 3, 6, 2, 2)
		break
	case "W":
		rect(C.water, 0, 0, 8, 8)
		if ((x + y) % 3 === 0) { rect(C.waterLight, 1, 3, 3, 1); rect(C.waterDark, 4, 6, 3, 1) }
		break
	case "S":
		rect(C.sand, 0, 0, 8, 8)
		if (v < 0.6) rect(C.sandDark, Math.floor(v * 13) % 7, Math.floor(v * 29) % 7, 1, 1)
		break
	case "M":
		rect(C.rock, 0, 0, 8, 8)
		rect(C.rockLight, 0, 0, 8, 2); rect(C.rockDark, 0, 6, 8, 2)
		if (v < 0.5) rect(C.rockDark, 2 + Math.floor(v * 6), 3, 2, 1)
		break
	case "K":
		rect(C.cave, 0, 0, 8, 8)
		if (v < 0.4) rect(C.caveLight, Math.floor(v * 17) % 7, Math.floor(v * 37) % 7, 1, 1)
		if (v > 0.8) rect(C.caveDark, Math.floor(v * 7) % 6, Math.floor(v * 13) % 6, 2, 1)
		break
	case "P":
		rect(C.path, 0, 0, 8, 8)
		if (v < 0.3) rect(C.pathDark, Math.floor(v * 25) % 7, Math.floor(v * 19) % 7, 1, 1)
		break
	case "B":
		rect(C.water, 0, 0, 8, 8)
		rect(C.plank, 0, 1, 8, 6)
		for (let i = 1; i < 8; i += 2) rect(C.plankDark, i, 1, 1, 6)
		break
	case "R":
		rect(C.pave, 0, 0, 8, 8)
		rect(C.paveDark, 0, 7, 8, 1); rect(C.paveDark, 7, 0, 1, 8)
		break
	case "H": case "N": case "A": case "Y": case "L": {
		const b = buildingPart(r, x, y, t)
		const roof = t === "N" ? C.roofCenter : t === "A" ? C.roofMart : t === "Y" ? C.roofGym : t === "L" ? C.roofLeague : C.roofHouse[Math.floor(hash(b.ox, b.oy) * 4)]
		const roofRows = Math.ceil(b.h / 2) // top half roof, bottom half wall
		if (b.dy < roofRows) {
			rect(roof, 0, 0, 8, 8)
			rect("rgba(0,0,0,0.18)", 0, 6, 8, 2)
			if (b.dy === 0) rect("rgba(255,255,255,0.25)", 0, 0, 8, 1)
			// emblem on the centre roof tile
			if (b.dy === roofRows - 1 && b.dx === Math.floor((b.w - 1) / 2)) {
				if (t === "N") { rect("#fff", 3, 2, 2, 4); rect("#fff", 2, 3, 4, 2) }
				if (t === "Y") { rect("#fff", 2, 2, 4, 4); rect(roof, 3, 3, 2, 2) }
				if (t === "L") { rect("#fff", 3, 1, 2, 5); rect("#fff", 1, 3, 6, 1) }
				if (t === "A") { rect("#fff", 1, 2, 6, 1); rect("#fff", 1, 4, 6, 1) }
			}
		} else {
			rect(C.wall, 0, 0, 8, 8)
			rect(C.wallDark, 0, 7, 8, 1)
			const doorCol = Math.floor((b.w - 1) / 2)
			if (b.dy === b.h - 1 && b.dx === doorCol) rect(C.door, 2, 3, 4, 5)
			else rect("#7fb6e0", 2, 2, 3, 3) // window
		}
		break
	}
	}
}

/** Draws the whole region into a canvas at `s` px per tile. */
export function drawRegion(canvas: HTMLCanvasElement, r: Region, s: number) {
	canvas.width = r.width * s
	canvas.height = r.height * s
	const g = canvas.getContext("2d")!
	g.imageSmoothingEnabled = false
	for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) drawTile(g, r, x, y, s)
}
