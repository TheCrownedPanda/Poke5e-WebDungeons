// Trainer stat sheet stored in campaign_trainers.sheet (Poke5e 2024 trainer class).
// Hit die d6 (Poke5e 2024 trainers), proficiency by level, Pokéslots/max SR from the 2024 trainer table.
import type { Attribute, Attributes } from "./types"
import { modifier, proficiencyBonus } from "./rules"

export const SKILLS: { id: string, name: string, attr: Attribute }[] = [
	{ id: "acrobatics", name: "Acrobatics", attr: "dex" },
	{ id: "animal-handling", name: "Animal Handling", attr: "wis" },
	{ id: "arcana", name: "Arcana", attr: "int" },
	{ id: "athletics", name: "Athletics", attr: "str" },
	{ id: "deception", name: "Deception", attr: "cha" },
	{ id: "history", name: "History", attr: "int" },
	{ id: "insight", name: "Insight", attr: "wis" },
	{ id: "intimidation", name: "Intimidation", attr: "cha" },
	{ id: "investigation", name: "Investigation", attr: "int" },
	{ id: "medicine", name: "Medicine", attr: "wis" },
	{ id: "nature", name: "Nature", attr: "int" },
	{ id: "perception", name: "Perception", attr: "wis" },
	{ id: "performance", name: "Performance", attr: "cha" },
	{ id: "persuasion", name: "Persuasion", attr: "cha" },
	{ id: "religion", name: "Religion", attr: "int" },
	{ id: "sleight-of-hand", name: "Sleight of Hand", attr: "dex" },
	{ id: "stealth", name: "Stealth", attr: "dex" },
	{ id: "survival", name: "Survival", attr: "wis" },
]

export type TrainerSheet = {
	attributes: Attributes,
	hpMax: number,
	ac: number,
	speed: number,
	saves: Attribute[],
	/** 1 = proficient, 2 = expertise */
	skills: Record<string, 1 | 2>,
	path: string,
	/** Pokémon types of the chosen specializations (Poke5e SpecializationList keys) */
	specializations: string[],
	origin: string,
	background: string,
	feats: string[],
	gender: string,
	age: string,
	description: string,
	notes: string,
	/** trainer icon: a sprite id from static/assets/trainers (Pokémon Showdown trainer sprites) */
	avatar: string,
	/** Gym badges and other awards. Only the DM can change these (the server keeps them on player saves). */
	badges: Badge[],
}

export type Badge = { name: string, type?: string, earned?: string }

/** Badge names offered as suggestions (the DM can type any name). Type = the gym's specialty, for the emblem colour. */
export const KNOWN_BADGES: Badge[] = [
	...[["Boulder", "rock"], ["Cascade", "water"], ["Thunder", "electric"], ["Rainbow", "grass"], ["Soul", "poison"], ["Marsh", "psychic"], ["Volcano", "fire"], ["Earth", "ground"]],
	...[["Zephyr", "flying"], ["Hive", "bug"], ["Plain", "normal"], ["Fog", "ghost"], ["Storm", "fighting"], ["Mineral", "steel"], ["Glacier", "ice"], ["Rising", "dragon"]],
	...[["Stone", "rock"], ["Knuckle", "fighting"], ["Dynamo", "electric"], ["Heat", "fire"], ["Balance", "normal"], ["Feather", "flying"], ["Mind", "psychic"], ["Rain", "water"]],
	...[["Coal", "rock"], ["Forest", "grass"], ["Cobble", "fighting"], ["Fen", "water"], ["Relic", "ghost"], ["Mine", "steel"], ["Icicle", "ice"], ["Beacon", "electric"]],
].map(([name, type]) => ({ name: `${name} Badge`, type }))

export const DEFAULT_SHEET: TrainerSheet = {
	attributes: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
	hpMax: 6, ac: 10, speed: 30, saves: [], skills: {}, path: "", specializations: [], origin: "", background: "",
	feats: [], gender: "", age: "", description: "", notes: "", avatar: "", badges: [],
}

export const TRAINER_HIT_DIE = "d6"

export const trainerIcon = (sheet: unknown): string | null => {
	const a = (sheet as { avatar?: string } | null)?.avatar
	return a ? `/assets/trainers/${a}.png` : null
}

export function readSheet(raw: unknown): TrainerSheet {
	const s = (raw && typeof raw === "object" ? raw : {}) as Partial<TrainerSheet>
	return { ...DEFAULT_SHEET, ...s, attributes: { ...DEFAULT_SHEET.attributes, ...(s.attributes ?? {}) } }
}

export function skillBonus(sheet: TrainerSheet, level: number, skill: string): number {
	const s = SKILLS.find((x) => x.id === skill)
	if (!s) return 0
	return modifier(sheet.attributes[s.attr]) + (sheet.skills[skill] ?? 0) * proficiencyBonus(level)
}

export function saveBonus(sheet: TrainerSheet, level: number, attr: Attribute): number {
	return modifier(sheet.attributes[attr]) + (sheet.saves.includes(attr) ? proficiencyBonus(level) : 0)
}

/** Specializations granted by the 2024 trainer table at levels 1, 7 and 18. */
export const specializationSlots = (level: number) => 1 + (level >= 7 ? 1 : 0) + (level >= 18 ? 1 : 0)
