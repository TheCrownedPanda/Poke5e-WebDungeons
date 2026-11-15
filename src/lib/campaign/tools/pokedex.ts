/**
 * Pokédex helpers. Ported from TheCrownedPanda/Pokemon5e-Tools-Module scripts/pokedex-logic.js
 * (ISC License, Copyright (c) 2026 TheCrownedPanda), adapted to this app's data:
 * a trainer's Pokédex is { seen: speciesId[], caught: speciesId[], shiny?: speciesId[] } on campaign_trainers.
 */
import type { SpeciesData } from "../gameData"
import type { EvolutionData } from "../levelup"
import { FAKEMON_IDS } from "./generator"

/** Rarity is derived from a species' SR (Species Rating). Same bands as the module. */
export const RARITY_BANDS = [
	{ max: 0.25, label: "very common" },
	{ max: 1, label: "common" },
	{ max: 3, label: "uncommon" },
	{ max: 6, label: "rare" },
	{ max: 9, label: "very rare" },
	{ max: 12, label: "extremely rare" },
	{ max: Infinity, label: "mythically rare" },
]

export const rarityOf = (sr: number) => RARITY_BANDS.find((band) => sr <= band.max)!.label

const joinList = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`)

/** "Seen in Forest and Industrial habitats and considered common." */
export function seenLine(species: Pick<SpeciesData, "sr" | "habitat">, biomeNames: Record<string, string> = {}): string {
	const biomes = (species.habitat?.biomes ?? []).map((id) => biomeNames[id] ?? id)
	if (!biomes.length) return `Its natural habitat is unknown, but it is considered ${rarityOf(species.sr)}.`
	return `Seen in ${joinList(biomes)} habitats and considered ${rarityOf(species.sr)}.`
}

export type Dex = { seen: string[], caught: string[], shiny?: string[] }
export type DexStatus = "caught" | "seen" | "unseen"

export function statusOf(dex: Dex | undefined, id: string): DexStatus {
	if (dex?.caught?.includes(id)) return "caught"
	if (dex?.seen?.includes(id)) return "seen"
	return "unseen"
}

export function counts(dex: Dex | undefined) {
	const caught = dex?.caught ?? []
	const seen = new Set([...(dex?.seen ?? []), ...caught])
	return { seen: seen.size, caught: caught.length }
}

/** Number label as the module shows it: 3-digit Pokédex number, Fakémon F01, F02… */
export function dexLabel(s: SpeciesData): string {
	const f = FAKEMON_IDS.indexOf(s.id)
	if (f >= 0) return `F${String(f + 1).padStart(2, "0")}`
	if (s.custom) return `C${String(s.number - 10000).padStart(2, "0")}`
	return String(s.number).padStart(3, "0")
}

/** Sets one species' status on a Pokédex (DM "Set status": Not seen / Seen / Caught). */
export function setStatus(dex: Dex, id: string, status: DexStatus): Dex {
	const seen = dex.seen.filter((x) => x !== id)
	const caught = dex.caught.filter((x) => x !== id)
	if (status !== "unseen") seen.push(id)
	if (status === "caught") caught.push(id)
	return { ...dex, seen, caught, shiny: status === "unseen" ? (dex.shiny ?? []).filter((x) => x !== id) : dex.shiny }
}

/** DM "Register owned": every species the trainer owns becomes seen and caught (shiny if an owned one is). */
export function registerOwned(dex: Dex, owned: { speciesId: string, shiny: boolean }[]): Dex {
	const ids = owned.map((p) => p.speciesId)
	return {
		...dex,
		seen: [...new Set([...dex.seen, ...ids])],
		caught: [...new Set([...dex.caught, ...ids])],
		shiny: [...new Set([...(dex.shiny ?? []), ...owned.filter((p) => p.shiny).map((p) => p.speciesId)])],
	}
}

const MOD = (score: number) => { const m = Math.floor((score - 10) / 2); return m >= 0 ? `+${m}` : String(m) }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const SR_LABEL: Record<number, string> = { 0.125: "⅛", 0.25: "¼", 0.5: "½" }

function conditionText(e: EvolutionData): string {
	return e.conditions.map((c) => c.type === "level" ? `level ${c.value}` : c.type === "item" ? String(c.value) : `${c.type}: ${c.value}`).join(", ")
}

/** Everything the "caught" view shows (module fullInfo). */
export function fullInfo(s: SpeciesData & { eggGroup?: string[], gender?: string, skills?: string[], savingThrows?: string[], senses?: { type: string, value: number }[] },
	lookup: { abilities: (id: string) => { name: string, description: string } | undefined, moves: (id: string) => string, species: (id: string) => string, evolutions: EvolutionData[] }) {
	const moveGroups = Object.entries(s.moves ?? {}).map(([key, ids]) => ({
		label: ({ start: "Starting", tm: "TMs", egg: "Egg moves" } as Record<string, string>)[key] ?? key.replace("level", "Level "),
		ids: key === "tm" ? [] : (ids as string[]),
		names: key === "tm" ? (ids as number[]).map((n) => `TM ${String(n).padStart(2, "0")}`) : (ids as string[]).map((id) => lookup.moves(id)),
	}))
	return {
		size: cap(s.size ?? "varies"),
		sr: SR_LABEL[s.sr] ?? String(s.sr),
		minLevel: s.minLevel,
		ac: s.ac,
		hp: `${s.hp} (${s.hitDice})`,
		speeds: (s.speed ?? []).map((x) => `${cap(x.type)} ${x.value} ft.`).join(", ") || "None",
		scores: Object.entries(s.attributes ?? {}).map(([k, v]) => ({ key: k.toUpperCase(), value: v, mod: MOD(v) })),
		skills: (s.skills ?? []).map(cap).join(", ") || "None",
		saves: (s.savingThrows ?? []).map((x) => x.toUpperCase()).join(", ") || "None",
		senses: (s.senses ?? []).map((x) => `${cap(x.type)} ${x.value} ft.`).join(", ") || "None",
		abilities: (s.abilities ?? []).map((a) => ({ id: a.id, name: lookup.abilities(a.id)?.name ?? a.id, description: lookup.abilities(a.id)?.description ?? "", hidden: a.hidden })),
		moveGroups,
		eggGroups: (s.eggGroup ?? []).map(cap).join(", ") || "None",
		gender: s.gender ? `${s.gender} (female : male)` : "Unknown",
		native: s.habitat?.nativeRegion ?? "Unknown",
		regions: (s.habitat?.regions ?? []).join(", ") || "Unknown",
		evolvesFrom: lookup.evolutions.filter((e) => e.to === s.id).map((e) => ({ id: e.from, text: lookup.species(e.from) })),
		evolvesInto: lookup.evolutions.filter((e) => e.from === s.id).map((e) => ({ id: e.to, text: `${lookup.species(e.to)} (${conditionText(e)})` })),
	}
}

/** DM "Force register": these species become seen (or seen + caught). Never downgrades a caught entry. */
export function forceRegister(dex: Dex, ids: string[], level: "seen" | "caught"): Dex {
	return {
		...dex,
		seen: [...new Set([...dex.seen, ...ids])],
		caught: level === "caught" ? [...new Set([...dex.caught, ...ids])] : dex.caught,
	}
}

/** DM "Share": everything any of these Pokédexes has seen/caught (shiny marks too). */
export function mergeDexes(dexes: Dex[]): Dex {
	return {
		seen: [...new Set(dexes.flatMap((d) => [...d.seen, ...d.caught]))],
		caught: [...new Set(dexes.flatMap((d) => d.caught))],
		shiny: [...new Set(dexes.flatMap((d) => d.shiny ?? []))],
	}
}
