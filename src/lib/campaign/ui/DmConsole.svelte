<script lang="ts">
	// DM console: every trainer, Pokémon, bag and balance in the campaign; inline edits, bulk awards, audit log + undo, settings.
	import { dmConsole as c, type CampaignSettingsRow } from "../console.svelte"
	import { sessionState as s } from "../session.svelte"
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { DEFAULT_SETTINGS } from "../types"
	import type { PokemonRow } from "../repo"
	import SettingsForm from "./SettingsForm.svelte"
	import RegionTool from "./RegionTool.svelte"
	import { trainerIcon } from "../trainerSheet"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { NATURES_2024 } from "../rules"
	import EncounterGenerator from "./EncounterGenerator.svelte"
	import NpcTrainerGenerator from "./NpcTrainerGenerator.svelte"
	import SavedEncounters from "./SavedEncounters.svelte"
	import { encounterState, type GeneratorConfig } from "../encounters.svelte"
	import { battle } from "../battle.svelte"
	import BattleScreen from "./BattleScreen.svelte"
	import FoundryImport from "./FoundryImport.svelte"
	import CampaignBackup from "./CampaignBackup.svelte"
	import ShopApp from "./ShopApp.svelte"
	import LootApp from "./LootApp.svelte"
	import CustomSpeciesEditor from "./CustomSpeciesEditor.svelte"
	const runBattle = async (id: string) => { await battle.open(id) }

	let tab = $state<"campaign" | "encounters" | "shop" | "species" | "world" | "import">("campaign")
	let genConfig = $state<GeneratorConfig | null>(null)
	let genKey = $state(0)
	$effect(() => {
		if (s.currentId) void encounterState.open(s.currentId)
		return () => encounterState.close()
	})
	const rollTable = (config: GeneratorConfig) => {
		genConfig = config
		genKey++
		document.querySelector(".encounter-gen")?.scrollIntoView({ behavior: "smooth" })
	}

	let selectedTrainer = $state<string | null>(null)
	let checked = $state<string[]>([])
	let bulkExp = $state(0)
	let bulkMoney = $state(0)
	let bulkPokeExp = $state(0)
	let newItem = $state("")
	let newQty = $state(1)
	let message = $state<string | null>(null)
	let settings = $derived<CampaignSettingsRow>({ ...DEFAULT_SETTINGS, startingMoney: 0, playerVisibility: "summary", trainerLeveling: "pokemon-levels", ...(s.current?.campaigns.settings ?? {}) } as CampaignSettingsRow)

	$effect(() => {
		if (s.currentId) void c.open(s.currentId)
		return () => c.close()
	})
	$effect(() => {
		if (!selectedTrainer && c.trainers.length) selectedTrainer = c.trainers[0].id
	})

	let trainer = $derived(c.trainers.find((t) => t.id === selectedTrainer))
	/** trainer list filter: players / NPCs / all, plus a name search */
	let who = $state<"all" | "players" | "npcs">("all")
	let findName = $state("")
	let shownTrainers = $derived(c.trainers.filter((t) =>
		(who === "all" || (who === "players") === !!t.owner_id)
		&& (!findName.trim() || `${t.name} ${c.ownerName(t)}`.toLowerCase().includes(findName.trim().toLowerCase()))))
	let filtered = $derived(who !== "all" || !!findName.trim())
	/** NPCs still needed by a prepared or live encounter (can't be deleted) */
	let npcsBusy = $state<string[]>([])
	$effect(() => { void c.trainers; if (c.campaignId) void c.npcsInUse().then((ids) => npcsBusy = ids) })
	let unusedNpcs = $derived(c.trainers.filter((t) => !t.owner_id && !npcsBusy.includes(t.id)))
	const deleteNpc = async (t: { id: string, name: string }) => {
		if (!confirm(`Delete the NPC “${t.name}” and their Pokémon? This can't be undone.`)) return
		const r = await c.deleteNpcs([t.id])
		report(r.error ?? (r.count ? null : "That NPC is still used by a prepared or live encounter."), r.count ? `Deleted ${t.name}.` : undefined)
		checked = checked.filter((id) => id !== t.id)
		if (selectedTrainer === t.id) selectedTrainer = null
	}
	const deleteUnusedNpcs = async () => {
		const n = unusedNpcs.length
		if (!n || !confirm(`Delete ${n} unused NPC${n === 1 ? "" : "s"} (not in any prepared or live encounter) and their Pokémon? This can't be undone.`)) return
		const r = await c.deleteNpcs(null)
		report(r.error, `Deleted ${r.count} NPC${r.count === 1 ? "" : "s"}.`)
		checked = checked.filter((id) => c.trainers.some((t) => t.id === id && t.owner_id))
		selectedTrainer = null
	}
	let allChecked = $derived(shownTrainers.length > 0 && shownTrainers.every((t) => checked.includes(t.id)))
	let itemList = $derived([...(game.data?.items.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
	const itemName = (id: string) => game.data?.items.get(id)?.name ?? id
	const speciesName = (id: string) => game.species(id)?.name ?? id

	const report = (err: string | null, ok?: string) => {
		message = err ?? ok ?? null
		if (!err && ok) setTimeout(() => { if (message === ok) message = null }, 2500)
	}
	const num = (e: Event) => Number((e.currentTarget as HTMLInputElement).value)
	const editTrainer = async (id: string, patch: Record<string, unknown>) => report(await c.updateTrainer(id, patch))
	const editPokemon = async (p: PokemonRow, patch: Partial<PokemonRow>) => {
		if (patch.hp_max != null && p.hp_current > patch.hp_max) patch.hp_current = patch.hp_max
		report(await c.updatePokemon(p.id, patch))
	}
	const targets = () => checked.length ? checked : shownTrainers.map((t) => t.id)
	const award = async () => {
		const n = targets().length
		report(await c.award(targets(), { exp: bulkExp, money: bulkMoney, pokemonExp: bulkPokeExp }), `Awarded to ${n} trainer${n === 1 ? "" : "s"}.`)
		bulkExp = 0; bulkMoney = 0; bulkPokeExp = 0
	}
	const healSelected = async () => report(await c.heal(targets()), "Healed.")
	const addItem = async (e: SubmitEvent) => {
		e.preventDefault()
		const item = itemList.find((i) => i.name.toLowerCase() === newItem.trim().toLowerCase())
		if (!item || !trainer) return report("Pick an item from the list.")
		const have = c.inventoryOf(trainer.id).find((i) => i.item_id === item.id)?.quantity ?? 0
		report(await c.setItem(trainer.id, item.id, have + newQty), `Gave ${newQty} × ${item.name}.`)
		newItem = ""; newQty = 1
	}
	const removePokemon = async (p: PokemonRow) => {
		if (!confirm(`Release ${p.nickname || speciesName(p.species_id)}? (You can undo this from the log.)`)) return
		report(await c.deletePokemon(p.id))
	}
	const saveSettings = async (next: CampaignSettingsRow) => {
		report(await c.saveSettings(next), "Settings saved.")
		game.settings = { ...game.settings, ...next }
	}
	const ago = (iso: string) => {
		const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
		return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
	}
	type TradeSide = { pokemon?: string[], items?: { itemId: string, quantity: number }[], money?: number }
	let pendingTrades = $state<{ id: string, from_trainer: string, to_trainer: string, offer: TradeSide, request: TradeSide }[]>([])
	const loadTrades = async () => {
		if (!s.currentId) return
		const { data } = await db.from("campaign_trades").select("*").eq("campaign_id", s.currentId).eq("status", "accepted")
		pendingTrades = (data ?? []) as typeof pendingTrades
	}
	$effect(() => { void c.audit; void loadTrades() })
	const tradeText = (side: TradeSide) => [
		...(side.pokemon ?? []).map((id) => { const p = c.pokemon.find((x) => x.id === id); return p ? (p.nickname || speciesName(p.species_id)) : "a Pokémon" }),
		...(side.items ?? []).map((i) => `${i.quantity}× ${itemName(i.itemId)}`),
		...(side.money ? [`₽${side.money}`] : []),
	].join(", ") || "nothing"
	const approve = async (id: string, ok: boolean) => {
		const { error } = await db.rpc("approve_trade", { _trade: id, _approve: ok })
		report(error ? friendlyError(error) : null, ok ? "Trade approved." : "Trade declined.")
		await loadTrades()
		await c.reload()
	}
	const tableLabel: Record<string, string> = { campaign_trainers: "Trainer", campaign_pokemon: "Pokémon", campaign_inventory: "Bag" }
</script>

<div class="tabs-bar" role="tablist" aria-label="Console sections">
	<button role="tab" class="px" aria-selected={tab === "campaign"} onclick={() => tab = "campaign"}>Campaign</button>
	<button role="tab" class="px" aria-selected={tab === "encounters"} onclick={() => tab = "encounters"}>Encounters{#if encounterState.encounters.some((e) => e.status === "active")} <span class="live">●</span>{/if}</button>
	<button role="tab" class="px" aria-selected={tab === "shop"} onclick={() => tab = "shop"}>Shop &amp; Loot</button>
	<button role="tab" class="px" aria-selected={tab === "species"} onclick={() => tab = "species"}>Species</button>
	<button role="tab" class="px" aria-selected={tab === "world"} onclick={() => tab = "world"}>World</button>
	<button role="tab" class="px" aria-selected={tab === "import"} onclick={() => tab = "import"}>Backup &amp; Import</button>
</div>

{#if tab === "world"}
	<RegionTool />
{:else if tab === "shop"}
<div class="console">
	<section class="panel"><h2 class="panel-title">Shop</h2><ShopApp /></section>
	<section class="panel"><h2 class="panel-title">Loot</h2><LootApp /></section>
</div>
{:else if tab === "species"}
<div class="console">
	<section class="panel battle-col">
		<h2 class="panel-title">Custom species (Fakémon)</h2>
		<CustomSpeciesEditor />
	</section>
</div>
{:else if tab === "import"}
<div class="console">
	<section class="panel battle-col">
		<h2 class="panel-title">Campaign backup</h2>
		<CampaignBackup />
	</section>
	<section class="panel battle-col">
		<h2 class="panel-title">Import from Foundry</h2>
		<FoundryImport />
	</section>
</div>
{:else}

{#if tab === "encounters"}
{#if battle.view}
<div class="console">
	<section class="panel battle-col">
		<h2 class="panel-title">Battle <button class="btn ghost back" onclick={() => battle.open(null)}>◀ Back to encounter tools</button></h2>
		<div class="battle-wrap"><BattleScreen /></div>
	</section>
</div>
{:else}
<div class="console enc">
	<section class="panel encounter-gen">
		<h2 class="panel-title">Pokémon Encounter Generator</h2>
		{#key genKey}<EncounterGenerator initial={genConfig} />{/key}
	</section>
	<section class="panel saved-col">
		<h2 class="panel-title">Encounters</h2>
		<SavedEncounters onroll={rollTable} onrun={runBattle} />
	</section>
	<section class="panel npc-col">
		<h2 class="panel-title">Trainer Generator</h2>
		<NpcTrainerGenerator />
	</section>
</div>
{/if}
{:else}
<div class="console">
	{#if c.error}<p class="msg error">{c.error}</p>{/if}
	{#if message}<p class="msg" class:error={!/saved|Awarded|Healed|Gave/.test(message)}>{message}</p>{/if}

	<!-- Trainers -->
	<section class="panel trainers">
		<h2 class="panel-title">Trainers <span>{c.trainers.length}</span></h2>
		<div class="bulk">
			<span class="px lbl">{checked.length ? `${checked.length} selected` : filtered ? `All shown (${shownTrainers.length})` : "All trainers"}</span>
			<label>XP <input type="number" bind:value={bulkExp} /></label>
			<label>₽ <input type="number" bind:value={bulkMoney} /></label>
			<label>Party XP <input type="number" bind:value={bulkPokeExp} /></label>
			<button class="btn gold" onclick={award} disabled={!bulkExp && !bulkMoney && !bulkPokeExp}>Award</button>
			<button class="btn mint" onclick={healSelected}>Heal</button>
		</div>
		{#if settings.trainerLeveling === "milestone"}
			{@const top = Math.min(20, Math.max(1, ...c.trainers.filter((t) => t.owner_id).map((t) => t.level)) + 1)}
			<div class="milestone">
				{#if settings.milestoneUnlocked}
					<span>🔓 Players can level up to <b>Lv {settings.milestoneLevel ?? top}</b></span>
					<button class="btn ghost" onclick={() => saveSettings({ ...settings, milestoneLevel: Math.min(20, (settings.milestoneLevel ?? top) + 1) })}>+1 level</button>
					<label class="pkcap">Pokémon up to Lv
						<input type="number" min="2" max="20" placeholder="EXP" value={settings.pokemonMilestoneLevel ?? ""} aria-label="Pokémon can level up to (blank = EXP only)"
							onchange={(ev) => saveSettings({ ...settings, pokemonMilestoneLevel: ev.currentTarget.value === "" ? null : Math.max(2, Math.min(20, Number(ev.currentTarget.value))) })} />
					</label>
					{#if settings.pokemonMilestoneLevel}<button class="btn ghost" onclick={() => saveSettings({ ...settings, pokemonMilestoneLevel: Math.min(20, (settings.pokemonMilestoneLevel ?? 1) + 1) })}>+1 Pokémon level</button>{/if}
					<button class="btn" onclick={() => saveSettings({ ...settings, milestoneUnlocked: false })}>🔒 Lock level-ups</button>
				{:else}
					<span>🔒 Trainer and Pokémon level-ups are locked (milestones)</span>
					<button class="btn gold" onclick={() => saveSettings({ ...settings, milestoneUnlocked: true, milestoneLevel: top })}>🔓 Unlock level-ups to Lv {top}</button>
				{/if}
			</div>
		{/if}
		<div class="filter">
			<div class="seg" role="radiogroup" aria-label="Show trainers">
				{#each [["all", "All"], ["players", "Players"], ["npcs", "NPCs"]] as const as [k, label] (k)}
					<button role="radio" aria-checked={who === k} class:on={who === k} onclick={() => who = k}>{label} <small>{k === "all" ? c.trainers.length : c.trainers.filter((t) => (k === "players") === !!t.owner_id).length}</small></button>
				{/each}
			</div>
			<input type="search" bind:value={findName} placeholder="Find a trainer…" aria-label="Find a trainer by name" />
			{#if who === "npcs"}<button class="btn ghost danger-btn" disabled={!unusedNpcs.length} onclick={deleteUnusedNpcs} title="NPCs not used by any prepared or live encounter">🗑 Delete unused NPCs ({unusedNpcs.length})</button>{/if}
		</div>
		<div class="table-wrap scroll">
			<table>
				<thead>
					<tr>
						<th><input type="checkbox" aria-label="Select all" checked={allChecked} onchange={() => checked = allChecked ? checked.filter((id) => !shownTrainers.some((t) => t.id === id)) : [...new Set([...checked, ...shownTrainers.map((t) => t.id)])]} /></th>
						<th>Trainer</th><th>Player</th><th>Party</th><th title="Party size (blank = campaign default)">Slots</th><th>Lv</th><th>XP</th><th>₽</th><th></th>
					</tr>
				</thead>
				<tbody>
					{#each shownTrainers as t (t.id)}
						<tr class:sel={t.id === selectedTrainer} onclick={() => selectedTrainer = t.id}>
							<td onclick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="Select {t.name}" bind:group={checked} value={t.id} /></td>
							<td><input class="txt" value={t.name} onchange={(e) => editTrainer(t.id, { name: e.currentTarget.value })} /></td>
							<td class="muted who">{#if trainerIcon(t.sheet)}<img class="ticon" src={trainerIcon(t.sheet)} alt="" width="28" height="28" />{/if}{c.ownerName(t)}</td>
							<td class="party">
								{#each c.pokemonOf(t.id).filter((p) => p.location === "party") as p (p.id)}
									<img class="sprite" src={spriteOf(game.species(p.species_id), p.shiny)} alt={speciesName(p.species_id)} title="{p.nickname || speciesName(p.species_id)} Lv{p.level}" width="32" height="32" />
								{/each}
							</td>
							<td><input class="n2" type="number" min="1" max="12" value={t.party_size ?? ""} placeholder={String(settings.partySize)} title="Party size for this trainer (blank = campaign default)" onchange={(e) => editTrainer(t.id, { party_size: e.currentTarget.value === "" ? null : num(e) })} /></td>
							<td><input class="n2" type="number" min="1" max="20" value={t.level} onchange={(e) => editTrainer(t.id, { level: num(e) })} /></td>
							<td><input class="n5" type="number" min="0" value={t.exp} onchange={(e) => editTrainer(t.id, { exp: num(e) })} /></td>
							<td><input class="n5" type="number" min="0" value={t.money} onchange={(e) => editTrainer(t.id, { money: num(e) })} /></td>
							<td onclick={(e) => e.stopPropagation()}>
								{#if !t.owner_id}
									<button class="btn ghost xsdel" disabled={npcsBusy.includes(t.id)} title={npcsBusy.includes(t.id) ? "Used by a prepared or live encounter" : "Delete this NPC"} aria-label="Delete {t.name}" onclick={() => deleteNpc(t)}>🗑</button>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<!-- Selected trainer -->
	{#if trainer}
		<section class="panel detail">
			<h2 class="panel-title">{trainer.name}'s Pokémon <span>{c.pokemonOf(trainer.id).length}</span></h2>
			<div class="table-wrap scroll">
				<table>
					<thead><tr><th></th><th>Pokémon</th><th>Where</th><th>Lv</th><th>XP</th><th>HP</th><th>Max</th><th>Held</th><th>Status</th><th></th></tr></thead>
					<tbody>
						{#each c.pokemonOf(trainer.id) as p (p.id)}
							<tr>
								<td><img class="sprite" src={spriteOf(game.species(p.species_id), p.shiny)} alt="" width="40" height="40" /></td>
								<td>
									<input class="txt" value={p.nickname ?? ""} placeholder={speciesName(p.species_id)} onchange={(e) => editPokemon(p, { nickname: e.currentTarget.value.trim() || null })} />
									<small class="muted">{speciesName(p.species_id)}{p.shiny ? " ★" : ""} ·
										<select class="nature" value={p.nature} onchange={(e) => editPokemon(p, { nature: e.currentTarget.value })} aria-label="Nature">
											{#each NATURES_2024 as n (n)}<option value={n}>{n}</option>{/each}
										</select>
									</small>
								</td>
								<td class="muted">{p.location === "party" ? "Party" : (trainer.box_names[p.box] ?? `Box ${p.box + 1}`)}</td>
								<td><input class="n2" type="number" min="1" max="20" value={p.level} onchange={(e) => editPokemon(p, { level: num(e) })} /></td>
								<td><input class="n5" type="number" min="0" value={p.exp} onchange={(e) => editPokemon(p, { exp: num(e) })} /></td>
								<td><input class="n3" type="number" min="0" max={p.hp_max} value={p.hp_current} onchange={(e) => editPokemon(p, { hp_current: num(e) })} /></td>
								<td><input class="n3" type="number" min="1" value={p.hp_max} onchange={(e) => editPokemon(p, { hp_max: num(e) })} /></td>
								<td>
									<select value={p.held_item_id ?? ""} onchange={(e) => editPokemon(p, { held_item_id: e.currentTarget.value || null })}>
										<option value="">—</option>
										{#each itemList as it (it.id)}<option value={it.id}>{it.name}</option>{/each}
									</select>
								</td>
								<td><input class="txt sm" value={p.status.join(", ")} placeholder="—" onchange={(e) => editPokemon(p, { status: e.currentTarget.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) })} /></td>
								<td><button class="btn ghost small" onclick={() => removePokemon(p)} aria-label="Release">✕</button></td>
							</tr>
						{:else}
							<tr><td colspan="10" class="muted center">No Pokémon yet. Use “Give Pokémon” on the board.</td></tr>
						{/each}
					</tbody>
				</table>
			</div>

			<h3 class="px sub">Bag</h3>
			<ul class="bag">
				{#each c.inventoryOf(trainer.id) as i (i.item_id)}
					<li>
						<span>{itemName(i.item_id)}</span>
						<button class="btn ghost small" onclick={async () => report(await c.setItem(trainer!.id, i.item_id, i.quantity - 1))} aria-label="One fewer">−</button>
						<span class="px qty">{i.quantity}</span>
						<button class="btn ghost small" onclick={async () => report(await c.setItem(trainer!.id, i.item_id, i.quantity + 1))} aria-label="One more">+</button>
					</li>
				{:else}
					<li class="muted">Empty</li>
				{/each}
			</ul>
			<form class="add" onsubmit={addItem}>
				<input list="console-items" bind:value={newItem} placeholder="Give item…" aria-label="Item" required />
				<input type="number" min="1" bind:value={newQty} class="n3" aria-label="Quantity" />
				<button class="btn mint">Give</button>
				<datalist id="console-items">{#each itemList as it (it.id)}<option value={it.name}></option>{/each}</datalist>
			</form>
		</section>
	{/if}

	<!-- Trades waiting for the DM -->
	{#if pendingTrades.length}
		<section class="panel trades-col">
			<h2 class="panel-title">Trades to approve</h2>
			<ul class="tlist">
				{#each pendingTrades as t (t.id)}
					<li>
						<span>{c.trainers.find((x) => x.id === t.from_trainer)?.name} ⇄ {c.trainers.find((x) => x.id === t.to_trainer)?.name}: {tradeText(t.offer)} for {tradeText(t.request)}</span>
						<button class="btn mint small" onclick={() => approve(t.id, true)}>Approve</button>
						<button class="btn ghost small" onclick={() => approve(t.id, false)}>Decline</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<!-- Audit log -->
	<section class="panel log">
		<h2 class="panel-title">Change log</h2>
		<ol class="entries scroll">
			{#each c.audit as a (a.id)}
				<li class:undone={a.undone_at}>
					<span class="when muted">{ago(a.at)}</span>
					<span class="what">
						<b>{a.actor ? (c.names[a.actor] ?? "?") : "System"}</b>
						<span class="chip kind">{tableLabel[a.table_name]} {a.action === "INSERT" ? "added" : a.action === "DELETE" ? "removed" : "edited"}</span>
						{a.summary}
					</span>
					<button class="btn ghost small" disabled={!!a.undone_at} onclick={async () => report(await c.undo(a.id))}>{a.undone_at ? "Undone" : "Undo"}</button>
				</li>
			{:else}
				<li class="muted">No changes yet.</li>
			{/each}
		</ol>
	</section>

	<!-- Settings -->
	<section class="panel settings">
		<h2 class="panel-title">Campaign settings</h2>
		{#key s.currentId}<SettingsForm initial={settings} onsave={saveSettings} />{/key}
	</section>
</div>

{/if}
{/if}

<style>
	.tabs-bar { display: flex; gap: 0; padding: 12px 16px 0; max-width: 1500px; width: 100%; margin: 0 auto; }
	.tabs-bar button { all: unset; cursor: pointer; font-size: 11px; padding: 10px 16px; color: var(--g-muted); border-bottom: 3px solid transparent; }
	.tabs-bar button[aria-selected="true"] { color: var(--g-text); border-bottom-color: var(--g-red); }
	.tabs-bar button:focus-visible { outline: 2px solid var(--g-gold); }
	.live { color: var(--g-mint); }
	.battle-col { grid-column: 1 / -1; }
	.battle-wrap { padding: 10px; min-height: 640px; display: flex; flex-direction: column; }
	.back { min-height: 30px; padding: 4px 10px; font-size: 8px; }
	.enc .encounter-gen { grid-column: 1; grid-row: 1 / span 2; }
	.enc .saved-col { grid-column: 2; }
	.enc .npc-col { grid-column: 2; }
	.console {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
		grid-auto-rows: min-content;
		gap: 16px;
		padding: 16px;
		max-width: 1500px;
		width: 100%;
		margin: 0 auto;
		overflow-y: auto;
		flex: 1;
		min-height: 0;
	}
	.trainers, .detail { grid-column: 1; }
	.filter { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 0 12px 8px; }
	.filter input { flex: 1; min-width: 140px; min-height: 34px; }
	.seg { display: flex; border: 2px solid var(--g-edge); border-radius: 6px; overflow: hidden; }
	.seg button { all: unset; cursor: pointer; padding: 6px 12px; font-size: 13px; background: var(--g-panel-2); color: var(--g-muted); }
	.seg button.on { background: var(--g-red); color: #fff; }
	.seg button small { opacity: 0.75; }
	.danger-btn { min-height: 34px; padding: 4px 10px; font-size: 8px; color: #ffb3a8; }
	.xsdel { min-height: 28px; padding: 2px 8px; font-size: 13px; }
	.seg button:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }
	.log { grid-column: 2; grid-row: 1 / span 2; max-height: 720px; display: flex; flex-direction: column; }
	.settings { grid-column: 2; }
	.trades-col { grid-column: 1 / -1; }
	.tlist { list-style: none; margin: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
	.tlist li { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
	.tlist span { flex: 1; }
	@media (max-width: 1000px) {
		.console { grid-template-columns: minmax(0, 1fr); padding: 12px; }
		.trainers, .detail, .log, .settings, .enc .encounter-gen, .enc .saved-col, .enc .npc-col { grid-column: 1; grid-row: auto; }
	}
	.msg { grid-column: 1 / -1; margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-mint); color: #0d2a1e; }
	.msg.error { background: var(--g-red-dark); color: #fff; }

	.bulk { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 12px; border-bottom: 2px solid var(--g-edge); }
	.bulk label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--g-muted); }
	.bulk input { width: 80px; }
	.lbl { font-size: 8px; color: var(--g-gold); margin-right: auto; }
	.milestone { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 2px solid var(--g-edge); background: color-mix(in srgb, var(--g-gold) 10%, var(--g-panel)); }
	.milestone span { margin-right: auto; }
	.pkcap { display: flex; align-items: center; gap: 6px; }
	.pkcap input { width: 64px; }

	.table-wrap { overflow-x: auto; }
	table { width: 100%; border-collapse: collapse; font-size: 14px; }
	th { text-align: left; font-family: var(--g-pixel); font-size: 7px; text-transform: uppercase; color: var(--g-muted); padding: 8px 6px; border-bottom: 2px solid var(--g-edge); white-space: nowrap; }
	td { padding: 4px 6px; border-bottom: 1px solid var(--g-line); vertical-align: middle; }
	tbody tr { cursor: pointer; }
	tbody tr:hover { background: var(--g-panel-2); }
	tr.sel { background: color-mix(in srgb, var(--g-red) 14%, var(--g-panel)); }
	td input, td select { min-height: 32px; padding: 4px 6px; }
	.txt { width: 100%; min-width: 90px; }
	.txt.sm { min-width: 70px; }
	.n2 { width: 56px; } .n3 { width: 68px; } .n5 { width: 92px; }
	.party { white-space: nowrap; }
	.who { white-space: nowrap; }
	.ticon { width: 28px; height: 28px; vertical-align: middle; image-rendering: pixelated; margin-right: 4px; }
	.party img { width: 32px; height: 32px; }
	td small { display: block; font-size: 12px; }
	select.nature { min-height: 24px; padding: 0 4px; font-size: 12px; margin-top: 2px; }
	.muted { color: var(--g-muted); }
	.center { text-align: center; padding: 16px; }
	.small { min-height: 30px; padding: 4px 8px; font-size: 9px; }

	.sub { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 14px 12px 8px; }
	.bag { list-style: none; margin: 0; padding: 0 12px; display: flex; flex-wrap: wrap; gap: 6px; }
	.bag li { display: flex; align-items: center; gap: 6px; padding: 4px 4px 4px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.qty { font-size: 9px; min-width: 2ch; text-align: center; }
	.add { display: flex; gap: 8px; padding: 10px 12px 12px; flex-wrap: wrap; }
	.add input:first-child { flex: 1; min-width: 160px; }

	.entries { list-style: none; margin: 0; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; flex: 1; min-height: 0; }
	.entries li { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--g-line); }
	.entries li.undone .what { text-decoration: line-through; opacity: 0.6; }
	.when { width: 3ch; flex: none; font-size: 12px; }
	.what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
	.kind { background: var(--g-panel-3); margin: 0 4px; }

</style>
