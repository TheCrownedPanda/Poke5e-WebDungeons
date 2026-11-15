<script lang="ts">
	// Port of TheCrownedPanda/Pokemon5e-Tools-Module "Shop" (templates/shop.hbs + scripts/shop-app.js):
	// preset / random / custom / saved shops, price adjustment, extra random items, per-row price edits, add any item,
	// add another shop's stock, sell to a trainer (charge money or give free; items stack), save shops.
	import { game } from "../store.svelte"
	import { dmConsole } from "../console.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { buildCategories, normalize, rarityLabel, rollLoot } from "../tools/loot"
	import {
		buildItemLookup, cartTotal, effectivePrice, mergeRows, resolvePreset, rowFromItem, rowFromSaved, serializeRow,
		SHOP_PRESETS, SPECIAL_PRESETS, type ShopRow,
	} from "../tools/shop"

	type Saved = { id: string, name: string, percent: number, rows: { id: string, name: string, priceOverride: number | null }[] }
	const SAVED = "saved:"
	const RANDOM_EXTRA_GROUPS = ["medicine", "pokeballs", "battleitems"]

	let presetId = $state("viridian")
	let shopName = $state(SHOP_PRESETS[0].name)
	let percent = $state(100)
	let extras = $state(0)
	let rows = $state<ShopRow[]>([])
	let missing = $state<string[]>([])
	let mergeId = $state("")
	let addText = $state("")
	let buyerId = $state("")
	let charge = $state(true)
	let saved = $state<Saved[]>([])
	let busy = $state(false)
	let msg = $state<string | null>(null)

	const items = $derived([...(game.data?.items.values() ?? [])])
	const lookup = $derived(buildItemLookup(items, (id) => game.data?.moves.get(id)?.name ?? id))
	const byId = $derived(new Map(items.map((i) => [i.id, i])))
	const catalog = $derived(buildCategories(game.data?.itemFolders ?? [], items))
	const buyers = $derived(dmConsole.trainers.filter((t) => t.owner_id))
	const buyer = $derived(dmConsole.trainers.find((t) => t.id === buyerId))
	const total = $derived(Math.ceil(cartTotal(rows, percent)))
	const isSaved = $derived(presetId.startsWith(SAVED))

	async function loadSaved() {
		if (!dmConsole.campaignId) return
		const { data } = await db.from("campaign_shops").select("*").eq("campaign_id", dmConsole.campaignId).order("name")
		saved = (data ?? []) as Saved[]
	}
	$effect(() => { void dmConsole.campaignId; void loadSaved() })
	$effect(() => { if (!buyerId && buyers.length) buyerId = buyers[0].id })

	/** Builds the inventory from the chosen preset (plus any extra random items). */
	function generate() {
		msg = null
		const preset = SHOP_PRESETS.find((p) => p.id === presetId)
		const special = SPECIAL_PRESETS.find((p) => p.id === presetId)
		let next: ShopRow[] = []
		missing = []
		if (preset) {
			const r = resolvePreset(preset, lookup)
			next = r.rows
			missing = r.missing
		} else if (isSaved) {
			const s = saved.find((x) => x.id === presetId.slice(SAVED.length))
			next = (s?.rows ?? []).map((r) => rowFromSaved(r, lookup, byId)).filter((r): r is ShopRow => !!r)
		}
		const n = special?.id === "random" ? Math.max(extras, 10) : extras
		if (n > 0) {
			const enabled = new Set([...catalog.categoryMeta.values()].filter((m) => RANDOM_EXTRA_GROUPS.includes(normalize(m.group))).map((m) => m.key))
			const rolled = rollLoot({ categories: catalog, enabled, count: n, maxRarity: "rare", stacks: false })
			mergeRows(next, rolled.map((r) => rowFromItem(byId.get(r.id)!, r.category)))
		}
		rows = next
	}

	function pickPreset() {
		const preset = SHOP_PRESETS.find((p) => p.id === presetId) ?? SPECIAL_PRESETS.find((p) => p.id === presetId)
		const s = saved.find((x) => SAVED + x.id === presetId)
		shopName = preset?.name ?? s?.name ?? shopName
		if (s) percent = s.percent ?? 100
		generate()
	}

	function addItem() {
		const item = lookup.byName.get(normalize(addText))
		if (!item) return msg = `No item called "${addText.trim()}". Pick one from the suggestions.`
		if (rows.some((r) => r.id === item.id)) return msg = `${item.name} is already in this shop.`
		rows = [...rows, rowFromItem(item)]
		addText = ""
	}
	function mergeShop() {
		const preset = SHOP_PRESETS.find((p) => p.id === mergeId)
		const s = saved.find((x) => SAVED + x.id === mergeId)
		const incoming = preset ? resolvePreset(preset, lookup).rows : (s?.rows ?? []).map((r) => rowFromSaved(r, lookup, byId)).filter((r): r is ShopRow => !!r)
		const copy = [...rows]
		const added = mergeRows(copy, incoming)
		rows = copy
		msg = `Added ${added} item${added === 1 ? "" : "s"}.`
	}
	async function saveShop(asNew: boolean) {
		if (!dmConsole.campaignId) return
		const payload = { campaign_id: dmConsole.campaignId, name: shopName.trim() || "Shop", percent, rows: rows.map(serializeRow) }
		const r = isSaved && !asNew
			? await db.from("campaign_shops").update(payload).eq("id", presetId.slice(SAVED.length)).select("id").single()
			: await db.from("campaign_shops").insert(payload).select("id").single()
		if (r.error) return msg = friendlyError(r.error)
		await loadSaved()
		presetId = SAVED + r.data.id
		msg = `Saved “${payload.name}”.`
	}
	async function deleteShop() {
		if (!isSaved || !confirm(`Delete the saved shop “${shopName}”?`)) return
		await db.from("campaign_shops").delete().eq("id", presetId.slice(SAVED.length))
		await loadSaved()
		presetId = "custom"
		msg = "Shop deleted."
	}
	async function sell() {
		if (!buyer) return
		const cart = rows.filter((r) => r.qty > 0)
		if (!cart.length) return msg = "The cart is empty."
		busy = true
		const { error } = await db.rpc("dm_give_items", { _trainer: buyer.id, _items: cart.map((r) => ({ itemId: r.id, quantity: r.qty })), _cost: charge ? total : 0 })
		busy = false
		if (error) return msg = friendlyError(error)
		msg = `Sold to ${buyer.name}: ${cart.map((r) => `${r.qty}× ${r.name}`).join(", ")}${charge ? ` for ₽${total.toLocaleString()}` : " (free)"}.`
		rows = rows.map((r) => ({ ...r, qty: 0 }))
		await dmConsole.reload()
	}
	const setPrice = (r: ShopRow, v: number) => { r.priceOverride = Number.isFinite(v) && v >= 0 && v !== effectivePrice({ ...r, priceOverride: null }, percent) ? v : null }
</script>

<div class="shop">
	<section class="sec">
		<h3 class="px">Shop</h3>
		<div class="grid">
			<label>Shop
				<select bind:value={presetId} onchange={pickPreset}>
					<optgroup label="Kanto">{#each SHOP_PRESETS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</optgroup>
					<optgroup label="Other">{#each SPECIAL_PRESETS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</optgroup>
					{#if saved.length}<optgroup label="Saved shops">{#each saved as s (s.id)}<option value={SAVED + s.id}>{s.name}</option>{/each}</optgroup>{/if}
				</select>
			</label>
			<label>Shop name <input bind:value={shopName} /></label>
			<label>Price adjustment <span class="inline"><input type="number" min="0" max="1000" bind:value={percent} /> %</span></label>
			<label>Extra random items <input type="number" min="0" max="20" bind:value={extras} /></label>
		</div>
		<p class="hint">Prices start at the item's catalog price (Poke5e first, else the Pokémon 5e compendium). The adjustment scales every price you haven't edited by hand. Stock is unlimited. "Extra random items" adds Medicine, Poké Ball and Battle Item stock when you generate.</p>
		<div class="row">
			<button class="btn red" onclick={generate}>🎲 Generate Inventory</button>
			<button class="btn small" onclick={() => saveShop(false)}>💾 Save</button>
			{#if isSaved}<button class="btn small" onclick={() => saveShop(true)}>Save as New</button><button class="btn ghost small" onclick={deleteShop} aria-label="Delete saved shop">🗑</button>{/if}
			<button class="btn ghost small" onclick={() => rows = rows.map((r) => ({ ...r, priceOverride: null }))}>↺ Reset Prices</button>
		</div>
		{#if missing.length}<p class="hint">Not in the catalog, so not included: {missing.join(", ")}</p>{/if}
	</section>

	<section class="sec">
		<h3 class="px">Inventory</h3>
		{#if rows.length}
			<ul class="list">
				<li class="head"><span></span><span class="nm">Item</span><span class="col">Price</span><span class="col">Buy</span><span class="tot">Cost</span><span></span></li>
				{#each rows as r, i (r.id)}
					{@const price = effectivePrice(r, percent)}
					<li>
						<img class="sprite" src={r.img ?? "/missingno.png"} alt="" width="32" height="32" />
						<span class="nm">{r.name}<br /><small>{r.category ? `${r.category} · ` : ""}{rarityLabel(r.rarity)}{r.priceOverride != null ? ` · normally ₽${effectivePrice({ ...r, priceOverride: null }, percent)}` : ""}</small></span>
						<input class="col" class:edited={r.priceOverride != null} type="number" min="0" value={price} onchange={(e) => setPrice(rows[i], Number(e.currentTarget.value))} aria-label="Price each" />
						<input class="col" type="number" min="0" max="999" bind:value={rows[i].qty} aria-label="How many to buy" />
						<span class="tot">₽{(price * r.qty).toLocaleString()}</span>
						<button class="btn ghost xs" onclick={() => rows = rows.filter((_x, j) => j !== i)} aria-label="Remove from this shop">✕</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="hint">This shop is empty. Add items below.</p>
		{/if}
		<div class="row">
			<select bind:value={mergeId} class="grow" aria-label="Shop to copy from">
				<option value="">Copy another shop's stock…</option>
				<optgroup label="Kanto">{#each SHOP_PRESETS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</optgroup>
				{#if saved.length}<optgroup label="Saved shops">{#each saved as s (s.id)}<option value={SAVED + s.id}>{s.name}</option>{/each}</optgroup>{/if}
			</select>
			<button class="btn small" disabled={!mergeId} onclick={mergeShop}>Add Its Stock</button>
		</div>
		<div class="row">
			<input list="shop-items" bind:value={addText} placeholder="Add any item, e.g. Max Revive" class="grow" onkeydown={(e) => { if (e.key === "Enter") addItem() }} />
			<datalist id="shop-items">{#each items as it (it.id)}<option value={it.name}></option>{/each}</datalist>
			<button class="btn small" onclick={addItem}>+ Add</button>
		</div>
	</section>

	{#if rows.length}
		<section class="sec">
			<h3 class="px">Sale</h3>
			<div class="row">
				<select bind:value={buyerId} class="grow" aria-label="Buyer">{#each buyers as t (t.id)}<option value={t.id}>{t.name} ({dmConsole.ownerName(t)})</option>{/each}</select>
				{#if buyer}<span class="money px">₽{buyer.money.toLocaleString()}</span>{/if}
			</div>
			{#if !buyers.length}<p class="hint">No player trainers yet.</p>{/if}
			<label class="check"><input type="checkbox" bind:checked={charge} /> Charge money <span class="hint">(untick to give the items for free)</span></label>
			<p><strong>Total: ₽{total.toLocaleString()}</strong> · {rows.filter((r) => r.qty > 0).length} item type(s) in the cart{#if charge && buyer && total > buyer.money} · <span class="warn">they can't afford this</span>{/if}</p>
			<div class="row">
				<button class="btn mint" disabled={busy || !buyer} onclick={sell}>🛒 Sell to Trainer</button>
				<button class="btn ghost small" onclick={() => rows = rows.map((r) => ({ ...r, qty: 0 }))}>✕ Clear Cart</button>
			</div>
		</section>
	{/if}
	{#if msg}<p class="note">{msg}</p>{/if}
</div>

<style>
	.shop { display: flex; flex-direction: column; gap: 12px; padding: 12px; }
	.sec { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0; }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
	label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: var(--g-muted); }
	.inline { display: flex; align-items: center; gap: 6px; }
	.inline input { width: 80px; }
	.hint { margin: 0; color: var(--g-muted); font-size: 12px; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.grow { flex: 1; min-width: 160px; }
	.small { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.xs { min-height: 28px; padding: 2px 8px; font-size: 8px; }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.list li { display: grid; grid-template-columns: 32px 1fr 80px 64px 80px 34px; gap: 8px; align-items: center; background: var(--g-panel); border-radius: 4px; padding: 2px 6px; }
	.list li.head { background: none; font-family: var(--g-pixel); font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.list img { width: 32px; height: 32px; }
	.nm small { color: var(--g-muted); }
	.col { min-height: 30px; padding: 2px 6px; }
	input.edited { border-color: var(--g-gold); }
	.tot { text-align: right; }
	.check { flex-direction: row; align-items: center; color: var(--g-text); }
	.money { color: var(--g-gold); font-size: 10px; }
	.warn { color: var(--g-red); }
	.note { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-panel-3); }
	p { margin: 0; }
	@media (max-width: 640px) { .list li { grid-template-columns: 28px 1fr 64px 52px; } .list .tot, .list li > button { display: none; } }
</style>
