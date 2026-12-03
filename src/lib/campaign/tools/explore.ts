// Explore: rolls the forks in the path and what's down each one, scaled to the party (trainer levels, how many
// Pokémon they carry and how strong those are) with the Poke5e 2024 encounter budget (tools/generator.ts).
// Pure functions (seedable) — the store sends the results to the server (supabase …170500_explore.sql).
import type { ItemData, SpeciesData } from "../gameData"
import { pick, rollPokemon, shuffle, type Rng } from "../rules"
import type { OwnedPokemon } from "../types"
import { experienceAwarded, experienceBudget, type Difficulty } from "./generator"
import { buildNpcTeam, rollPrizeMoney } from "./encounterBuild"
import { ARCHETYPES, archetypeSprites } from "./trainerArchetypes"
import { buildCategories, itemThemes, normalize, rarityRank, BIOME_THEMES } from "./loot"
import type { ItemFolder } from "../gameData"

export type Dir = "left" | "forward" | "right"
export type PathKind = "wild" | "trainer" | "shop" | "trader" | "center" | "item" | "nothing"
/** speciesId + clue: a wild path (or an empty one on its trail) knows which Pokémon is near, for the hints */
export type Path = { dir: Dir, hint: string, kind: PathKind, speciesId?: string, clue?: number }
export type Trail = { speciesId: string, clue: number }
export type PartyMember = {
	trainerId: string, name: string, avatar: string | null, icon: string | null, level: number,
	party: { speciesId: string, level: number, shiny: boolean, hp: number, hpMax: number }[],
}

export const DIRS: Dir[] = ["left", "forward", "right"]
export const DIR_LABEL: Record<Dir, string> = { left: "Left", forward: "Straight on", right: "Right" }
export const KIND_LABEL: Record<PathKind, string> = { wild: "Wild Pokémon", trainer: "Trainer", shop: "Shop", trader: "Trader", center: "Pokémon Center", item: "Item", nothing: "Nothing here" }

/** how often each thing is down a path (traders are rare; many paths lead nowhere) */
export const WEIGHTS: [PathKind, number][] = [["wild", 32], ["nothing", 24], ["trainer", 16], ["item", 10], ["center", 7], ["shop", 7], ["trader", 3]]
const HINTS: Record<Exclude<PathKind, "wild" | "nothing">, string[]> = {
	trainer: ["Footsteps up ahead.", "Someone is whistling a battle tune.", "A figure waits on the trail.", "You hear a Poké Ball click open.", "Someone shouts: \"Hey, you!\""],
	shop: ["A sign with a Poké Ball on it.", "A little stall by the path.", "Someone is calling out prices."],
	trader: ["A traveller waves you over.", "Someone is calling \"Trades! Fair trades!\"", "A Pokémon fan with a big backpack."],
	center: ["A red roof peeks over the trees.", "You hear a familiar healing jingle.", "A building with a big Poké Ball sign."],
	item: ["Something glints on the ground.", "A backpack lies abandoned.", "There's a sparkle in the grass.", "A crate sits by the path."],
}
/** some paths only give a vague hint */
const VAGUE = ["The path winds on quietly.", "It's hard to see what's ahead.", "A narrow, overgrown trail.", "Fog hangs over this way.", "The trail dips out of sight.", "Birds are singing this way."]
export const NOTHING_TITLES = ["The path is quiet. Nothing here.", "Just a peaceful stretch of trail.", "A dead end… you double back.", "Nothing but a nice view."]

// ---------------------------------------------------------------- clues: vague at first, clearer the closer you get
const SOUNDS: Record<string, string> = {
	bug: "A faint buzzing comes from the grass.", water: "Something splashes nearby.", flying: "Wings flap somewhere overhead.",
	electric: "The air crackles a little.", fire: "You smell smoke.", ground: "The ground looks freshly dug up.", rock: "Pebbles tumble down a slope.",
	ghost: "A chill runs down your spine.", grass: "Leaves rustle, but there's no wind.", poison: "A sour smell hangs in the air.",
	psychic: "You get the feeling you're being watched.", ice: "It's suddenly colder this way.", dark: "Something watches from the shadows.",
	fighting: "You hear thumping, like something training.", dragon: "A low rumble echoes…", steel: "Metal clinks somewhere ahead.",
	fairy: "A soft sparkle drifts through the air.", normal: "There is rustling in the grass.",
}
const COLOURS: Record<string, string> = {
	bug: "green", grass: "green", water: "blue", fire: "red", electric: "yellow", poison: "purple", ground: "brown", rock: "grey",
	ice: "pale blue", ghost: "shadowy", psychic: "pink", dark: "dark", steel: "shiny metal", fairy: "pink", dragon: "scaly", fighting: "muscular",
	flying: "feathered", normal: "furry",
}
const SIZES: Record<string, string> = { tiny: "tiny", small: "small", medium: "mid-sized", large: "large", huge: "huge", gargantuan: "gigantic" }
type ClueSpecies = Pick<SpeciesData, "name" | "type" | "size"> & { description?: string }

/** A hint about a Pokémon nearby: 0 a sound or smell · 1 size and colour · 2 what kind of thing it is · 3 up close. */
export function clueHint(sp: ClueSpecies, level: number, known = false, rng: Rng = Math.random): string {
	const type = sp.type[0] ?? "normal"
	const desc = sp.description ?? ""
	if (level <= 0) return rng() < 0.5 ? SOUNDS[type] ?? SOUNDS.normal : "There is rustling in the grass."
	if (level === 1) return `You see a ${SIZES[sp.size?.toLowerCase()] ?? "small"}, ${COLOURS[type] ?? "strange"} creature moving.`
	if (level === 2) {
		const kind = desc.match(/^The ([\w' -]+?) Pokémon\b/i)?.[1]
		return kind ? `It looks like some kind of ${kind.toLowerCase()}…` : `It looks like a ${type}-type Pokémon…`
	}
	if (known) return `It's a ${sp.name}!`
	const detail = desc.replace(/^The [^.]*Pokémon\.\s*/i, "").replace(/\.\s+/g, ".\u0000").split("\u0000")[0]?.replace(/\b(it|its)\b/gi, (w) => w.toLowerCase())
	return detail ? `Up close: ${detail.length > 130 ? detail.slice(0, 127) + "…" : detail}` : `It's a ${COLOURS[type] ?? ""} Pokémon you don't know.`
}

function weighted<T>(items: [T, number][], rng: Rng): T {
	const total = items.reduce((s, [, w]) => s + w, 0)
	let r = rng() * total
	for (const [v, w] of items) { if ((r -= w) < 0) return v }
	return items[items.length - 1][0]
}

export type ForkOptions = {
	/** the trail the party is on (from an empty path that was close to something) */
	trail?: Trail | null,
	/** the Pokémon a fresh wild path would lead to (rolled for the party) */
	lead?: () => ClueSpecies & { id: string } | undefined,
	species?: (id: string) => ClueSpecies | undefined,
	/** has the party seen / caught this species (then up close it's named) */
	known?: (id: string) => boolean,
}

/**
 * Three ways on. Services don't repeat at one fork, no Center at the very start. Paths can lead nowhere; wild paths
 * know their Pokémon and hint at it. On a trail, one path follows it with a clearer clue: it may be the Pokémon at
 * last (likelier the closer you are; always by the fourth clue) or another empty stretch, one clue closer.
 */
export function rollPaths(step: number, rng: Rng = Math.random, o: ForkOptions = {}): Path[] {
	const used = new Set<PathKind>()
	const trailSp = o.trail ? o.species?.(o.trail.speciesId) : undefined
	const trailDir = trailSp ? DIRS[Math.floor(rng() * 3)] : null
	return DIRS.map((dir): Path => {
		if (dir === trailDir && o.trail && trailSp) {
			const clue = Math.min(3, o.trail.clue + 1)
			const found = clue >= 3 || rng() < 0.25 + 0.2 * clue
			return { dir, kind: found ? "wild" : "nothing", speciesId: o.trail.speciesId, clue, hint: clueHint(trailSp, clue, o.known?.(o.trail.speciesId), rng) }
		}
		const pool = WEIGHTS.filter(([k]) => !(["shop", "trader", "center"].includes(k) && used.has(k)) && !(k === "center" && step < 2))
		const kind = weighted(pool, rng)
		used.add(kind)
		if (kind === "wild" || (kind === "nothing" && rng() < 0.4)) {
			const sp = o.lead?.()
			if (sp) {
				// a fresh sign of a Pokémon: it's right there, or it's only the start of a trail
				const k: PathKind = kind === "wild" && rng() < 0.6 ? "wild" : "nothing"
				return { dir, kind: k, speciesId: sp.id, clue: 0, hint: clueHint(sp, 0, false, rng) }
			}
		}
		if (kind === "wild") return { dir, kind, hint: "There is rustling in the grass." }
		if (kind === "nothing") return { dir, kind, hint: pick(VAGUE, rng) }
		return { dir, kind, hint: rng() < 0.25 ? pick(VAGUE, rng) : pick(HINTS[kind], rng) }
	})
}

// ---------------------------------------------------------------- scaling
export const avgPartyLevel = (party: PartyMember[]) => {
	const lv = party.flatMap((m) => m.party.map((p) => p.level))
	return lv.length ? lv.reduce((a, b) => a + b, 0) / lv.length : Math.max(1, ...party.map((m) => m.level))
}
/** harder the further you go: low at first, then moderate, with the odd high one */
export function difficultyAt(step: number, rng: Rng): Difficulty {
	const r = rng()
	if (step >= 8 && r < 0.15) return "high"
	if (step >= 3 && r < 0.4) return "moderate"
	return "low"
}
export const budgetFor = (party: PartyMember[], difficulty: Difficulty) =>
	experienceBudget(party.map((m) => ({ level: m.level, numberOfPokemon: Math.max(1, m.party.length) })), difficulty)
const clampLevel = (n: number) => Math.max(1, Math.min(20, Math.round(n)))

const official = (s: SpeciesData) => !s.media.main?.startsWith("/unofficial")
/** species that live in the biome (everything if none do / no biome) */
export function biomePool(all: SpeciesData[], biome: string): SpeciesData[] {
	const ok = all.filter(official)
	const here = biome ? ok.filter((s) => s.habitat?.biomes.includes(biome)) : []
	return here.length >= 3 ? here : ok
}

/** Wild Pokémon: about one per trainer, levels around the party's, species picked to fit the XP budget. */
export function rollWild(all: SpeciesData[], party: PartyMember[], biome: string, step: number, rng: Rng = Math.random, shinyOdds = 100, lead?: SpeciesData): OwnedPokemon[] {
	const pool = biomePool(all, biome)
	const avg = avgPartyLevel(party)
	const budget = budgetFor(party, difficultyAt(step, rng))
	const count = Math.max(1, Math.min(6, party.length + (rng() < 0.2 ? 1 : 0)))
	const per = budget / count
	const out: OwnedPokemon[] = []
	for (let i = 0; i < count; i++) {
		const level = clampLevel(avg - 2 + Math.floor(rng() * 3))
		const fits = pool.filter((s) => s.minLevel <= level && experienceAwarded(level, s.sr) <= per * 1.2)
		const decent = fits.filter((s) => experienceAwarded(level, s.sr) >= per * 0.3)
		const choice = i === 0 && lead ? lead : decent.length ? pick(decent, rng) : fits.length ? pick(fits, rng)
			: [...pool].filter((s) => s.minLevel <= level).sort((a, b) => a.sr - b.sr)[0] ?? pool[0]
		out.push(rollPokemon(choice, Math.max(level, choice.minLevel), { rng, shinyOdds }))
	}
	return out
}

export type TrainerRoll = { name: string, avatar: string | null, pokemon: OwnedPokemon[], prize: number }
/** A trainer met on the path: a familiar trainer class with a themed team around the party's level. */
export function rollTrainer(all: SpeciesData[], party: PartyMember[], biome: string, step: number, spriteCatalog: string[], rng: Rng = Math.random): TrainerRoll {
	const classes = ARCHETYPES.filter((a) => !a.pickType)
	const a = pick(classes, rng)
	const avg = avgPartyLevel(party)
	const shift = Math.min(1, a.levelShift ?? 0) + (difficultyAt(step, rng) === "high" ? 1 : 0)
	const size = Math.max(1, Math.min(6, party.length + (rng() < 0.35 ? 1 : 0)))
	const team = buildNpcTeam(all.filter(official), {
		name: "", specialty: "", types: a.types.filter(Boolean), signature: a.signature, maxSr: a.maxSr,
		teamSize: size, minLevel: clampLevel(avg - 1 + shift), maxLevel: clampLevel(avg + shift), biome, shinyOdds: 100,
	}, rng)
	const sprites = archetypeSprites(a, spriteCatalog)
	const title = a.label.split(" /")[0].replace(/^Team (\w+) Grunt$/, "$1 Grunt")
	return { name: `${title} ${pick(a.names, rng)}`.replace(/Grunt Grunt$/, "Grunt"), avatar: sprites.length ? pick(sprites, rng) : null, pokemon: team.pokemon, prize: rollPrizeMoney(team.strongestLevel, rng) }
}

/** A trader's three offers, around the party's level. */
export function rollTrades(all: SpeciesData[], party: PartyMember[], biome: string, rng: Rng = Math.random): OwnedPokemon[] {
	const avg = avgPartyLevel(party)
	const pool = biomePool(all, "").filter((s) => s.sr <= Math.max(2, avg / 2 + 1))
	const themed = biomePool(all, biome)
	return Array.from({ length: 3 }, (_, i) => {
		const level = clampLevel(avg - 1 + Math.floor(rng() * 3))
		const src = (i === 0 ? themed : pool).filter((s) => s.minLevel <= level)
		const sp = pick(src.length ? src : pool, rng)
		return rollPokemon(sp, Math.max(level, sp.minLevel), { rng })
	})
}

/** item names by when they turn up (trainer level / average Pokémon level) */
const SHOP_ITEMS: [string, number][] = [
	["Pokéball", 1], ["Potion", 1], ["Antidote", 1], ["Paralyze Heal", 1], ["Awakening", 1], ["Burn Heal", 1], ["Ice Heal", 3],
	["Great Ball", 4], ["Super Potion", 4], ["Escape Rope", 2], ["Repel", 2], ["Revive", 6], ["Full Heal", 8],
	["Ultra Ball", 9], ["Hyper Potion", 9], ["Max Potion", 13], ["Full Restore", 15],
]
const FINDS: [string, number, number][] = [
	["Potion", 1, 30], ["Pokéball", 1, 30], ["Oran Berry", 1, 20], ["Antidote", 1, 12], ["Great Ball", 4, 14], ["Super Potion", 4, 14],
	["Sitrus Berry", 4, 10], ["Revive", 6, 8], ["Ultra Ball", 9, 8], ["Hyper Potion", 9, 8], ["Max Revive", 12, 3],
]
const findItem = (items: Map<string, ItemData>, name: string) => {
	const key = normalize(name)
	for (const it of items.values()) if (normalize(it.name) === key) return it
	return undefined
}

export type ShopRoll = { keeper: string, stock: { itemId: string, price: number }[] }
export function rollShop(items: Map<string, ItemData>, party: PartyMember[], rng: Rng = Math.random): ShopRoll {
	const lv = Math.max(avgPartyLevel(party), ...party.map((m) => m.level))
	const stock = shuffle(SHOP_ITEMS.filter(([, at]) => at <= lv), rng).slice(0, 5 + Math.floor(rng() * 3))
		.flatMap(([name]) => { const it = findItem(items, name); return it && Number(it.cost) > 0 ? [{ itemId: it.id, price: Math.round(Number(it.cost)) }] : [] })
	return { keeper: pick(["Mart clerk", "Travelling merchant", "Hiker with a cart", "Old shopkeeper"], rng), stock }
}

export function rollFind(items: Map<string, ItemData>, party: PartyMember[], rng: Rng = Math.random): { itemId: string, quantity: number, name: string } | null {
	const lv = avgPartyLevel(party)
	const pool = FINDS.filter(([, at]) => at <= lv).map(([n, , w]) => [n, w] as [string, number])
	for (let tries = 0; tries < 5 && pool.length; tries++) {
		const name = weighted(pool, rng)
		const it = findItem(items, name)
		if (it) return { itemId: it.id, quantity: name.includes("Candy") || name.includes("Max") ? 1 : 1 + Math.floor(rng() * 2), name: it.name }
	}
	return null
}

export const BIOME_EMOJI: Record<string, string> = {
	forest: "🌲", jungle: "🌴", woodland: "🌳", field: "🌾", grassland: "🌾", city: "🏙", industrial: "🏭", volcano: "🌋", cave: "🪨",
	mountain: "⛰", desert: "🏜", badland: "🏜", pond: "💧", lake: "💧", river: "🌊", riverside: "🌊", beach: "🏖", ocean: "🌊", reef: "🐚",
	"polar-sea": "🧊", abyss: "🌑", swamp: "🍄", glacier: "🧊", tundra: "❄", ruin: "🏛",
}

// ---------------------------------------------------------------- drops
let dropCache: { items: Map<string, ItemData>, list: { item: ItemData, themes: Set<string> }[] } | null = null
/** everyday items (common / uncommon, no TMs or key items) with their themes (water, fire, grass, rock…) */
function dropPool(items: Map<string, ItemData>, folders: ItemFolder[]) {
	if (dropCache?.items === items) return dropCache.list
	const cats = buildCategories(folders, [...items.values()])
	const list = [...items.values()].filter((i) => !i.move && Number(i.cost) > 0 && Number(i.cost) <= 5000 && rarityRank(i.rarity) <= 1 && !/key|tm|hm|mega|z-crystal|memory/i.test(i.type ?? "") && !/memory disc|\bkit\b|lemonade|soda|fresh water/i.test(i.name))
		.map((item) => { const m = cats.categoryMeta.get(item.folder ?? "none"); return { item, themes: itemThemes(item.name, m?.group ?? "", m?.label ?? "") } })
		.filter((x) => x.themes.size > 0 && !(x.themes.size === 1 && x.themes.has("shop")))
	dropCache = { items, list }
	return list
}
/**
 * Items the wild Pokémon will drop when beaten (about 2 in 5 do): something that fits where you are or what the
 * Pokémon is (a water type by the lake → a Mystic Water or berries…). [{ index, itemId, quantity }]
 */
export function rollDrops(mons: { speciesId: string }[], species: (id: string) => SpeciesData | undefined, items: Map<string, ItemData>, folders: ItemFolder[], biome: string, rng: Rng = Math.random) {
	const pool = dropPool(items, folders)
	const out: { index: number, itemId: string, quantity: number }[] = []
	mons.forEach((m, index) => {
		if (rng() >= 0.4) return
		const wanted = new Set([...(BIOME_THEMES[biome] ?? []), ...(species(m.speciesId)?.type ?? [])])
		const fit = pool.filter((x) => [...x.themes].some((t) => wanted.has(t)))
		const from = fit.length ? fit : pool.filter((x) => x.themes.has("grass"))
		if (!from.length) return
		const it = pick(from, rng).item
		out.push({ index, itemId: it.id, quantity: Number(it.cost) <= 300 && rng() < 0.3 ? 2 : 1 })
	})
	return out
}
