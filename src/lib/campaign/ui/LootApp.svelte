<script lang="ts">
	// Port of TheCrownedPanda/Pokemon5e-Tools-Module "Loot" (templates/loot.hbs + scripts/loot-app.js):
	// environment, number of items, highest rarity, small stacks, categories (groups + sub-folders; Medicine + Poké Balls
	// by default), generate / reroll with locked rows, give to a trainer (items stack onto what they have).
	import { game } from "../store.svelte"
	import { dmConsole } from "../console.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { buildCategories, defaultEnabled, ENVIRONMENT_BOOST, PRIMARY_WEIGHT, RARITIES, rarityLabel, rollLoot, type LootRow } from "../tools/loot"

	let biome = $state("")
	let count = $state(5)
	let maxRarity = $state("rare")
	let stacks = $state(true)
	let rows = $state<LootRow[]>([])
	let noMatches = $state(false)
	let actorId = $state("")
	let busy = $state(false)
	let msg = $state<string | null>(null)

	const items = $derived([...(game.data?.items.values() ?? [])])
	const catalog = $derived(buildCategories(game.data?.itemFolders ?? [], items))
	let enabled = $state<Set<string>>(new Set())
	let initialized = false
	$effect(() => { if (!initialized && catalog.groups.length) { enabled = defaultEnabled(catalog.groups); initialized = true } })
	const players = $derived(dmConsole.trainers.filter((t) => t.owner_id))
	$effect(() => { if (!actorId && players.length) actorId = players[0].id })

	// Copy-and-reassign keeps the Set immutable from Svelte's point of view, so a plain Set is fine here.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const toggle = (key: string, on: boolean) => { const s = new Set(enabled); if (on) s.add(key); else s.delete(key); enabled = s }
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const toggleGroup = (keys: string[], on: boolean) => { const s = new Set(enabled); for (const k of keys) { if (on) s.add(k); else s.delete(k) } enabled = s }
	const generate = () => {
		msg = null
		const locked = rows.filter((r) => r.locked)
		rows = rollLoot({ categories: catalog, enabled, count, maxRarity, biome, stacks, locked: $state.snapshot(locked) as LootRow[] })
		noMatches = rows.length === 0
	}
	const give = async () => {
		const t = players.find((x) => x.id === actorId)
		if (!t || !rows.length) return
		busy = true
		const { error } = await db.rpc("dm_give_items", { _trainer: t.id, _items: rows.map((r) => ({ itemId: r.id, quantity: r.quantity })), _cost: 0 })
		busy = false
		if (error) return msg = friendlyError(error)
		msg = `Gave ${t.name}: ${rows.map((r) => `${r.quantity}× ${r.name}`).join(", ")}.`
		rows = []
		await dmConsole.reload()
	}
</script>

<div class="loot">
	<section class="sec">
		<h3 class="px">Settings</h3>
		<div class="grid">
			<label>Environment <select bind:value={biome}><option value="">- None -</option>{#each game.data?.biomes ?? [] as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select></label>
			<label>Number of items <input type="number" min="1" max="30" bind:value={count} /></label>
			<label>Highest rarity <select bind:value={maxRarity}>{#each RARITIES as r (r.value)}<option value={r.value}>{r.label}</option>{/each}</select></label>
		</div>
		<label class="check"><input type="checkbox" bind:checked={stacks} /> Cheap items can come in small stacks <span class="hint">(common items up to 3)</span></label>
		<p class="hint">Items that suit the environment come up {ENVIRONMENT_BOOST}× as often. Medicine and Poké Balls come up {PRIMARY_WEIGHT}× as often as the other categories.</p>
	</section>

	<section class="sec">
		<h3 class="px">Categories <span class="hint">{enabled.size} on</span></h3>
		<div class="row">
			<button class="btn small" onclick={() => enabled = defaultEnabled(catalog.groups)}>Medicine + Poké Balls</button>
			<button class="btn small" onclick={() => enabled = new Set(catalog.groups.flatMap((g) => g.categories.map((c) => c.key)))}>All</button>
			<button class="btn small" onclick={() => enabled = new Set()}>None</button>
		</div>
		<div class="groups">
			{#each catalog.groups as g (g.key)}
				<div class="group" class:primary={g.primary}>
					{#if g.categories.length === 1}
						<label class="check head"><input type="checkbox" checked={enabled.has(g.categories[0].key)} onchange={(e) => toggle(g.categories[0].key, e.currentTarget.checked)} /> {g.name} <span class="hint">({g.categories[0].count})</span></label>
					{:else}
						<label class="check head"><input type="checkbox" checked={g.categories.every((c) => enabled.has(c.key))} onchange={(e) => toggleGroup(g.categories.map((c) => c.key), e.currentTarget.checked)} /> {g.name}</label>
						<div class="subs">
							{#each g.categories as c (c.key)}<label class="check"><input type="checkbox" checked={enabled.has(c.key)} onchange={(e) => toggle(c.key, e.currentTarget.checked)} /> {c.label} <span class="hint">({c.count})</span></label>{/each}
						</div>
					{/if}
				</div>
			{/each}
		</div>
	</section>

	<div class="row">
		<button class="btn red grow" onclick={generate}>🎲 {rows.length ? "Reroll" : "Generate Loot"}</button>
		{#if rows.length}<button class="btn ghost small" onclick={() => rows = []}>✕ Clear</button>{/if}
	</div>
	{#if noMatches}<p class="warn">Nothing matched. Switch on more categories or raise the highest rarity.</p>{/if}

	{#if rows.length}
		<section class="sec">
			<h3 class="px">Loot</h3>
			<ul class="list">
				{#each rows as r, i (r.id)}
					<li>
						<img class="sprite" src={r.img ?? "/missingno.png"} alt="" width="32" height="32" />
						<span class="nm">{r.name}<br /><small>{r.category} · {rarityLabel(r.rarity)} · ₽{r.price.toLocaleString()}</small></span>
						<label class="q" title="Quantity">× <input type="number" min="1" max="99" bind:value={rows[i].quantity} /></label>
						<label class="check" title="Keep this item when you reroll"><input type="checkbox" bind:checked={rows[i].locked} /> 🔒</label>
						<button class="btn ghost xs" onclick={() => rows = rows.filter((_x, j) => j !== i)} aria-label="Remove">✕</button>
					</li>
				{/each}
			</ul>
			<div class="row">
				<select bind:value={actorId} class="grow" aria-label="Give to">{#each players as t (t.id)}<option value={t.id}>{t.name} ({dmConsole.ownerName(t)})</option>{/each}</select>
				<button class="btn mint" disabled={busy || !actorId} onclick={give}>🎁 Give to Trainer</button>
			</div>
			<p class="hint">Items stack onto what the trainer already has.</p>
		</section>
	{/if}
	{#if msg}<p class="note">{msg}</p>{/if}
</div>

<style>
	.loot { display: flex; flex-direction: column; gap: 12px; padding: 12px; }
	.sec { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0; display: flex; gap: 8px; }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; }
	label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: var(--g-muted); }
	.check { flex-direction: row; align-items: center; color: var(--g-text); }
	.hint { margin: 0; color: var(--g-muted); font-size: 12px; font-family: var(--g-ui); text-transform: none; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.grow { flex: 1; min-width: 160px; }
	.small { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.xs { min-height: 28px; padding: 2px 8px; font-size: 8px; }
	.groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
	.group { background: var(--g-panel); border-radius: 4px; padding: 6px 8px; }
	.group.primary { box-shadow: 0 0 0 2px var(--g-mint); }
	.head { font-weight: 700; }
	.subs { display: flex; flex-direction: column; gap: 2px; padding-left: 18px; }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.list li { display: flex; align-items: center; gap: 8px; background: var(--g-panel); border-radius: 4px; padding: 2px 6px; }
	.list img { width: 32px; height: 32px; }
	.nm { flex: 1; }
	.nm small { color: var(--g-muted); }
	.q { flex-direction: row; align-items: center; }
	.q input { width: 56px; min-height: 30px; padding: 2px 6px; }
	.warn { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-red-dark); }
	.note { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-panel-3); }
</style>
