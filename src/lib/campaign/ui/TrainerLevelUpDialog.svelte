<script lang="ts">
	// Guided trainer level-up (Poke5e 2024 trainer class), opened from "Level up!" once the trainer qualifies
	// (or the DM's milestone switch is on). HP: roll the d6 at the table (or take the average) + CON.
	// Ability Score Improvement at 4/8/12/16: 2 points (max 20) or a feat. Path at 2, specializations at 7 and 18.
	import { game } from "../store.svelte"
	import { TRAINER_LEVELS_2024 } from "../levelup"
	import { ATTRIBUTES, modifier } from "../rules"
	import { readSheet, specializationSlots, TRAINER_HIT_DIE, type TrainerSheet } from "../trainerSheet"
	import type { Attribute } from "../types"

	let { onclose, ondone }: { onclose: () => void, ondone: (msg: string) => void } = $props()
	let dialog: HTMLDialogElement
	const level = game.trainer?.level ?? 1
	const next = level + 1
	const row = TRAINER_LEVELS_2024.find((r) => r.level === next)
	// a plain copy: the live trainer data is a reactive proxy, which structuredClone cannot copy (the dialog crashed on open)
	const start = readSheet($state.snapshot(game.trainerRow?.sheet))
	const asi = [4, 8, 12, 16].includes(next)

	let sheet = $state<TrainerSheet>(structuredClone(start))
	let rollMode = $state<"average" | "roll">("average")
	let roll = $state<number | null>(null)
	let feat = $state("")
	let busy = $state(false)
	let error = $state<string | null>(null)

	let spent = $derived(ATTRIBUTES.reduce((n, a) => n + (sheet.attributes[a] - start.attributes[a]), 0))
	let pointsLeft = $derived(asi && !feat.trim() ? 2 - spent : 0)
	let conNew = $derived(modifier(sheet.attributes.con))
	let retro = $derived(Math.max(0, conNew - modifier(start.attributes.con)) * level)
	let hpGain = $derived(Math.max(1, (rollMode === "roll" ? (roll ?? 0) : 4) + conNew) + retro)

	const bump = (a: Attribute, d: 1 | -1) => {
		const v = sheet.attributes[a] + d
		if (v < start.attributes[a] || v > 20 || (d > 0 && pointsLeft <= 0)) return
		sheet.attributes = { ...sheet.attributes, [a]: v }
	}
	const confirm = async () => {
		if (rollMode === "roll" && (roll == null || roll < 1 || roll > 6)) return error = "Enter your d6 roll (1–6)."
		busy = true
		const r = await game.levelUpTrainer()
		if (r) { busy = false; return error = r }
		const final: TrainerSheet = { ...$state.snapshot(sheet), hpMax: start.hpMax + hpGain, feats: feat.trim() ? [...sheet.feats, feat.trim()] : sheet.feats }
		const hp = (game.trainerRow?.hp_current ?? start.hpMax) + hpGain
		error = await game.saveTrainerSheet(final, Math.min(hp, final.hpMax))
		busy = false
		if (!error) {
			ondone(`Reached trainer level ${next}! +${hpGain} HP${row ? `. New: ${row.features.join(", ")}` : ""}.`)
			dialog.close()
		}
	}
	$effect(() => { dialog?.showModal() })
</script>

<dialog bind:this={dialog} class="tl" onclose={onclose} aria-label="Trainer level up">
	<header>
		<h2 class="px">{game.trainer?.name}</h2>
		<p class="px lv">Trainer Lv {level} ▶ <b>Lv {next}</b></p>
		<button class="btn ghost close" onclick={() => dialog.close()} aria-label="Close">✕</button>
	</header>
	<div class="body scroll">
		{#if row}
			<section>
				<h3 class="px">New at level {next}</h3>
				<p class="chips">{#each row.features as f (f)}<span class="chip">{f}</span>{/each}</p>
				<p class="muted">Pokéslots {row.pokeslots} · Max SR {row.maxSr}</p>
				{#if next === 2}<p class="note">Choose your <b>Trainer Path</b> on your trainer sheet.</p>{/if}
				{#if specializationSlots(next) > specializationSlots(level)}<p class="note">Pick another <b>Specialization</b> on your trainer sheet.</p>{/if}
			</section>
		{/if}

		<section>
			<h3 class="px">Hit points</h3>
			<div class="opts">
				<label class="opt" class:on={rollMode === "average"}><input type="radio" bind:group={rollMode} value="average" /> Average (4)</label>
				<label class="opt" class:on={rollMode === "roll"}><input type="radio" bind:group={rollMode} value="roll" /> I rolled my {TRAINER_HIT_DIE}:
					<input type="number" min="1" max="6" bind:value={roll} disabled={rollMode !== "roll"} aria-label="d6 roll" /></label>
			</div>
			<p class="muted">+{hpGain} HP ({rollMode === "roll" ? roll ?? "?" : 4} + CON {conNew}{retro ? ` + ${retro} retroactive CON` : ""}) → <b>{start.hpMax + hpGain} max HP</b></p>
		</section>

		{#if asi}
			<section>
				<h3 class="px">Ability Score Improvement <span class="left">{pointsLeft} left</span></h3>
				<div class="attrs">
					{#each ATTRIBUTES as a (a)}
						<div class="attr" class:up={sheet.attributes[a] > start.attributes[a]}>
							<span class="px">{a}</span><b>{sheet.attributes[a]}</b>
							<div class="pm">
								<button class="btn ghost tiny" onclick={() => bump(a, -1)} disabled={sheet.attributes[a] <= start.attributes[a]}>−</button>
								<button class="btn ghost tiny" onclick={() => bump(a, 1)} disabled={pointsLeft <= 0 || sheet.attributes[a] >= 20}>+</button>
							</div>
						</div>
					{/each}
				</div>
				<label class="featrow">…or take a feat instead <input bind:value={feat} placeholder="Feat name" disabled={spent > 0} /></label>
			</section>
		{/if}
		{#if error}<p class="err">{error}</p>{/if}
	</div>
	<footer>
		<button class="btn ghost" onclick={() => dialog.close()}>Not now</button>
		<button class="btn red" disabled={busy || (asi && pointsLeft > 0 && !feat.trim())} onclick={confirm}>Level up!</button>
	</footer>
</dialog>

<style>
	.tl { width: min(520px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0; color: var(--g-text); background: var(--g-panel); border: 2px solid var(--g-edge); box-shadow: 0 0 0 2px var(--g-gold), 0 12px 40px rgb(0 0 0 / 0.6); border-radius: 8px; flex-direction: column; }
	.tl[open] { display: flex; }
	.tl::backdrop { background: rgb(5 6 12 / 0.75); }
	header { position: relative; padding: 12px; background: linear-gradient(135deg, #3b2f12, var(--g-panel-2)); border-bottom: 2px solid var(--g-edge); }
	h2 { font-size: 12px; margin: 0; }
	.lv { font-size: 9px; color: var(--g-muted); margin: 6px 0 0; }
	.lv b { color: var(--g-gold); }
	.close { position: absolute; top: 10px; right: 10px; min-width: 36px; min-height: 36px; }
	.body { padding: 12px; display: flex; flex-direction: column; gap: 14px; overflow-y: auto; }
	section { display: flex; flex-direction: column; gap: 6px; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0; display: flex; justify-content: space-between; }
	.left { color: var(--g-gold); }
	.chips { margin: 0; display: flex; flex-wrap: wrap; gap: 4px; }
	.chips .chip { background: #c99419; font-size: 8px; }
	.muted { margin: 0; color: var(--g-muted); font-size: 14px; }
	.note { margin: 0; padding: 6px 10px; background: var(--g-panel-3); border-radius: 4px; font-size: 14px; }
	.opts { display: flex; flex-wrap: wrap; gap: 6px; }
	.opt { display: flex; align-items: center; gap: 6px; padding: 8px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; cursor: pointer; }
	.opt.on { box-shadow: 0 0 0 2px var(--g-gold); }
	.opt input[type="number"] { width: 60px; min-height: 30px; }
	.attrs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
	@media (max-width: 460px) { .attrs { grid-template-columns: repeat(3, 1fr); } }
	.attr { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px 2px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.attr.up { box-shadow: 0 0 0 2px var(--g-mint); }
	.attr span { font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.attr b { font-size: 18px; }
	.pm { display: flex; gap: 4px; }
	.tiny { min-height: 28px; min-width: 28px; padding: 2px; font-size: 12px; }
	.featrow { display: flex; flex-direction: column; gap: 4px; color: var(--g-muted); font-size: 13px; }
	.err { margin: 0; padding: 6px 10px; background: var(--g-red-dark); border-radius: 4px; }
	footer { display: flex; gap: 8px; padding: 12px; border-top: 2px solid var(--g-edge); }
	footer .btn:last-child { flex: 1; }
</style>
