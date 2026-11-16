<script lang="ts">
	// DM: generate an original overworld region from a seed, then edit it (stage 2): paint tiles, flood-fill,
	// move / add / remove towns, switch gyms on and off, reorder towns, and set each route's wild-Pokémon zone.
	// Walking around comes in stage 3.
	import { onMount } from "svelte"
	import { campaignDb as db, friendlyError } from "../supabase"
	import { game } from "../store.svelte"
	import {
		addTown, fill, generateRegion, moveTown, paint, REGION_SIZES, removeTown, setTownGym, TILE_NAMES, TILES, tileAt, zoneAt,
		type Region, type RegionSize, type Route, type Tile,
	} from "../region/region"
	import { drawRegion, drawTile } from "../region/render"
	import { world } from "../world.svelte"
	import { generateAreas } from "../region/area"

	type Saved = { id: string, name: string, size: string, seed: string, width: number, height: number, updated_at: string }
	type Tool = "look" | "paint" | "fill" | "move" | "add"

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
	// editor
	let tool = $state<Tool>("look")
	let paintTile = $state<Tile>("T")
	let brush = $state(1)
	let selectedTown = $state<string | null>(null)
	let history = $state<Region[]>([])
	let dirty = $state(false)
	let painting = false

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

	const confirmDiscard = () => !dirty || confirm("You have unsaved changes to this region. Discard them?")

	function generate() {
		if (!confirmDiscard()) return
		region = generateRegion({ seed: seed.trim() || randomSeed(), size, name })
		savedId = null; msg = null; history = []; dirty = false; selectedTown = null; tool = "look"
	}

	// redraw at most once per frame
	let frame = 0
	$effect(() => {
		const r = region, c = canvas, z = zoom
		if (!r || !c) return
		cancelAnimationFrame(frame)
		frame = requestAnimationFrame(() => drawRegion(c, r, z))
	})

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
		// every town and route gets its own walkable map, rebuilt from the region on each save
		const areas = generateAreas(region)
		const err = await world.saveAreas(savedId, areas)
		dirty = false
		msg = err ? `Saved "${row.name}", but the town / route maps failed: ${err}` : `Saved "${row.name}" with ${areas.length} town and route maps.`
		await loadSaved()
	}

	async function open(s: Saved) {
		if (!confirmDiscard()) return
		const { data, error } = await db.from("campaign_regions").select("*").eq("id", s.id).single()
		if (error) { msg = friendlyError(error); return }
		const meta = (data.meta ?? {}) as Pick<Region, "towns" | "routes">
		region = { name: data.name, seed: data.seed, size: data.size as RegionSize, width: data.width, height: data.height, tiles: data.tiles, towns: meta.towns ?? [], routes: meta.routes ?? [] }
		name = data.name; seed = data.seed; size = data.size as RegionSize; savedId = s.id; msg = null
		history = []; dirty = false; selectedTown = null; tool = "look"
	}

	async function remove(s: Saved) {
		if (!confirm(`Delete the region "${s.name}"? This can't be undone.`)) return
		const { error } = await db.from("campaign_regions").delete().eq("id", s.id)
		if (error) { msg = friendlyError(error); return }
		if (savedId === s.id) { savedId = null; region = null; dirty = false }
		await loadSaved()
	}

	// ---- editing
	/** apply an edit, remembering the previous state for Undo */
	function change(next: Region) {
		if (!region || next === region) return
		history = [...history.slice(-49), region]
		region = next
		dirty = true
	}
	function undo() {
		if (!history.length) return
		region = history.at(-1)!
		history = history.slice(0, -1)
		dirty = true
	}
	const cellOf = (ev: PointerEvent): [number, number] | null => {
		if (!region || !canvas) return null
		const b = canvas.getBoundingClientRect()
		const x = Math.floor((ev.clientX - b.left) / (b.width / region.width)), y = Math.floor((ev.clientY - b.top) / (b.height / region.height))
		return x >= 0 && y >= 0 && x < region.width && y < region.height ? [x, y] : null
	}
	const townAtCell = (x: number, y: number) => region?.towns.find((t) => x >= t.x - 1 && y >= t.y - 1 && x <= t.x + t.w && y <= t.y + t.h)

	function onDown(ev: PointerEvent) {
		const c = cellOf(ev)
		if (!region || !c) return
		const [x, y] = c
		if (tool === "paint") {
			painting = true
			canvas?.setPointerCapture(ev.pointerId)
			change(paint(region, x, y, paintTile, brush))
		} else if (tool === "fill") {
			change(fill(region, x, y, paintTile))
		} else if (tool === "move" && selectedTown) {
			change(moveTown(region, selectedTown, x, y)); tool = "look"
		} else if (tool === "add") {
			const next = addTown(region, x, y, newTownName())
			change(next); selectedTown = next.towns.at(-1)!.id; tool = "look"
		} else {
			selectedTown = townAtCell(x, y)?.id ?? null
		}
	}
	function onMove(ev: PointerEvent) {
		const c = cellOf(ev)
		if (!region || !c) { hover = null; return }
		const [x, y] = c
		if (painting && tool === "paint" && tileAt(region, x, y) !== paintTile) {
			// one Undo step per stroke: paint without pushing history again
			region = paint(region, x, y, paintTile, brush)
		}
		const t = tileAt(region, x, y)!
		const z = zoneAt(region, x, y)
		hover = `${TILE_NAMES[t]} (${x}, ${y})${z ? ` · ${z.kind === "town" ? z.town.name : `${z.route.name}: ${biomeName(z.route.biome)}, Lv ${z.route.minLevel}–${z.route.maxLevel}`}` : ""}`
	}
	const onUp = () => { painting = false }

	const NEW_NAMES = ["Newbrook", "Stonehaven", "Mistvale", "Larkport", "Briarstead", "Glimmerdale", "Reedmoor", "Tidecrest"]
	const newTownName = () => NEW_NAMES.find((n) => !region?.towns.some((t) => t.name === n)) ?? `Town ${(region?.towns.length ?? 0) + 1}`

	// towns
	let town = $derived(region?.towns.find((t) => t.id === selectedTown) ?? null)
	function renameTown(id: string, value: string) {
		if (!region || !value.trim()) return
		change({ ...region, towns: region.towns.map((t) => t.id === id ? { ...t, name: value.trim().slice(0, 40) } : t) })
	}
	function reorderTown(id: string, d: -1 | 1) {
		if (!region) return
		const list = [...region.towns], i = list.findIndex((t) => t.id === id), j = i + d
		if (i < 0 || j < 0 || j >= list.length) return
		;[list[i], list[j]] = [list[j], list[i]]
		change({ ...region, towns: list.map((t, k) => ({ ...t, order: k })) })
	}
	function deleteTown(id: string) {
		if (!region) return
		const t = region.towns.find((x) => x.id === id)
		if (!t || !confirm(`Remove ${t.name}? Its square becomes grass; the routes to it stay.`)) return
		change(removeTown(region, id)); selectedTown = null
	}

	// routes (wild-Pokémon zones)
	function editRoute(id: string, patch: Partial<Route>) {
		if (!region) return
		change({ ...region, routes: region.routes.map((r) => {
			if (r.id !== id) return r
			const next = { ...r, ...patch }
			next.minLevel = Math.max(1, Math.min(20, Math.round(next.minLevel)))
			next.maxLevel = Math.max(next.minLevel, Math.min(20, Math.round(next.maxLevel)))
			return next
		}) })
	}

	const biomeName = (id: string) => game.data?.biomes.find((b) => b.id === id)?.name ?? id
	const townName = (id: string) => region?.towns.find((t) => t.id === id)?.name ?? "(removed town)"

	/** palette swatches drawn with the same tile art */
	function swatch(node: HTMLCanvasElement, code: Tile) {
		const s = 24
		node.width = s; node.height = s
		const g = node.getContext("2d")!
		g.imageSmoothingEnabled = false
		drawTile(g, { name: "", seed: "", size: "compact", width: 1, height: 1, tiles: code, towns: [], routes: [] }, 0, 0, s)
	}

	function onKey(ev: KeyboardEvent) {
		if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z" && region && !(ev.target instanceof HTMLInputElement)) { ev.preventDefault(); undo() }
	}
</script>

<svelte:window onkeydown={onKey} onbeforeunload={(ev) => { if (dirty) ev.preventDefault() }} />

<section class="region">
	<div class="panel gen">
		<h2 class="panel-title">World: region generator &amp; editor</h2>
		<p class="hint">Builds an original region from a seed (towns, routes, forests, caves, coast), which you can then paint and rearrange. The same seed always gives the same starting region.</p>
		<div class="row">
			<label>Name <input bind:value={name} maxlength="80" oninput={() => { if (region) dirty = true }} /></label>
			<label>Size
				<select bind:value={size}>{#each Object.entries(REGION_SIZES) as [id, s] (id)}<option value={id}>{s.label}</option>{/each}</select>
			</label>
			<label>Seed <span class="seed"><input bind:value={seed} maxlength="40" /><button class="btn ghost sm" onclick={() => seed = randomSeed()} title="New random seed" aria-label="New random seed">🎲</button></span></label>
			<button class="btn red" onclick={generate}>Generate</button>
			{#if region}<button class="btn mint" disabled={busy || (!dirty && !!savedId)} onclick={save}>{savedId ? (dirty ? "Save changes" : "Saved") : "Save region"}</button>{/if}
		</div>
		{#if msg}<p class="msg">{msg}</p>{/if}
		<div class="live">
			<label class="switch"><input type="checkbox" checked={world.enabled} onchange={async (ev) => { const on = ev.currentTarget.checked; if (!on && !confirm("Hide the World from players? Anyone walking around is taken out of it.")) { ev.currentTarget.checked = true; return } msg = await world.setEnabled(on) ?? (on ? "Players can now see 🧭 World." : "The World is hidden from players.") }} />
				<b>Players can use the World</b> <small>{world.enabled ? "(on: players see 🧭 World)" : "(off: hidden from players)"}</small></label>
			{#if world.regionId}
				<span>🧭 Open for players: <b>{saved.find((x) => x.id === world.regionId)?.name ?? world.region?.name ?? "a region"}</b></span>
				<label>Wild Pokémon chance per step in grass / caves / swamp
					<span class="rate"><input type="number" min="0" max="100" value={world.encounterRate} onchange={(ev) => world.setRate(Number(ev.currentTarget.value))} />%</span>
				</label>
				<button class="btn ghost sm" onclick={() => world.setActive(null)}>Close the region</button>
			{:else}
				<span class="hint">No region is open for players. Save one, then open it.</span>
			{/if}
			{#if savedId && savedId !== world.regionId}
				<button class="btn gold sm" disabled={dirty} title={dirty ? "Save your changes first" : ""} onclick={async () => { msg = await world.setActive(savedId) ?? (world.enabled ? "Players can now open 🧭 World." : "Opened. Tick \"Players can use the World\" when you want them to see it.") }}>🧭 Open this region for players</button>
			{/if}
		</div>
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
				<b>{region.name}</b>{#if dirty}<span class="px unsaved">unsaved</span>{/if}
				<span class="hint">{region.width}×{region.height} tiles · {region.towns.length} towns · {region.routes.length} routes</span>
				<label class="zoom">Zoom
					<select bind:value={zoom}>{#each [3, 4, 6, 8, 12, 16] as z (z)}<option value={z}>{z}px</option>{/each}</select>
				</label>
			</div>

			<div class="tools" role="toolbar" aria-label="Editing tools">
				{#each [["look", "👆 Select"], ["paint", "🖌 Paint"], ["fill", "🪣 Fill"], ["add", "➕ Add town"]] as const as [id, label] (id)}
					<button class="tool" class:on={tool === id} aria-pressed={tool === id} onclick={() => tool = id}>{label}</button>
				{/each}
				{#if tool === "paint"}
					<label class="brush">Brush <select bind:value={brush}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label>
				{/if}
				<button class="tool" disabled={!history.length} onclick={undo} title="Undo (Ctrl+Z)">↶ Undo</button>
			</div>
			{#if tool === "paint" || tool === "fill"}
				<div class="palette" role="radiogroup" aria-label="Tile to paint">
					{#each TILES as code (code)}
						<button class="sw" class:on={paintTile === code} role="radio" aria-checked={paintTile === code} title={TILE_NAMES[code]} onclick={() => paintTile = code}>
							<canvas use:swatch={code} width="24" height="24"></canvas><span>{TILE_NAMES[code]}</span>
						</button>
					{/each}
				</div>
			{/if}
			{#if tool === "add"}<p class="hint">Click the map where the new town should go.</p>{/if}
			{#if tool === "move"}<p class="hint">Click the map where {town?.name ?? "the town"} should move to.</p>{/if}

			<div class="scroller">
				<div class="mapwrap">
					<canvas bind:this={canvas} class="tool-{tool}" onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp} onpointerleave={() => { hover = null }} aria-label="Region map"></canvas>
					{#each region.towns as t (t.id)}
						<span class="label px" class:league={t.league} class:sel={t.id === selectedTown} style:left="{(t.x + t.w / 2) * zoom}px" style:top="{(t.y - 0.6) * zoom}px">{t.name}{t.gym ? " ★" : ""}</span>
						{#if t.id === selectedTown}<span class="selbox" style:left="{t.x * zoom}px" style:top="{t.y * zoom}px" style:width="{t.w * zoom}px" style:height="{t.h * zoom}px"></span>{/if}
					{/each}
				</div>
			</div>
			<p class="hover">{hover ?? "Point at the map to see what's there. With Select, click a town to edit it."}</p>
		</div>

		<div class="panel lists">
			<div>
				<h3 class="px">Towns (in visiting order)</h3>
				<ol class="towns">
					{#each region.towns as t, i (t.id)}
						<li class:sel={t.id === selectedTown}>
							<button class="link" onclick={() => selectedTown = t.id}>{t.name}</button>
							<small>{i === 0 ? "home" : ""}{t.gym ? "Gym" : ""}{t.league ? "League" : ""}</small>
						</li>
					{/each}
				</ol>
				{#if town}
					<div class="townedit">
						<label>Name <input value={town.name} maxlength="40" onchange={(ev) => renameTown(town!.id, ev.currentTarget.value)} /></label>
						{#if !town.league}<label class="check"><input type="checkbox" checked={town.gym} onchange={(ev) => change(setTownGym(region!, town!.id, ev.currentTarget.checked))} /> Has a gym</label>{/if}
						<div class="btns">
							<button class="btn ghost sm" disabled={town.order === 0} onclick={() => reorderTown(town!.id, -1)}>▲ Earlier</button>
							<button class="btn ghost sm" disabled={town.order === region.towns.length - 1} onclick={() => reorderTown(town!.id, 1)}>▼ Later</button>
							<button class="btn ghost sm" onclick={() => tool = "move"}>✥ Move</button>
							<button class="btn ghost sm danger" onclick={() => deleteTown(town!.id)}>🗑 Remove</button>
						</div>
					</div>
				{/if}
			</div>
			<div>
				<h3 class="px">Routes: wild Pokémon</h3>
				<table class="routes">
					<thead><tr><th>Route</th><th>Between</th><th>Wild Pokémon from</th><th>Levels</th></tr></thead>
					<tbody>
						{#each region.routes as r (r.id)}
							<tr>
								<td><input class="rname" value={r.name} maxlength="40" aria-label="Route name" onchange={(ev) => editRoute(r.id, { name: ev.currentTarget.value.trim() || r.name })} /></td>
								<td class="between">{townName(r.from)} → {townName(r.to)}</td>
								<td><select value={r.biome} aria-label="{r.name} biome" onchange={(ev) => editRoute(r.id, { biome: ev.currentTarget.value })}>
									{#each game.data?.biomes ?? [] as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
								</select></td>
								<td class="lv">
									<input type="number" min="1" max="20" value={r.minLevel} aria-label="{r.name} lowest level" onchange={(ev) => editRoute(r.id, { minLevel: Number(ev.currentTarget.value) })} />–<input type="number" min="1" max="20" value={r.maxLevel} aria-label="{r.name} highest level" onchange={(ev) => editRoute(r.id, { maxLevel: Number(ev.currentTarget.value) })} />
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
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
	.live { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 10px; padding: 8px 10px; border: 2px dashed var(--g-edge); border-radius: 4px; }
	.live label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--g-muted); }
	.live .switch { color: var(--g-text); flex-basis: 100%; }
	.live .switch small { color: var(--g-muted); }
	.rate input { width: 60px; }
	.saved { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.saved li { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 2px solid var(--g-edge); border-radius: 4px; background: var(--g-panel-2); }
	.saved li.on { border-color: var(--g-gold); }
	.link { all: unset; cursor: pointer; color: var(--g-text); }
	.saved .link { flex: 1; }
	.saved small { color: var(--g-muted); }
	.bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; }
	.unsaved { font-size: 8px; color: var(--g-gold); }
	.zoom { margin-left: auto; display: flex; gap: 6px; align-items: center; font-size: 13px; }
	.tools { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 8px; }
	.tool { padding: 6px 10px; border-radius: 4px; border: 2px solid var(--g-edge); background: var(--g-panel-2); color: var(--g-text); cursor: pointer; font: inherit; font-size: 13px; }
	.tool.on { border-color: var(--g-gold); background: var(--g-panel-3, #2a3048); }
	.tool:disabled { opacity: 0.45; cursor: default; }
	.brush { display: flex; gap: 6px; align-items: center; font-size: 13px; }
	.palette { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
	.sw { display: flex; align-items: center; gap: 6px; padding: 3px 8px 3px 3px; border-radius: 4px; border: 2px solid var(--g-edge); background: var(--g-panel-2); color: var(--g-text); cursor: pointer; font: inherit; font-size: 12px; }
	.sw.on { border-color: var(--g-gold); }
	.sw canvas { image-rendering: pixelated; border-radius: 2px; }
	.scroller { overflow: auto; max-height: 70vh; border: 2px solid var(--g-edge); border-radius: 4px; background: #0c0e16; }
	.mapwrap { position: relative; width: max-content; }
	canvas { display: block; image-rendering: pixelated; cursor: crosshair; touch-action: none; }
	canvas.tool-look { cursor: pointer; }
	.label { position: absolute; transform: translate(-50%, -100%); white-space: nowrap; pointer-events: none; font-size: 8px; color: #fff; background: rgb(20 24 38 / 0.85); padding: 2px 5px; border-radius: 3px; }
	.label.league { color: var(--g-gold); }
	.label.sel { outline: 2px solid var(--g-gold); }
	.selbox { position: absolute; pointer-events: none; outline: 2px dashed var(--g-gold); outline-offset: 2px; }
	.hover { margin: 6px 0 0; font-size: 13px; color: var(--g-muted); min-height: 1.4em; }
	.lists { display: grid; grid-template-columns: minmax(220px, 1fr) 2.2fr; gap: 16px; }
	.lists h3 { font-size: 9px; color: var(--g-muted); margin: 0 0 6px; }
	.towns { margin: 0; padding-left: 22px; display: flex; flex-direction: column; gap: 3px; font-size: 14px; }
	.towns li.sel .link { color: var(--g-gold); font-weight: 700; }
	.towns small { color: var(--g-muted); margin-left: 6px; }
	.townedit { margin-top: 10px; padding: 10px; border: 2px solid var(--g-gold); border-radius: 4px; display: flex; flex-direction: column; gap: 8px; }
	.townedit label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--g-muted); }
	.townedit .check { flex-direction: row; align-items: center; color: var(--g-text); }
	.btns { display: flex; flex-wrap: wrap; gap: 6px; }
	.danger { color: var(--g-red); }
	.routes { width: 100%; border-collapse: collapse; font-size: 13px; }
	.routes th { text-align: left; color: var(--g-muted); font-weight: 400; padding: 4px; }
	.routes td { padding: 4px; border-top: 1px solid var(--g-edge); }
	.rname { width: 100px; }
	.between { color: var(--g-muted); }
	.lv input { width: 52px; }
	@media (max-width: 900px) { .lists { grid-template-columns: 1fr; } .routes { display: block; overflow-x: auto; } }
</style>
