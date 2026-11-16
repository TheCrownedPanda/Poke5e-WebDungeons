// Automatic dice for Explore battles (no DM, no table dice): Poke5e 2024 move resolution and a simple opponent.
// Attack moves: d20 + MOVE + proficiency against the target's AC (natural 20 = critical: damage dice doubled,
// natural 1 = miss); "make three attacks" moves roll each attack. Save moves: the target rolls d20 + the save's
// attribute modifier against 8 + MOVE + proficiency; failing takes the damage, succeeding takes half when the move
// says so. Damage = dice + MOVE (when the move says "+ MOVE") + STAB (proficiency bonus, once per move, when the
// move's type is one of the user's types), then type effectiveness (×2 / ×½ / ×0), then recoil from the move's text.
import { defensiveMultipliers } from "@auroratide/pokemon-types"
import type { MoveData } from "../gameData"
import type { Attributes } from "../types"
import { damageDiceAtLevel, modifier, moveModifier, proficiencyBonus, type Rng } from "../rules"
import { effectiveDamage, recoilDamage, recoilFraction, typeMultiplier } from "../battle.svelte"

export type Fighter = { level: number, attributes: Attributes, types: string[], ac: number }
export type MoveResult = {
	hit: boolean, damage: number, mult: number, recoil: number, crit: boolean,
	/** what happened, for the battle log ("rolled 17: hit!") */
	text: string,
}

export const d = (sides: number, rng: Rng) => 1 + Math.floor(rng() * sides)

/** Rolls "2d6", "1d10+3", "4" … (crit doubles the dice, not the flat part). */
export function rollExpr(expr: string, rng: Rng, crit = false): number {
	let total = 0
	for (const part of expr.replace(/\s+/g, "").split(/(?=[+-])/)) {
		const m = part.match(/^([+-]?)(\d*)d(\d+)$/i)
		if (m) {
			const sign = m[1] === "-" ? -1 : 1
			const n = (Number(m[2]) || 1) * (crit ? 2 : 1)
			for (let i = 0; i < n; i++) total += sign * d(Number(m[3]), rng)
		} else if (/^[+-]?\d+$/.test(part)) total += Number(part)
	}
	return total
}

const WORD_NUM: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 }
/** "Make three ranged attacks" → 3 */
export function attackCount(mv: MoveData): number {
	const m = mv.description.join(" ").match(/make (two|three|four|five) (?:\w+ )?attacks/i)
	return m ? WORD_NUM[m[1].toLowerCase()] : 1
}
export const halfOnSave = (mv: MoveData) => /half as much|half damage|half the damage/i.test(mv.description.join(" "))

export function typeMult(mv: MoveData, targetTypes: string[]): number {
	if (!mv.damage || !targetTypes.length || mv.type === "typeless") return 1
	const table = defensiveMultipliers(targetTypes as Parameters<typeof defensiveMultipliers>[0])
	return typeMultiplier(table[mv.type as keyof typeof table])
}

/** Struggle-like fallback when a Pokémon has no move with PP left: 2 + MOVE typeless. */
export const STRUGGLE: MoveData = {
	id: "struggle", name: "Struggle", type: "typeless", power: ["str", "dex"], pp: 0, time: "1 action", range: "melee", duration: "instantaneous",
	description: ["Make a melee attack roll, doing damage equal to 2 + MOVE typeless damage on a hit."], damage: { dice: { 1: "2" }, modifier: "MOVE" }, attack: { scope: "melee" },
}

/** Resolves one use of a move against one target, rolling every die. */
export function resolveMove(mv: MoveData, user: Fighter, target: Fighter, rng: Rng = Math.random): MoveResult {
	const mod = moveModifier(mv, { attributes: user.attributes })
	const prof = proficiencyBonus(user.level)
	const dice = damageDiceAtLevel(mv, user.level)
	const stab = mv.damage && user.types.includes(mv.type) ? prof : 0
	const flat = (mv.damage?.modifier === "MOVE" ? Math.max(0, mod) : 0)
	const mult = typeMult(mv, target.types)
	const finish = (rolled: number, hit: boolean, crit: boolean, text: string): MoveResult => {
		const damage = effectiveDamage(rolled, mult)
		return { hit, damage, mult, crit, recoil: recoilDamage(damage, recoilFraction(mv.description)), text }
	}
	if (mv.attack) {
		let rolled = 0, hits = 0, crit = false
		const rolls: string[] = []
		const n = attackCount(mv)
		for (let i = 0; i < n; i++) {
			const r = d(20, rng)
			const hit = r === 20 || (r !== 1 && r + mod + prof >= target.ac)
			rolls.push(r === 20 ? "20 critical!" : r === 1 ? "1 miss" : `${r + mod + prof} ${hit ? "hit" : "miss"}`)
			if (!hit) continue
			crit ||= r === 20
			rolled += dice ? rollExpr(dice, rng, r === 20) : 0
			if (hits === 0) rolled += flat + stab
			hits++
		}
		return finish(dice ? rolled : 0, hits > 0, crit, `(rolled ${rolls.join(", ")})`)
	}
	if (mv.save) {
		const dc = 8 + mod + prof
		const attr = (mv.save.attribute?.[0] ?? "con") as keyof Attributes
		const r = d(20, rng) + modifier(target.attributes[attr] ?? 10)
		const saved = r >= dc
		const full = dice ? rollExpr(dice, rng) + flat + stab : 0
		const rolled = saved ? (halfOnSave(mv) ? Math.floor(full / 2) : 0) : full
		return finish(rolled, !saved, false, `(${attr.toUpperCase()} save ${r}: ${saved ? "saved" : "failed"})`)
	}
	// no roll needed (self moves, effects that just happen)
	return finish(dice ? rollExpr(dice, rng) + flat + stab : 0, true, false, "")
}

export type FoeChoice = { moveId: string | null, move: MoveData, targetId: string }

/**
 * The opponent's pick: among its moves with PP left (Struggle if none), the best expected damage against each
 * target, with a little randomness; it leans on hurt targets. Status moves get used now and then.
 */
export function chooseFoeAction(
	moves: { moveId: string, ppUsed: number }[], lookup: (id: string) => MoveData | undefined, user: Fighter,
	targets: { id: string, hp: number, maxHp: number, fighter: Fighter }[], rng: Rng = Math.random,
): FoeChoice | null {
	const alive = targets.filter((t) => t.hp > 0)
	if (!alive.length) return null
	const usable = moves.flatMap((km) => { const mv = lookup(km.moveId); return mv && km.ppUsed < mv.pp ? [{ id: km.moveId, mv }] : [] })
	const options: { id: string | null, mv: MoveData }[] = usable.length ? usable : [{ id: null, mv: STRUGGLE }]
	let best: FoeChoice | null = null, bestScore = -Infinity
	for (const t of alive) {
		for (const o of options) {
			const dice = damageDiceAtLevel(o.mv, user.level)
			const avg = dice ? rollExpr(dice, () => 0.5) : 0 // every die at its middle face
			const exp = (avg + (o.mv.damage ? Math.max(0, moveModifier(o.mv, { attributes: user.attributes })) : 0)) * typeMult(o.mv, t.fighter.types) * attackCount(o.mv)
			const score = (o.mv.damage ? exp : 1.5) * (1 + (1 - t.hp / Math.max(1, t.maxHp)) * 0.5) + rng() * 4
			if (score > bestScore) { bestScore = score; best = { moveId: o.id, move: o.mv, targetId: t.id } }
		}
	}
	return best
}

/** Capture roll for Explore (no table dice): d20 + the trainer's proficiency bonus. The server applies the ball. */
export const captureRoll = (trainerLevel: number, rng: Rng = Math.random) => d(20, rng) + proficiencyBonus(trainerLevel)
