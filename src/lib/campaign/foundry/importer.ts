// Maps a Foundry export ({ users, actors }, from the macro or scripts/foundry-import/extract-world.mjs) onto this app.
// dnd5e 5.x/6.x actors from the MissingGlitch Pokémon 5e module:
//   * trainer = actor type "character" (class item "Trainer '24"/"Trainer '18", subclass = trainer path, race = origin)
//   * Pokémon = actor type "npc" with a class item "<Species> Level" (levels = Pokémon level)
//   * ownership: actor.ownership[userId] >= 3 (OWNER) → that player's (exported as actor.ownedBy)
// Species, moves, abilities and items are matched by name against the app's data; anything unmatched is listed,
// never dropped silently. Pure: no database access (the DM previews before anything is written).
import type { SpeciesData, ItemData, MoveData } from "../gameData"
import { maxHpAtLevel } from "../rules"
import type { Attributes, KnownMove } from "../types"
import { DEFAULT_SHEET, type TrainerSheet } from "../trainerSheet"

/* eslint-disable @typescript-eslint/no-explicit-any */
export type FoundryExport = {
	users: { id: string, name: string, character?: string | null }[],
	actors: any[],
	folders?: { id: string, name: string, folder: string | null }[],
}

export type ImportedPokemon = {
	foundryId: string,
	name: string,
	speciesId: string | null,
	nickname: string | null,
	level: number,
	hp: { current: number, max: number },
	attributes: Attributes,
	abilityId: string | null,
	moves: KnownMove[],
	shiny: boolean,
	/** Foundry has no natures: Poke5e's default base nature (StandardNatures[0], Hardy); the DM can change it. */
	nature: string,
	heldItemId: string | null,
	unmatched: string[],
	/** where it goes; the DM can change it in the preview */
	location: "party" | "box",
}

export type ImportedTrainer = {
	foundryId: string,
	name: string,
	level: number,
	exp: number,
	money: number,
	hpCurrent: number,
	sheet: TrainerSheet,
	inventory: { itemId: string, quantity: number }[],
	unmatched: string[],
}

export type ImportPlan = {
	players: { foundryUserId: string, foundryName: string, trainer: ImportedTrainer | null, pokemon: ImportedPokemon[] }[],
	unmatchedTotal: number,
}

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
	.replace(/♂/g, " m").replace(/♀/g, " f").replace(/['’.:]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const REGIONAL: Record<string, string> = { galar: "galarian", alola: "alolan", hisui: "hisuian", paldea: "paldean" }
const ITEM_ALIASES: Record<string, string> = { pokeball: "poke-ball", "poke-ball": "poke-ball", pokball: "poke-ball", "parlyz-heal": "paralyze-heal", "paralyz-heal": "paralyze-heal" }
const ATTRS = ["str", "dex", "con", "int", "wis", "cha"] as const

type Data = {
	species: Map<string, SpeciesData>,
	moves: Map<string, MoveData>,
	items: Map<string, ItemData>,
	abilities: Map<string, { id: string, name: string }>,
	origins: { id: string, name: string }[],
}

/** "Zigzagoon (Galar)" → galarian-zigzagoon, "Nidoran ♂" → nidoran-m, plus the module's own encounter flag and art path. */
export function matchSpecies(actor: any, data: Data): string | null {
	const flagged = actor.flags?.["pokemon5e-encounters"]?.encounter?.speciesId
	const candidates: string[] = []
	if (flagged) candidates.push(flagged)
	const art = String(actor.img ?? "").match(/\/([a-z0-9-]+?)(?:\/main|\/sprite)?(?:-shiny)?\.(?:png|webp|jpg)$/i)?.[1]
	if (art && art !== "main" && art !== "sprite") candidates.push(art.toLowerCase())
	const shinyPath = String(actor.img ?? "").match(/\/pokemon\/([a-z0-9-]+)\/main/)?.[1]
	if (shinyPath) candidates.push(shinyPath)
	const clsName = (actor.items ?? []).find((i: any) => i.type === "class")?.name?.replace(/\s+Level$/i, "")
	for (const raw of [actor.prototypeToken?.name, clsName, actor.name].filter(Boolean) as string[]) {
		const m = raw.match(/^(.*)\((galar|alola|hisui|paldea)\)\s*$/i)
		if (m) candidates.push(`${REGIONAL[m[2].toLowerCase()]}-${slug(m[1])}`, `${slug(m[1])}-${REGIONAL[m[2].toLowerCase()]}`)
		candidates.push(slug(raw))
	}
	for (const c of candidates) {
		if (data.species.has(c)) return c
		const regional = c.match(/^(.*)-(galar|alola|hisui|paldea)$/)
		if (regional && data.species.has(`${REGIONAL[regional[2]]}-${regional[1]}`)) return `${REGIONAL[regional[2]]}-${regional[1]}`
	}
	const byName = [...data.species.values()].find((s) => candidates.some((c) => slug(s.name) === c))
	return byName?.id ?? null
}

const findItem = (name: string, data: Data) => {
	const s = slug(name)
	const id = ITEM_ALIASES[s] ?? s
	return data.items.get(id)?.id ?? [...data.items.values()].find((i) => slug(i.name) === s)?.id ?? null
}

export function mapPokemon(actor: any, data: Data): ImportedPokemon {
	const unmatched: string[] = []
	const items: any[] = actor.items ?? []
	const speciesId = matchSpecies(actor, data)
	if (!speciesId) unmatched.push(`species "${actor.name}"`)
	const species = speciesId ? data.species.get(speciesId) : undefined
	const level = Math.max(1, Math.min(20, Number(items.find((i) => i.type === "class")?.system?.levels ?? actor.system?.details?.level ?? 1)))
	const attributes = Object.fromEntries(ATTRS.map((k) => [k, Number(actor.system?.abilities?.[k]?.value ?? 10)])) as Attributes
	const moves: KnownMove[] = []
	for (const w of items.filter((i) => i.type === "weapon")) {
		const id = slug(w.name)
		if (id === "struggle") continue // Foundry module adds Struggle to every Pokémon
		if (!data.moves.has(id)) { unmatched.push(`move "${w.name}"`); continue }
		if (moves.length >= 4) { unmatched.push(`5th move "${w.name}" (max 4)`); continue }
		const max = Number(w.system?.uses?.max ?? data.moves.get(id)?.pp ?? 0)
		const spent = Number(w.system?.uses?.spent ?? 0)
		moves.push({ moveId: id, ppUsed: Math.max(0, Math.min(max, spent)) })
	}
	let abilityId: string | null = null
	for (const f of items.filter((i) => i.type === "feat")) {
		if (/\bType$/i.test(f.name)) continue // "Fire Type" etc. are type features
		const id = slug(f.name.replace(/\s*\(hidden\)\s*$/i, ""))
		if (data.abilities.has(id) && !abilityId) abilityId = id
		else if (!data.abilities.has(id)) unmatched.push(`feature "${f.name}"`)
	}
	if (!abilityId && species) abilityId = species.abilities.find((a) => !a.hidden)?.id ?? null
	const held = items.find((i) => i.type !== "weapon" && i.type !== "feat" && i.type !== "class" && (i.system?.equipped || i.flags?.pokemon5e?.held))
	const heldItemId = held ? findItem(held.name, data) : null
	if (held && !heldItemId) unmatched.push(`held item "${held.name}"`)
	const formula = species ? maxHpAtLevel(species, level) : Number(actor.system?.attributes?.hp?.max ?? 0)
	const current = Number(actor.system?.attributes?.hp?.value ?? formula)
	const max = Math.max(current, formula, 1)
	const name = String(actor.name ?? "")
	const isSpeciesName = species && (slug(name) === slug(species.name) || matchSpecies({ ...actor, flags: {}, img: "" , items: [] }, data) === species.id)
	return {
		foundryId: actor._id, name, speciesId, nickname: isSpeciesName ? null : name, level,
		hp: { current: Math.min(current, max), max }, attributes, abilityId, moves,
		shiny: !!(actor.flags?.["pokemon5e-encounters"]?.encounter?.shiny || /shiny/i.test(String(actor.img ?? ""))),
		nature: "Hardy", heldItemId, unmatched, location: "party",
	}
}

export function mapTrainer(actor: any, data: Data): ImportedTrainer {
	const unmatched: string[] = []
	const items: any[] = actor.items ?? []
	const cls = items.find((i) => i.type === "class")
	const level = Math.max(1, Math.min(20, Number(cls?.system?.levels ?? actor.system?.details?.level ?? 1)))
	const attributes = Object.fromEntries(ATTRS.map((k) => [k, Number(actor.system?.abilities?.[k]?.value ?? 10)])) as Attributes
	const skills: Record<string, 1 | 2> = {}
	for (const [k, v] of Object.entries<any>(actor.system?.skills ?? {})) if (v?.value >= 1) skills[DND_SKILLS[k] ?? k] = v.value >= 2 ? 2 : 1
	const race = items.find((i) => i.type === "race")?.name ?? ""
	const origin = data.origins.find((o) => slug(o.name) === slug(race))?.id ?? ""
	if (race && !origin) unmatched.push(`origin "${race}"`)
	const inventory: { itemId: string, quantity: number }[] = []
	for (const it of items.filter((i) => !["class", "subclass", "race", "background", "feat"].includes(i.type))) {
		const id = findItem(it.name, data)
		if (!id) { unmatched.push(`${it.type} "${it.name}"`); continue }
		const q = Math.max(1, Number(it.system?.quantity ?? 1))
		const have = inventory.find((x) => x.itemId === id)
		if (have) have.quantity += q
		else inventory.push({ itemId: id, quantity: q })
	}
	const hp = Number(actor.system?.attributes?.hp?.value ?? 0)
	const hpMax = Number(actor.system?.attributes?.hp?.max ?? 0) || hp
	const dexMod = Math.floor((attributes.dex - 10) / 2)
	const currency = actor.system?.currency ?? {}
	const money = Math.round(Number(currency.gp ?? 0) + Number(currency.pp ?? 0) * 10 + Number(currency.ep ?? 0) / 2 + Number(currency.sp ?? 0) / 10 + Number(currency.cp ?? 0) / 100)
	const bio = String(actor.system?.details?.biography?.value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
	const sheet: TrainerSheet = {
		...DEFAULT_SHEET,
		attributes,
		hpMax,
		ac: Number(actor.system?.attributes?.ac?.flat ?? actor.system?.attributes?.ac?.value ?? 0) || 10 + dexMod,
		speed: Number(actor.system?.attributes?.movement?.walk ?? 30) || 30,
		saves: ATTRS.filter((k) => actor.system?.abilities?.[k]?.proficient),
		skills,
		path: items.find((i) => i.type === "subclass")?.name ?? "",
		origin,
		background: items.find((i) => i.type === "background")?.name ?? "",
		feats: items.filter((i) => i.type === "feat" && !/^Trainer Path$/i.test(i.name)).map((i) => i.name),
		gender: String(actor.system?.details?.gender ?? ""),
		age: String(actor.system?.details?.age ?? ""),
		description: bio,
	}
	return {
		foundryId: actor._id, name: actor.name, level, exp: Number(actor.system?.details?.xp?.value ?? 0), money,
		hpCurrent: hp, sheet, inventory, unmatched,
	}
}

const DND_SKILLS: Record<string, string> = {
	acr: "acrobatics", ani: "animal-handling", arc: "arcana", ath: "athletics", dec: "deception", his: "history", ins: "insight",
	itm: "intimidation", inv: "investigation", med: "medicine", nat: "nature", prc: "perception", prf: "performance",
	per: "persuasion", rel: "religion", slt: "sleight-of-hand", ste: "stealth", sur: "survival",
}

/**
 * Builds the full plan: one entry per Foundry player with their trainer and Pokémon.
 * Owner request: the trainer is named after the Foundry folder their tokens were in, and Pokémon kept in a folder
 * named "PC" (or "Box …") go to the PC; the rest go to the party (first six; any overflow to the PC).
 */
export function planImport(exp: FoundryExport, data: Data, partySize = 6): ImportPlan {
	const folderName = (id: string | null | undefined) => exp.folders?.find((f) => f.id === id)?.name ?? null
	const inPc = (a: any) => /^(pc|box\b.*|pc box.*)$/i.test(folderName(a.folder)?.trim() ?? "")
	const players = exp.users.map((u) => {
		const owned = exp.actors.filter((a) => (a.ownedBy ?? []).includes(u.id))
		const trainers = owned.filter((a) => a.type === "character")
		const main = trainers.find((t) => t._id === u.character) ?? trainers[0] ?? null
		const npcs = owned.filter((a) => a.type === "npc").sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
		const ordered = [...npcs.filter((a) => !inPc(a)), ...npcs.filter(inPc)]
		let partyCount = 0
		const pokemon = ordered.map((a) => {
			const p = mapPokemon(a, data)
			p.location = !inPc(a) && partyCount < partySize ? "party" : "box"
			if (p.location === "party") partyCount++
			return p
		})
		const trainer = main ? mapTrainer(main, data) : null
		const folder = main ? folderName(main.folder) : null
		if (trainer && folder && !/^(pc|trainers?|players?)$/i.test(folder)) trainer.name = folder
		return { foundryUserId: u.id, foundryName: u.name, trainer, pokemon }
	}).filter((p) => p.trainer || p.pokemon.length)
	const unmatchedTotal = players.reduce((n, p) => n + (p.trainer?.unmatched.length ?? 0) + p.pokemon.reduce((m, x) => m + x.unmatched.length, 0), 0)
	return { players, unmatchedTotal }
}
