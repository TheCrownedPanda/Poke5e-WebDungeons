<script lang="ts">
	// DM tools on the home stage until the full DM console (phase 4): pick a trainer, create trainers, give Pokémon.
	import { game } from "../store.svelte"
	import { sessionState as s, type Member } from "../session.svelte"

	let members = $state<Member[]>([])
	let speciesQuery = $state("")
	let level = $state(5)
	let shiny = $state(false)
	let giveTo = $state<"party" | "pc">("party")
	let newOwner = $state("")
	let newName = $state("")

	$effect(() => {
		void s.currentId
		s.members().then((m) => members = m).catch(() => {})
	})

	let speciesList = $derived([...(game.data?.species.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
	let speciesMatch = $derived(speciesList.find((sp) => sp.name.toLowerCase() === speciesQuery.trim().toLowerCase()))
	let ownerName = (id: string | null) => id ? (members.find((m) => m.user_id === id)?.profile?.display_name ?? "Player") : "NPC"
	let playersWithout = $derived(members.filter((m) => m.role === "player" && !game.trainers.some((t) => t.owner_id === m.user_id)))

	const give = async (e: SubmitEvent) => {
		e.preventDefault()
		if (!speciesMatch) return game.notify("Pick a species from the list.")
		await game.givePokemon(speciesMatch.id, level, { shiny, to: giveTo })
		speciesQuery = ""
		shiny = false
	}
	const create = async (e: SubmitEvent) => {
		e.preventDefault()
		const owner = newOwner || null
		const name = newName.trim() || (owner ? ownerName(owner) : "Rival")
		await game.createTrainerFor(owner, name)
		newName = ""
		newOwner = ""
	}
</script>

<div class="panel dm">
	<h2 class="panel-title">DM tools <span class="tag">only you see this</span></h2>
	<div class="body">
		<label class="row">
			<span class="px">Viewing trainer</span>
			<select value={game.trainer?.id} onchange={(e) => game.selectTrainer(e.currentTarget.value)}>
				<optgroup label="Players">{#each game.trainers.filter((t) => t.owner_id) as t (t.id)}<option value={t.id}>{t.name} · {ownerName(t.owner_id)}</option>{/each}</optgroup>
				<optgroup label="NPCs">{#each game.trainers.filter((t) => !t.owner_id) as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
			</select>
		</label>

		<form class="give" onsubmit={give}>
			<span class="px lbl">Give Pokémon to {game.trainer?.name}</span>
			<div class="line">
				<input list="dm-species" bind:value={speciesQuery} placeholder="Species" aria-label="Species" required />
				<input type="number" min="1" max="20" bind:value={level} aria-label="Level" class="lvl" />
				<select bind:value={giveTo} aria-label="Send to" class="to"><option value="party">Party</option><option value="pc">PC</option></select>
				<label class="check"><input type="checkbox" bind:checked={shiny} /> ★</label>
				<button class="btn mint">Give</button>
			</div>
			<datalist id="dm-species">
				{#each speciesList as sp (sp.id)}<option value={sp.name}></option>{/each}
			</datalist>
		</form>

		<form class="give" onsubmit={create}>
			<span class="px lbl">New trainer</span>
			<div class="line">
				<select bind:value={newOwner} aria-label="Owner">
					<option value="">NPC</option>
					{#each playersWithout as m (m.user_id)}<option value={m.user_id}>for {m.profile?.display_name}</option>{/each}
				</select>
				<input bind:value={newName} placeholder="Name" aria-label="Trainer name" maxlength="40" />
				<button class="btn">Create</button>
			</div>
		</form>
	</div>
</div>

<style>
	.dm { border-color: var(--g-red-dark); }
	.tag { font-size: 7px; color: var(--g-red); }
	.body { padding: 12px; display: flex; flex-direction: column; gap: 14px; }
	.row, .give { display: flex; flex-direction: column; gap: 6px; }
	.row > span, .lbl { font-size: 8px; color: var(--g-muted); text-transform: uppercase; }
	.line { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.line input:not(.lvl):not([type="checkbox"]), .line select { flex: 1; min-width: 120px; }
	.lvl { width: 70px; }
	.line select.to { flex: 0 0 auto; min-width: 0; width: 90px; }
	.check { display: flex; align-items: center; gap: 4px; color: var(--g-gold); }
</style>
