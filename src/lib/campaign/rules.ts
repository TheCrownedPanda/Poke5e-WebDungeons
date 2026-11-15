// Pure campaign rules. Formulas mirror Poke5e's own modules so the game behaves exactly like poke5e.app:
// - HP by level: DynamicLeveler.adjustStats (base HP at the species' min level, + (avg hit die + CON mod) per level, min 8)
// - Moves: MovesetGenerator.chooseMoves (random 4 from start + levelN moves where N <= level)
// - Catch DC: CatchDc.calculate
// - Proficiency: Level.proficiencyBonus
// - Encounter defaults (shiny 1 in 100, pool filters): TheCrownedPanda/Pokemon5e-Tools-Module generator.js
import type { SpeciesData, MoveData } from "./gameData"
import type { Attribute, OwnedPokemon, Trainer, CampaignSettings } from "./types"

export type Rng = () => number

export const ATTRIBUTES: Attribute[] = ["str", "dex", "con", "int", "wis", "cha"]

export const NATURES_2024 = [
	"Hardy", "Lonely", "Brave", "Adamant", "Naughty", "Bold", "Docile", "Relaxed", "Impish", "Lax",
	"Timid", "Hasty", "Serious", "Jolly", "Naive", "Modest", "Mild", "Quiet", "Bashful", "Rash",
	"Calm", "Gentle", "Sassy", "Careful", "Quirky",
]

export const modifier = (score: number) => Math.floor((score - 10) / 2)
export const proficiencyBonus = (level: number) => 2 + Math.floor((level - 1) / 4)

export function hitDieAverage(hitDice: string): number {
	const size = Number(hitDice.replace(/^\d*d/, ""))
	return Math.ceil(0.5 + size / 2)
}

export function maxHpAtLevel(species: SpeciesData, level: number): number {
	const delta = level - species.minLevel
	return Math.max(8, species.hp + delta * (hitDieAverage(species.hitDice) + modifier(species.attributes.con)))
}

export function movesAvailableAtLevel(species: SpeciesData, level: number): string[] {
	const out = [...(species.moves.start ?? [])]
	for (const [key, ids] of Object.entries(species.moves)) {
		const m = key.match(/^level(\d+)$/)
		if (m && Number(m[1]) <= level) out.push(...(ids as string[]))
	}
	return [...new Set(out)]
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
	const a = [...items]
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]]
	}
	return a
}

export function pick<T>(items: T[], rng: Rng): T {
	return items[Math.floor(rng() * items.length)]
}

/** A UUID v4 (the database id format). Uses the given RNG so seeded tests stay repeatable. */
export function newId(rng: Rng = Math.random): string {
	const hex = Array.from({ length: 32 }, () => Math.floor(rng() * 16).toString(16))
	hex[12] = "4"
	hex[16] = "89ab"[Math.floor(rng() * 4)]
	const h = hex.join("")
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Rolls a full Pokémon instance of a species at a level: HP, 4 moves, nature, non-hidden ability, shiny. */
export function rollPokemon(species: SpeciesData, level: number, opts: { rng?: Rng, shinyOdds?: number } = {}): OwnedPokemon {
	const rng = opts.rng ?? Math.random
	const lvl = Math.max(species.minLevel, Math.min(20, level))
	const maxHp = maxHpAtLevel(species, lvl)
	const abilities = species.abilities.filter((a) => !a.hidden)
	return {
		id: newId(rng),
		speciesId: species.id,
		nickname: null,
		level: lvl,
		exp: 0,
		hp: { current: maxHp, max: maxHp },
		attributes: { ...species.attributes },
		nature: pick(NATURES_2024, rng),
		abilityId: (abilities.length ? pick(abilities, rng) : species.abilities[0])?.id ?? "",
		moves: shuffle(movesAvailableAtLevel(species, lvl), rng).slice(0, 4).map((moveId) => ({ moveId, ppUsed: 0 })),
		heldItemId: null,
		status: [],
		shiny: Math.floor(rng() * (opts.shinyOdds ?? 100)) === 0,
	}
}

export type PoolFilter = { biome?: string, type?: string, minSr?: number, maxSr?: number, maxMinLevel?: number }

export function filterPool(species: SpeciesData[], f: PoolFilter): SpeciesData[] {
	return species.filter((s) =>
		(f.biome ? s.habitat?.biomes.includes(f.biome) : true)
		&& (f.type ? s.type.includes(f.type) : true)
		&& (f.minSr != null ? s.sr >= f.minSr : true)
		&& (f.maxSr != null ? s.sr <= f.maxSr : true)
		&& (f.maxMinLevel != null ? s.minLevel <= f.maxMinLevel : true))
}

/** Damage dice for a move at a Pokémon level, from the move's level-keyed dice table. */
export function damageDiceAtLevel(move: MoveData, level: number): string | null {
	const dice = move.damage?.dice
	if (!dice) return null
	const steps = Object.keys(dice).map(Number).filter((n) => n <= level).sort((a, b) => b - a)
	return steps.length ? dice[String(steps[0])] : null
}

/** The move modifier: the best of the move's power attributes. */
export function moveModifier(move: MoveData, pokemon: Pick<OwnedPokemon, "attributes">): number {
	const powers = (Array.isArray(move.power) ? move.power : [move.power])
		.filter((p): p is Attribute => ATTRIBUTES.includes(p as Attribute))
	if (!powers.length) return 0
	return Math.max(...powers.map((p) => modifier(pokemon.attributes[p])))
}

export function moveSummary(move: MoveData, pokemon: OwnedPokemon) {
	const mod = moveModifier(move, pokemon)
	const prof = proficiencyBonus(pokemon.level)
	const dice = damageDiceAtLevel(move, pokemon.level)
	return {
		toHit: move.attack ? mod + prof : null,
		saveDc: move.save ? 8 + mod + prof : null,
		saveAttribute: move.save?.attribute?.join("/") ?? null,
		damage: dice ? `${dice}${move.damage?.modifier === "MOVE" ? (mod >= 0 ? ` + ${mod}` : ` - ${-mod}`) : ""}` : null,
		ppLeft: (move.pp ?? 0) - (pokemon.moves.find((m) => m.moveId === move.id)?.ppUsed ?? 0),
	}
}

/** Poke5e catch DC (same as CatchDc.calculate). */
export function catchDc(p: Pick<OwnedPokemon, "level" | "hp">, sr: number, edition: "2018" | "2024"): number {
	const base = 10 + p.level + Math.floor(sr)
	const ratio = p.hp.current / p.hp.max
	const adj = edition === "2024"
		? -5 * (+(ratio < 0.5) + +(ratio < 0.1))
		: Math.floor(p.hp.current / 10)
	return base + adj
}

/** A caught Pokémon goes to the party if there is room, otherwise the first PC box with room (new box if full). */
export function addCaughtPokemon(trainer: Trainer, pokemon: OwnedPokemon, settings: CampaignSettings): { trainer: Trainer, placedIn: "party" | string } {
	const t: Trainer = structuredClone(trainer)
	t.pokemon[pokemon.id] = pokemon
	if (!t.pokedex.caught.includes(pokemon.speciesId)) t.pokedex.caught.push(pokemon.speciesId)
	if (!t.pokedex.seen.includes(pokemon.speciesId)) t.pokedex.seen.push(pokemon.speciesId)
	if (t.party.length < settings.partySize) {
		t.party.push(pokemon.id)
		return { trainer: t, placedIn: "party" }
	}
	let box = t.boxes.find((b) => b.pokemon.length < settings.boxSize)
	if (!box) {
		box = { name: `Box ${t.boxes.length + 1}`, pokemon: [] }
		t.boxes.push(box)
	}
	box.pokemon.push(pokemon.id)
	return { trainer: t, placedIn: box.name }
}

export type Location = { area: "party" } | { area: "box", box: number }

/** Moves a Pokémon to the party or a box at an index. Refuses to empty the party or overfill it. */
export function movePokemon(trainer: Trainer, pokemonId: string, to: Location, index: number | null, settings: CampaignSettings): Trainer {
	const t: Trainer = structuredClone(trainer)
	const inParty = t.party.includes(pokemonId)
	if (inParty && to.area === "box" && t.party.length <= 1) throw new Error("Your party needs at least one Pokémon.")
	if (!inParty && to.area === "party" && t.party.length >= settings.partySize) throw new Error(`Your party is full (${settings.partySize}).`)
	if (to.area === "box" && !t.boxes[to.box]) throw new Error("No such box.")
	if (to.area === "box" && !t.boxes[to.box].pokemon.includes(pokemonId) && t.boxes[to.box].pokemon.length >= settings.boxSize) throw new Error("That box is full.")
	t.party = t.party.filter((id) => id !== pokemonId)
	for (const b of t.boxes) b.pokemon = b.pokemon.filter((id) => id !== pokemonId)
	const target = to.area === "party" ? t.party : t.boxes[to.box].pokemon
	target.splice(index == null ? target.length : Math.max(0, Math.min(index, target.length)), 0, pokemonId)
	return t
}

export function heal(p: OwnedPokemon): OwnedPokemon {
	return { ...p, hp: { ...p.hp, current: p.hp.max }, status: [], moves: p.moves.map((m) => ({ ...m, ppUsed: 0 })) }
}

export function applyDamage(p: OwnedPokemon, amount: number): OwnedPokemon {
	return { ...p, hp: { ...p.hp, current: Math.max(0, Math.min(p.hp.max, p.hp.current - amount)) } }
}
