<script lang="ts">
	// End of battle: the app proposes awards, the DM edits and confirms.
	// Poke5e 2024: defeating a Pokémon awards 200 × level × SR; catching one awards 1/5 of that; only Pokémon that took
	// part get XP, split as the DM sees fit (proposed: evenly). Trainer battles: prize money split between the players.
	import { battle } from "../battle.svelte"
	import { game } from "../store.svelte"
	import { campaignDb as db } from "../supabase"
	import { spriteOf } from "../gameData"
	import { experienceAwarded } from "../tools/generator"

	let { onclose }: { onclose: () => void } = $props()
	let dialog: HTMLDialogElement
	type Row = { trainerId: string, trainerName: string, money: number, pokemon: { id: string, name: string, speciesId: string, exp: number }[] }
	let rows = $state<Row[]>([])
	let totalXp = $state(0)
	let breakdown = $state<string[]>([])
	let busy = $state(false)
	let error = $state<string | null>(null)

	$effect(() => { dialog?.showModal() })
	$effect(() => { void propose() })

	async function propose() {
		const v = battle.view
		if (!v) return
		const e = v.encounter
		const { data: enemyRows } = await db.from("campaign_pokemon").select("id, species_id, level, nickname").in("id", [...e.defeated, ...e.caught.map((c) => c.pokemonId)])
		let xp = 0
		const lines: string[] = []
		for (const r of enemyRows ?? []) {
			const sr = game.species(r.species_id)?.sr ?? 0
			const full = experienceAwarded(r.level, sr)
			const wasCaught = e.caught.some((c) => c.pokemonId === r.id)
			const got = wasCaught ? Math.floor(full / 5) : full
			xp += got
			lines.push(`${r.nickname || game.species(r.species_id)?.name} Lv${r.level}: ${got} XP${wasCaught ? " (caught, 1/5)" : ""}`)
		}
		const fought = e.fought.length ? e.fought : Object.values(e.active).flat()
		const { data: mons } = await db.from("campaign_pokemon").select("id, species_id, nickname, trainer_id").in("id", fought)
		const players = v.allies
		const share = mons?.length ? Math.floor(xp / mons.length) : 0
		const prizeEach = players.length ? Math.floor(e.prize_money / players.length) : 0
		rows = players.map((a) => ({
			trainerId: a.trainerId, trainerName: a.trainerName, money: prizeEach,
			pokemon: (mons ?? []).filter((m) => m.trainer_id === a.trainerId).map((m) => ({ id: m.id, name: m.nickname || game.species(m.species_id)?.name || m.species_id, speciesId: m.species_id, exp: share })),
		}))
		totalXp = xp
		breakdown = lines
	}

	const confirm = async () => {
		busy = true
		const r = await battle.end($state.snapshot(rows).map((x) => ({ trainerId: x.trainerId, money: x.money, pokemon: x.pokemon.map((p) => ({ id: p.id, exp: p.exp })) })))
		busy = false
		if (r.error) error = r.error
		else { dialog.close(); void game.refresh() }
	}
</script>

<dialog bind:this={dialog} class="aw" onclose={onclose} aria-label="End battle">
	<header><h2 class="px">End battle · awards</h2><button class="btn ghost" onclick={() => dialog.close()} aria-label="Close">✕</button></header>
	<div class="body scroll">
		<p class="muted">Proposed by the Poke5e rules: {totalXp} XP from defeated/caught opponents, split evenly between the Pokémon that fought{battle.view?.encounter.prize_money ? `, ₽${battle.view.encounter.prize_money} prize money split between players` : ""}. Change anything before confirming.</p>
		{#if breakdown.length}<ul class="bd">{#each breakdown as b, i (i)}<li>{b}</li>{/each}</ul>{/if}
		{#each rows as r (r.trainerId)}
			<section>
				<h3>{r.trainerName}</h3>
				<label class="money">₽ <input type="number" min="0" bind:value={r.money} /></label>
				{#each r.pokemon as p (p.id)}
					<label class="mon"><img class="sprite" src={spriteOf(game.species(p.speciesId), false)} alt="" width="32" height="32" /> {p.name} <input type="number" min="0" bind:value={p.exp} /> XP</label>
				{:else}<p class="muted">No Pokémon took part.</p>{/each}
			</section>
		{/each}
		{#if error}<p class="err">{error}</p>{/if}
	</div>
	<footer><button class="btn ghost" onclick={() => dialog.close()}>Keep fighting</button><button class="btn red" disabled={busy} onclick={confirm}>Confirm & end battle</button></footer>
</dialog>

<style>
	.aw { width: min(520px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0; color: var(--g-text); background: var(--g-panel); border: 2px solid var(--g-edge); box-shadow: 0 0 0 2px var(--g-gold); border-radius: 8px; flex-direction: column; }
	.aw[open] { display: flex; }
	.aw::backdrop { background: rgb(5 6 12 / 0.7); }
	header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; }
	header { border-bottom: 2px solid var(--g-edge); }
	footer { border-top: 2px solid var(--g-edge); }
	h2 { font-size: 11px; margin: 0; }
	h3 { margin: 0 0 6px; }
	.body { padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
	section { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
	label { display: flex; align-items: center; gap: 6px; }
	label input { width: 90px; min-height: 32px; padding: 4px 6px; }
	.mon img { width: 32px; height: 32px; }
	.bd { margin: 0; padding-left: 18px; color: var(--g-muted); font-size: 13px; }
	.muted { color: var(--g-muted); margin: 0; font-size: 14px; }
	.err { margin: 0; padding: 6px 10px; background: var(--g-red-dark); border-radius: 4px; }
</style>
