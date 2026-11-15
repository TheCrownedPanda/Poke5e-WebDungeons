<script lang="ts">
	// DM: import players, trainers and Pokémon from a Foundry export (foundry-export.json from the macro or from
	// scripts/foundry-import/extract-world.mjs). Preview first; nothing is written until the DM confirms.
	// Re-running updates the same records (matched by Foundry actor id) instead of duplicating them.
	import { game } from "../store.svelte"
	import { sessionState as s, type Member } from "../session.svelte"
	import { dmConsole } from "../console.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { spriteOf } from "../gameData"
	import { planImport, type FoundryExport, type ImportPlan } from "../foundry/importer"

	let plan = $state<ImportPlan | null>(null)
	let owners = $state<Record<string, string>>({})
	let members = $state<Member[]>([])
	let error = $state<string | null>(null)
	let result = $state<string | null>(null)
	let busy = $state(false)

	$effect(() => {
		void s.currentId
		s.members().then((m) => members = m).catch(() => {})
	})

	const load = async (e: Event) => {
		const file = (e.currentTarget as HTMLInputElement).files?.[0]
		if (!file || !game.data) return
		error = null
		result = null
		try {
			const exp = JSON.parse(await file.text()) as FoundryExport
			if (!Array.isArray(exp.users) || !Array.isArray(exp.actors)) throw new Error("That file isn't a Foundry export ({ users, actors }).")
			plan = planImport(exp, game.data, game.settings.partySize)
			// Suggest the app account whose username or display name matches the Foundry player name.
			owners = Object.fromEntries(plan.players.map((p) => {
				const m = members.find((x) => [x.profile?.username, x.profile?.display_name].some((n) => n?.toLowerCase() === p.foundryName.toLowerCase()))
				return [p.foundryUserId, m?.user_id ?? ""]
			}))
		} catch (err) {
			error = err instanceof Error ? err.message : String(err)
			plan = null
		}
	}

	const confirm = async () => {
		if (!plan || !s.currentId) return
		const over = plan.players.find((p) => p.pokemon.filter((x) => x.location === "party").length > game.settings.partySize)
		if (over) return error = `${over.trainer?.name ?? over.foundryName} has more than ${game.settings.partySize} Pokémon in the party.`
		busy = true
		const payload = plan.players.map((p) => ({
			ownerId: owners[p.foundryUserId] || null,
			trainer: p.trainer,
			pokemon: p.pokemon.map((m) => ({ ...m, hpMax: m.hp.max, hpCurrent: m.hp.current })),
		}))
		const { data, error: e } = await db.rpc("import_foundry", { _campaign: s.currentId, _players: payload })
		busy = false
		if (e) return error = friendlyError(e)
		result = `Imported: ${(data as { created: number }).created} created, ${(data as { updated: number }).updated} updated.`
		await dmConsole.reload()
		await game.init({ ...game.ctx!, campaignId: s.currentId }).catch(() => {})
	}
	const players = $derived(members.filter((m) => m.role === "player"))
</script>

<div class="imp">
	<p class="muted">Pick <b>foundry-export.json</b> (from the Foundry macro, or made from your world folder). You'll see everything before anything is saved, and you can run it again later to update the same trainers and Pokémon.</p>
	<input type="file" accept=".json,application/json" onchange={load} aria-label="Foundry export file" />
	{#if error}<p class="err">{error}</p>{/if}
	{#if result}<p class="ok">{result}</p>{/if}

	{#if plan}
		{#if plan.unmatchedTotal}<p class="warn">{plan.unmatchedTotal} thing{plan.unmatchedTotal === 1 ? "" : "s"} couldn't be matched to the app's data; they are listed below and will be skipped.</p>{/if}
		{#each plan.players as p (p.foundryUserId)}
			<section class="pl">
				<header>
					<h3>{p.foundryName}</h3>
					<label>App account
						<select bind:value={owners[p.foundryUserId]}>
							<option value="">Leave unassigned (NPC for now)</option>
							{#each players as m (m.user_id)}<option value={m.user_id}>{m.profile?.display_name} (@{m.profile?.username})</option>{/each}
						</select>
					</label>
				</header>
				{#if p.trainer}
					<div class="tr">
						<label>Trainer <input bind:value={p.trainer.name} /></label>
						<span>Lv {p.trainer.level} · XP {p.trainer.exp} · ₽{p.trainer.money.toLocaleString()} · HP {p.trainer.hpCurrent} · {p.trainer.sheet.path || "no path"}{p.trainer.sheet.origin ? ` · ${game.data?.origins.find((o) => o.id === p.trainer!.sheet.origin)?.name}` : ""}</span>
						<span class="muted">Bag: {p.trainer.inventory.map((i) => `${game.data?.items.get(i.itemId)?.name ?? i.itemId} ×${i.quantity}`).join(", ") || "empty"}</span>
						{#if p.trainer.unmatched.length}<span class="warn sm">Not matched: {p.trainer.unmatched.join(", ")}</span>{/if}
					</div>
				{/if}
				<ul class="mons">
					{#each p.pokemon as m (m.foundryId)}
						<li class:missing={!m.speciesId}>
							<img class="sprite" src={spriteOf(m.speciesId ? game.species(m.speciesId) : undefined, m.shiny)} alt="" width="48" height="48" />
							<span class="nm"><b>{m.nickname ?? (m.speciesId ? game.species(m.speciesId)?.name : m.name)}</b>{m.shiny ? " ✨" : ""} <small>Lv{m.level} · {m.hp.current}/{m.hp.max} HP · {m.nature} · {m.abilityId ? game.data?.abilities.get(m.abilityId)?.name : "?"}</small>
								<small class="muted">{m.moves.map((x) => game.data?.moves.get(x.moveId)?.name).join(", ")}</small>
								{#if m.unmatched.length}<small class="warn sm">Not matched: {m.unmatched.join(", ")}</small>{/if}
							</span>
							<select bind:value={m.location} aria-label="Party or PC" disabled={!m.speciesId}>
								<option value="party">Party</option><option value="box">PC</option>
							</select>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
		<button class="btn red" disabled={busy} onclick={confirm}>{busy ? "Importing…" : "Confirm import"}</button>
	{/if}
</div>

<style>
	.imp { display: flex; flex-direction: column; gap: 10px; padding: 12px; }
	.muted { color: var(--g-muted); margin: 0; font-size: 14px; }
	.err, .warn, .ok { margin: 0; padding: 8px 10px; border-radius: 4px; }
	.err { background: var(--g-red-dark); }
	.warn { background: #5a4410; color: #ffe7a8; }
	.warn.sm { padding: 2px 6px; font-size: 12px; }
	.ok { background: var(--g-mint); color: #0d2a1e; }
	.pl { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
	.pl header { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
	.pl h3 { margin: 0; }
	label { display: flex; align-items: center; gap: 6px; color: var(--g-muted); font-size: 14px; }
	.tr { display: flex; flex-direction: column; gap: 4px; }
	.mons { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.mons li { display: flex; align-items: center; gap: 8px; background: var(--g-panel); border-radius: 4px; padding: 2px 8px 2px 2px; }
	.mons li.missing { opacity: 0.6; }
	.mons img { width: 48px; height: 48px; }
	.nm { flex: 1; display: flex; flex-direction: column; }
	.nm small { font-size: 12px; }
</style>
