<script lang="ts">
	// DM: generate an original overworld region from a seed, look around it, save it. (Stage 1 of the overworld /
	// single-player mode; the tile editor and walking around come next.)
	import { onMount } from "svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { game } from "../store.svelte"
	import { generateRegion, REGION_SIZES, TILE_NAMES, tileAt, zoneAt, type Region, type RegionSize } from "../region/region"
	import { drawRegion } from "../region/render"

	type Saved = { id: string, name: string, size: string, seed: string, width: number, height: number, updated_at: string }

	let name = $state("New Region")
	let size = $state<RegionSize>("compact")
	let seed = $state(randomSeed())
	let region = $state<Region | null>(null)
	let savedId = $state<string | null>(null)
	let saved = $state<Saved[]>([])
	let zoom = $state(6)
	let hover = $state<string | null>(null)
	let busy = $state(false)
	let msg = $state<string | null>(null)
	let canvas = $state<HTMLCanvasElement>()

	function randomSeed() { return Math.random().toString(36).slice(2, 8) }

	const campaignId = () => game.ctx?.campaignId ?? null

	async function loadSaved() {
		const id = campaignId()
		if (!id) return
		const { data, error } = await db.from("campaign_regions").select("id, name, size, seed, width, height, updated_at").eq("campaign_id", id).order("updated_at", { ascending: false })
		if (error) { msg = friendlyError(error); return }
		saved = (data ?? []) as Saved[]
	}
	onMount(loadSaved)

	function generate() {
		region = generateRegion({ seed: seed.trim() || randomSeed(), size, name })
		savedId = null
		msg = null
	}
	$effect(() => { if (canvas && region) drawRegion(canvas, region, zoom) })

	async function save() {
		const id = campaignId()
		if (!region || !id) return
		busy = true
		const row = { campaign_id: id, name: name.trim() || region.name, seed: region.seed, size: region.size, width: region.width, height: region.height, tiles: region.tiles,
			meta: { towns: region.towns, routes: region.routes }, updated_at: new Date().toISOString() }
		const r = savedId
			? await db.from("campaign_regions").update(row).eq("id", savedId).select("id").single()
			: await db.from("campaign_regions").insert(row).select("id").single()
		busy = false
		if (r.error) { msg = friendlyError(r.error); return }
		savedId = r.data.id as string
		msg = `Saved "${row.name}".`
		await loadSaved()
	}

	async function open(s: Saved) {
		const { data, error } = await db.from("campaign_regions").select("*").eq("id", s.id).single()
		if (error) { msg = friendlyError(error); return }
		const meta = (data.meta ?? {}) as Pick<Region, "towns" | "routes">
		region = { name: data.name, seed: data.seed, size: data.size as RegionSize, width: data.width, height: data.height, tiles: data.tiles, towns: meta.towns ?? [], routes: meta.routes ?? [] }
		name = data.name; seed = data.seed; size = data.size as RegionSize; savedId = s.id; msg = null
	}

	async function remove(s: Saved) {
		if (!confirm(`Delete the region "${s.name}"? This can't be undone.`)) return
		const { error } = await db.from("campaign_regions").delete().eq("id", s.id)
		if (error) { msg = friendlyError(error); return }
		if (savedId === s.id) { savedId = null; region = null }
		await loadSaved()
	}

	function onMove(ev: PointerEvent) {
		if (!region || !canvas) return
		const b = canvas.getBoundingClientRect()
		const x = Math.floor((ev.clientX - b.left) / (b.width / region.width)), y = Math.floor((ev.clientY - b.top) / (b.height / region.height))
		const t = tileAt(region, x, y)
		if (!t) { hover = null; return }
		const z = zoneAt(region, x, y)
		hover = `${TILE_NAMES[t]} (${x}, ${y})${z ? ` · ${z.kind === "town" ? z.town.name : `${z.route.name}: ${biomeName(z.route.biome)}, Lv ${z.route.minLevel}–${z.route.maxLevel}`}` : ""}`
	}
	const biomeName = (id: string) => game.data?.biomes.find((b) => b.id === id)?.name ?? id
	const townName = (id: string) => region?.towns.find((t) => t.id === id)?.name ?? id
</script>

<section class="region">
	<div class="panel gen">
		<h2 class="panel-title">World: region generator</h2>
		<p class="hint">Builds an original region from a seed: towns, routes, forests, caves and coast. The same seed always gives the same region. Editing tiles and walking around come next.</p>
		<div class="row">
			<label>Name <input bind:value={name} maxlength="80" /></label>
			<label>Size
				<select bind:value={size}>{#each Object.entries(REGION_SIZES) as [id, s] (id)}<option value={id}>{s.label}</option>{/each}</select>
			</label>
			<label>Seed <span class="seed"><input bind:value={seed} maxlength="40" /><button class="btn ghost sm" onclick={() => seed = randomSeed()} title="New random seed" aria-label="New random seed">🎲</button></span></label>
			<button class="btn red" onclick={generate}>Generate</button>
			{#if region}<button class="btn mint" disabled={busy} onclick={save}>{savedId ? "Save changes" : "Save region"}</button>{/if}
		</div>
		{#if msg}<p class="msg">{msg}</p>{/if}
		{#if saved.length}
			<ul class="saved">
				{#each saved as s (s.id)}
					<li class:on={s.id === savedId}>
						<button class="link" onclick={() => open(s)}><b>{s.name}</b> <small>{REGION_SIZES[s.size as RegionSize]?.label ?? s.size} · seed {s.seed}</small></button>
						<button class="btn ghost xs" onclick={() => remove(s)} aria-label="Delete {s.name}">🗑</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	{#if region}
		<div class="panel view">
			<div class="bar">
				<b>{region.name}</b>
				<span class="hint">{region.width}×{region.height} tiles · {region.towns.length} towns · {region.routes.length} routes</span>
				<label class="zoom">Zoom
					<select bind:value={zoom}>{#each [3, 4, 6, 8, 12, 16] as z (z)}<option value={z}>{z}px</option>{/each}</select>
				</label>
			</div>
			<div class="scroller">
				<div class="mapwrap">
					<canvas bind:this={canvas} onpointermove={onMove} onpointerleave={() => hover = null} aria-label="Region map"></canvas>
					{#each region.towns as t (t.id)}
						<span class="label px" class:league={t.league} style:left="{(t.x + t.w / 2) * zoom}px" style:top="{(t.y - 0.6) * zoom}px">{t.name}{t.gym ? " ★" : ""}</span>
					{/each}
				</div>
			</div>
			<p class="hover">{hover ?? "Point at the map to see what's there."}</p>
		</div>

		<div class="panel lists">
			<div>
				<h3 class="px">Towns (in order)</h3>
				<ol>{#each region.towns as t (t.id)}<li>{t.name}{t.order === 0 ? " (home)" : ""}{t.gym ? " · Gym" : ""}{t.league ? " · League" : ""}</li>{/each}</ol>
			</div>
			<div>
				<h3 class="px">Routes: wild Pokémon</h3>
				<ul>{#each region.routes as r (r.id)}<li><b>{r.name}</b> {townName(r.from)} → {townName(r.to)} · {biomeName(r.biome)} · Lv {r.minLevel}–{r.maxLevel}</li>{/each}</ul>
			</div>
		</div>
	{/if}
</section>

<style>
	.region { display: flex; flex-direction: column; gap: 12px; padding: 12px; }
	.gen, .view, .lists { padding: 12px; }
	.hint { color: var(--g-muted); font-size: 13px; margin: 4px 0; }
	.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-top: 8px; }
	.row label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--g-muted); }
	.seed { display: flex; gap: 4px; }
	.seed input { width: 110px; }
	.msg { margin: 8px 0 0; color: var(--g-gold); }
	.saved { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.saved li { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 2px solid var(--g-edge); border-radius: 4px; background: var(--g-panel-2); }
	.saved li.on { border-color: var(--g-gold); }
	.saved .link { all: unset; cursor: pointer; flex: 1; color: var(--g-text); }
	.saved small { color: var(--g-muted); }
	.bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; }
	.zoom { margin-left: auto; display: flex; gap: 6px; align-items: center; font-size: 13px; }
	.scroller { overflow: auto; max-height: 70vh; border: 2px solid var(--g-edge); border-radius: 4px; background: #0c0e16; }
	.mapwrap { position: relative; width: max-content; }
	canvas { display: block; image-rendering: pixelated; cursor: crosshair; }
	.label { position: absolute; transform: translate(-50%, -100%); white-space: nowrap; pointer-events: none; font-size: 8px; color: #fff; background: rgb(20 24 38 / 0.85); padding: 2px 5px; border-radius: 3px; }
	.label.league { color: var(--g-gold); }
	.hover { margin: 6px 0 0; font-size: 13px; color: var(--g-muted); min-height: 1.4em; }
	.lists { display: grid; grid-template-columns: 1fr 2fr; gap: 16px; }
	.lists h3 { font-size: 9px; color: var(--g-muted); margin: 0 0 6px; }
	.lists ol, .lists ul { margin: 0; padding-left: 18px; font-size: 14px; display: flex; flex-direction: column; gap: 3px; }
	@media (max-width: 760px) { .lists { grid-template-columns: 1fr; } }
</style>
