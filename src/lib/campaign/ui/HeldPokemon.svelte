<script lang="ts">
	// DM: Pokémon taken from players (stolen by Team Rocket, confiscated, lost…). They're out of the player's party,
	// PC and sight, remember their original trainer, and can sit with an NPC (who can then use them) or be locked away.
	// "Give back" returns them to the original trainer (party if there's room, otherwise the PC).
	import { onMount } from "svelte"
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { campaignDb as db, friendlyError } from "../supabase"

	type Held = { id: string, species_id: string, nickname: string | null, level: number, shiny: boolean, trainer_id: string | null, held_from: string | null, held_note: string | null }
	let held = $state<Held[]>([])
	let msg = $state<string | null>(null)
	let names = $state<Record<string, string>>({})

	const load = async () => {
		const campaign = game.trainers[0]?.campaign_id
		if (!campaign) return
		const [p, t] = await Promise.all([
			db.from("campaign_pokemon").select("id, species_id, nickname, level, shiny, trainer_id, held_from, held_note").eq("campaign_id", campaign).not("held_from", "is", null).order("updated_at", { ascending: false }),
			db.from("campaign_trainers").select("id, name").eq("campaign_id", campaign),
		])
		held = (p.data ?? []) as Held[]
		names = Object.fromEntries((t.data ?? []).map((r) => [r.id as string, r.name as string]))
	}
	onMount(() => {
		void load()
		const on = () => void load()
		window.addEventListener("held-pokemon-changed", on)
		return () => window.removeEventListener("held-pokemon-changed", on)
	})
	const giveBack = async (h: Held) => {
		const { data, error } = await db.rpc("release_pokemon", { _pokemon: h.id })
		msg = error ? friendlyError(error) : `${h.nickname || game.species(h.species_id)?.name} went back to ${names[h.held_from ?? ""] ?? "its trainer"} (${data === "party" ? "party" : "PC"}).`
		await load()
		await game.refresh()
	}
</script>

<section class="panel held">
	<h2 class="panel-title">Held Pokémon <span>{held.length}</span></h2>
	<p class="hint">Taken from players (open one of their Pokémon → <b>🔒 Take away</b>). The player can't see or use it until you give it back.</p>
	{#if msg}<p class="msg">{msg}</p>{/if}
	<ul>
		{#each held as h (h.id)}
			<li>
				<img class="sprite" src={spriteOf(game.species(h.species_id), h.shiny)} alt="" width="40" height="40" />
				<span class="who"><b>{h.nickname || game.species(h.species_id)?.name || h.species_id}</b> <small class="px">Lv {h.level}</small>
					<small>OT: {names[h.held_from ?? ""] ?? "?"} · {h.trainer_id ? `held by ${names[h.trainer_id] ?? "an NPC"}` : "locked away"}{h.held_note ? ` · ${h.held_note}` : ""}</small></span>
				<button class="btn mint sm" onclick={() => giveBack(h)}>Give back</button>
			</li>
		{:else}
			<li class="muted">Nobody's Pokémon are being held.</li>
		{/each}
	</ul>
</section>

<style>
	.hint { margin: 8px 12px 0; color: var(--g-muted); font-size: 13px; }
	.msg { margin: 6px 12px 0; color: var(--g-gold); font-size: 13px; }
	ul { list-style: none; margin: 8px 12px 12px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	li { display: flex; align-items: center; gap: 8px; padding: 6px 8px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.who { flex: 1; display: flex; flex-direction: column; min-width: 0; font-size: 14px; }
	.who small { color: var(--g-muted); font-size: 12px; }
	.who .px { font-size: 8px; color: var(--g-gold); }
	.sm { min-height: 32px; padding: 6px 10px; font-size: 8px; }
	.muted { color: var(--g-muted); font-size: 13px; }
</style>
