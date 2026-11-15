<script lang="ts">
	// First visit to a campaign: players name their trainer; a DM with no trainers yet creates one.
	import { game } from "../store.svelte"
	import { sessionState as s } from "../session.svelte"

	let name = $state(s.profile?.display_name ?? "")
	let busy = $state(false)

	const submit = async (e: SubmitEvent) => {
		e.preventDefault()
		busy = true
		if (game.isDm) await game.createTrainerFor(null, name)
		else await game.createMyTrainer(name)
		busy = false
	}
</script>

<div class="setup">
	<form class="panel box" onsubmit={submit}>
		{#if game.isDm}
			<h2 class="px">No trainers yet</h2>
			<p class="hint">Players create their own trainer when they first sign in. You can also make one here (an NPC, or one for a player from the trainer menu later).</p>
		{:else}
			<h2 class="px">Your trainer</h2>
			<p class="hint">Welcome to <b>{s.current?.campaigns.name}</b>! What's your trainer called? Your DM will hand out your first Pokémon.</p>
		{/if}
		<label><span class="px">Trainer name</span><input bind:value={name} required maxlength="40" /></label>
		<button class="btn red" disabled={busy}>{game.isDm ? "Create trainer" : "Begin adventure"}</button>
	</form>
</div>

<style>
	.setup { margin: auto; width: min(440px, 100%); padding: 24px 16px; }
	.box { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
	h2 { font-size: 11px; margin: 0; color: var(--g-gold); }
	.hint { margin: 0; color: var(--g-muted); font-size: 14px; }
	label { display: flex; flex-direction: column; gap: 6px; }
	label > span { font-size: 8px; color: var(--g-muted); text-transform: uppercase; }
</style>
