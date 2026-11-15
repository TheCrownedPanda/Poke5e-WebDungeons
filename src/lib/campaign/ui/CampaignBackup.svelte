<script lang="ts">
	// DM: export the whole campaign as a JSON file, or restore one (replacing this campaign's contents).
	import { sessionState as s } from "../session.svelte"
	import { dmConsole } from "../console.svelte"
	import { game } from "../store.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"

	let msg = $state<string | null>(null)
	let busy = $state(false)
	let withSettings = $state(true)

	const exportNow = async () => {
		busy = true
		const { data, error } = await db.rpc("export_campaign", { _campaign: s.currentId })
		const species = await db.rpc("export_campaign_species", { _campaign: s.currentId })
		busy = false
		if (error || species.error) return msg = friendlyError(error ?? species.error)
		;(data as Record<string, unknown>).species = species.data
		const name = (s.current?.campaigns.name ?? "campaign").replace(/[^a-z0-9]+/gi, "-")
		const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" })
		const a = document.createElement("a")
		a.href = URL.createObjectURL(blob)
		a.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`
		a.click()
		URL.revokeObjectURL(a.href)
		msg = `Exported ${(data as { trainers: unknown[] }).trainers.length} trainers and ${(data as { pokemon: unknown[] }).pokemon.length} Pokémon.`
	}

	const restore = async (e: Event) => {
		const input = e.currentTarget as HTMLInputElement
		const file = input.files?.[0]
		if (!file) return
		let data: unknown
		try { data = JSON.parse(await file.text()) } catch { input.value = ""; return msg = "That file isn't valid JSON." }
		if (!confirm(`Restore “${file.name}” into ${s.current?.campaigns.name}? This replaces every trainer, Pokémon, bag, encounter and shop in this campaign.`)) { input.value = ""; return }
		busy = true
		const species = (data as { species?: unknown[] }).species
		if (species?.length) {
			const sp = await db.rpc("import_campaign_species", { _campaign: s.currentId, _species: species })
			if (sp.error) { busy = false; input.value = ""; return msg = friendlyError(sp.error) }
		}
		const { data: r, error } = await db.rpc("import_campaign", { _campaign: s.currentId, _data: data, _replace: true, _settings: withSettings })
		busy = false
		input.value = ""
		if (error) return msg = friendlyError(error)
		const c = r as { trainers: number, pokemon: number, encounters: number }
		msg = `Restored ${c.trainers} trainers, ${c.pokemon} Pokémon and ${c.encounters} encounters.`
		await dmConsole.reload()
		await game.refresh()
	}
</script>

<div class="bk">
	<p class="muted">A backup is the whole campaign in one file: settings, custom species, trainers and their sheets, Pokémon, bags, encounters, encounter tables and saved shops. Players are reconnected by username when you restore.</p>
	<div class="row">
		<button class="btn sky" disabled={busy} onclick={exportNow}>⬇ Export campaign</button>
		<label class="btn red file">⬆ Restore from backup…<input type="file" accept=".json,application/json" onchange={restore} disabled={busy} /></label>
	</div>
	<label class="check"><input type="checkbox" bind:checked={withSettings} /> Also restore the campaign settings</label>
	<p class="muted">The server also saves a full database backup every night (see SELF_HOSTING.md).</p>
	{#if msg}<p class="note">{msg}</p>{/if}
</div>

<style>
	.bk { display: flex; flex-direction: column; gap: 10px; padding: 12px; }
	.muted { color: var(--g-muted); margin: 0; font-size: 14px; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; }
	.file { position: relative; overflow: hidden; display: inline-grid; place-items: center; }
	.file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
	.check { display: flex; gap: 6px; align-items: center; }
	.note { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-panel-3); }
</style>
