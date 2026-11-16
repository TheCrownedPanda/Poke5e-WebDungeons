<script lang="ts">
	// Overworld (stage 3): full-screen view of the DM's active region. Players walk their trainer (arrow keys / WASD,
	// or the on-screen pad), see everyone else live, and can run into wild Pokémon in tall grass, caves and swamp.
	// The DM sees everyone and can pan around freely.
	import { onMount } from "svelte"
	import { game } from "../store.svelte"
	import { world, type Facing } from "../world.svelte"
	import { drawRegion } from "../region/render"
	import { tileAt, TILE_NAMES, zoneAt } from "../region/region"
	import { trainerIcon } from "../trainerSheet"

	let { onclose }: { onclose: () => void } = $props()

	const TS = 16 // px per tile in the cached map image
	let zoom = $state(typeof window !== "undefined" && window.innerWidth < 760 ? 2 : 3)
	let canvas = $state<HTMLCanvasElement>()
	let box = $state<HTMLDivElement>()
	let off: HTMLCanvasElement | null = null
	let offFor: unknown = null
	// plain caches used only while drawing (not shown state)
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const sprites = new Map<string, HTMLImageElement>()
	/** drawn (animated) positions per trainer */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const drawn = new Map<string, { x: number, y: number }>()
	// DM camera (players' camera follows them)
	let cam = $state<{ x: number, y: number } | null>(null)
	let dragging: { x: number, y: number, cx: number, cy: number } | null = null

	let isDm = $derived(game.isDm)
	/** the DM has no position of their own here */
	let me = $derived(isDm ? null : world.me)
	let here = $derived(world.region && me ? zoneAt(world.region, me.x, me.y) : null)
	let hereTile = $derived(world.region && me ? tileAt(world.region, me.x, me.y) : null)

	onMount(() => {
		// fresh positions when opened (and put the player on the map)
		void world.reload().then(() => { if (!isDm && world.regionId && game.trainer) void world.enter() })
		let frame = requestAnimationFrame(function loop() { draw(); frame = requestAnimationFrame(loop) })
		const onResize = () => sizeCanvas()
		window.addEventListener("resize", onResize)
		sizeCanvas()
		return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", onResize); stopWalk() }
	})

	function sizeCanvas() {
		if (!canvas || !box) return
		const dpr = window.devicePixelRatio || 1
		canvas.width = Math.round(box.clientWidth * dpr)
		canvas.height = Math.round(box.clientHeight * dpr)
	}

	const nameOf = (trainerId: string) => world.positions.find((p) => p.trainer_id === trainerId)?.name || game.trainers.find((t) => t.id === trainerId)?.name || "Trainer"
	function spriteOf(trainerId: string): HTMLImageElement | null {
		const pos = world.positions.find((p) => p.trainer_id === trainerId)
		const row = game.trainers.find((t) => t.id === trainerId)
		const src = pos?.avatar ? trainerIcon({ avatar: pos.avatar }) : row ? trainerIcon(row.sheet) : null
		if (!src) return null
		let img = sprites.get(src)
		if (!img) { img = new Image(); img.src = src; sprites.set(src, img) }
		return img.complete && img.naturalWidth ? img : null
	}

	function draw() {
		const r = world.region, c = canvas
		if (!r || !c) return
		if (offFor !== r) { off = document.createElement("canvas"); drawRegion(off, r, TS); offFor = r }
		const g = c.getContext("2d")!
		const dpr = window.devicePixelRatio || 1
		const t = TS * zoom * dpr / (TS) // screen px per map px
		const tile = TS * t
		// animate everyone towards their tile
		for (const p of world.positions) {
			const d = drawn.get(p.trainer_id)
			if (!d || Math.abs(d.x - p.x) + Math.abs(d.y - p.y) > 3) drawn.set(p.trainer_id, { x: p.x, y: p.y })
			else { d.x += (p.x - d.x) * 0.35; d.y += (p.y - d.y) * 0.35; if (Math.abs(d.x - p.x) < 0.02) d.x = p.x; if (Math.abs(d.y - p.y) < 0.02) d.y = p.y }
		}
		// camera: centre on me (players) or the DM's pan position
		const focus = !isDm && me ? drawn.get(me.trainer_id) ?? me : cam ?? (() => { const h = r.towns[0]; return h ? { x: h.x + h.w / 2, y: h.y + h.h / 2 } : { x: r.width / 2, y: r.height / 2 } })()
		const ox = Math.round(c.width / 2 - (focus.x + 0.5) * tile), oy = Math.round(c.height / 2 - (focus.y + 0.5) * tile)
		g.imageSmoothingEnabled = false
		g.fillStyle = "#0c0e16"; g.fillRect(0, 0, c.width, c.height)
		g.drawImage(off!, ox, oy, r.width * tile, r.height * tile)
		// trainers: others first, me on top
		const order = [...world.positions].sort((a, b) => (a.trainer_id === me?.trainer_id ? 1 : 0) - (b.trainer_id === me?.trainer_id ? 1 : 0) || a.y - b.y)
		g.font = `${Math.round(10 * dpr)}px system-ui, sans-serif`; g.textAlign = "center"
		for (const p of order) {
			const d = drawn.get(p.trainer_id) ?? p
			const cx = ox + (d.x + 0.5) * tile, by = oy + (d.y + 1) * tile
			const img = spriteOf(p.trainer_id)
			const mine = p.trainer_id === me?.trainer_id
			g.fillStyle = "rgba(0,0,0,0.28)"; g.beginPath(); g.ellipse(cx, by - tile * 0.12, tile * 0.42, tile * 0.16, 0, 0, Math.PI * 2); g.fill()
			if (img) {
				const h = tile * 1.7, w = h * (img.naturalWidth / img.naturalHeight)
				if (p.facing === "left") { g.save(); g.translate(cx, 0); g.scale(-1, 1); g.drawImage(img, -w / 2, by - h, w, h); g.restore() }
				else g.drawImage(img, cx - w / 2, by - h, w, h)
			} else {
				// plain marker: a round token with a facing notch
				g.fillStyle = mine ? "#e04848" : "#3d7cc8"; g.strokeStyle = "#fff"; g.lineWidth = 2 * dpr
				g.beginPath(); g.arc(cx, by - tile * 0.55, tile * 0.38, 0, Math.PI * 2); g.fill(); g.stroke()
				const [fx, fy] = ({ up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as Record<Facing, [number, number]>)[p.facing]
				g.fillStyle = "#fff"; g.beginPath(); g.arc(cx + fx * tile * 0.22, by - tile * 0.55 + fy * tile * 0.22, tile * 0.09, 0, Math.PI * 2); g.fill()
			}
			if (!mine || isDm) {
				const label = nameOf(p.trainer_id) ?? ""
				const lw = g.measureText(label).width + 8 * dpr
				g.fillStyle = "rgba(20,24,38,0.85)"; g.fillRect(cx - lw / 2, by - tile * 1.95 - 12 * dpr, lw, 14 * dpr)
				g.fillStyle = "#fff"; g.fillText(label, cx, by - tile * 1.95 - 1.5 * dpr)
			}
		}
	}

	// ---- walking: one step per tap, or keep walking while held
	let walkTimer: ReturnType<typeof setInterval> | undefined
	let walkDir: [number, number] | null = null
	function startWalk(dx: number, dy: number) {
		if (isDm || !me) return
		if (walkDir && walkDir[0] === dx && walkDir[1] === dy) return
		stopWalk()
		walkDir = [dx, dy]
		world.step(dx, dy)
		walkTimer = setInterval(() => { if (walkDir) world.step(walkDir[0], walkDir[1]) }, 150)
	}
	function stopWalk() { clearInterval(walkTimer); walkTimer = undefined; walkDir = null }
	const KEYS: Record<string, [number, number]> = {
		ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0],
	}
	function onKeyDown(ev: KeyboardEvent) {
		if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return
		if (ev.key === "Escape") { onclose(); return }
		const dir = KEYS[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key]
		if (!dir) return
		ev.preventDefault()
		startWalk(dir[0], dir[1])
	}
	function onKeyUp(ev: KeyboardEvent) {
		const dir = KEYS[ev.key.length === 1 ? ev.key.toLowerCase() : ev.key]
		if (dir && walkDir && dir[0] === walkDir[0] && dir[1] === walkDir[1]) stopWalk()
	}

	// ---- DM: drag to look around
	function onDown(ev: PointerEvent) {
		if (!isDm || !world.region) return
		const r = world.region, h = r.towns[0]
		const c = cam ?? (h ? { x: h.x + h.w / 2, y: h.y + h.h / 2 } : { x: r.width / 2, y: r.height / 2 })
		dragging = { x: ev.clientX, y: ev.clientY, cx: c.x, cy: c.y }
		canvas?.setPointerCapture(ev.pointerId)
	}
	function onMove(ev: PointerEvent) {
		if (!dragging) return
		const tile = TS * zoom
		cam = { x: dragging.cx - (ev.clientX - dragging.x) / tile, y: dragging.cy - (ev.clientY - dragging.y) / tile }
	}
	const onUp = () => { dragging = null }
	const lookAt = (trainerId: string) => { const p = world.positions.find((x) => x.trainer_id === trainerId); if (p) cam = { x: p.x, y: p.y } }

	const biomeName = (id: string) => game.data?.biomes.find((b) => b.id === id)?.name ?? id
	$effect(() => { void zoom; sizeCanvas() })
</script>

<svelte:window onkeydown={onKeyDown} onkeyup={onKeyUp} onblur={stopWalk} />

<div class="world" role="dialog" aria-label="World map">
	<header class="bar">
		<b class="px title">{world.region?.name ?? "World"}</b>
		{#if here}
			<span class="where">{here.kind === "town" ? here.town.name : `${here.route.name} · ${biomeName(here.route.biome)} · Lv ${here.route.minLevel}–${here.route.maxLevel}`}{hereTile && hereTile !== "R" && hereTile !== "P" ? ` · ${TILE_NAMES[hereTile]}` : ""}</span>
		{/if}
		<label class="zoom">Zoom <select bind:value={zoom}><option value={1}>1×</option><option value={2}>2×</option><option value={3}>3×</option><option value={4}>4×</option></select></label>
		<button class="btn ghost sm" onclick={onclose} aria-label="Close the world map">✕</button>
	</header>
	{#if world.note || world.error}<p class="note" class:err={!!world.error} role="status">{world.error ?? world.note}</p>{/if}

	<div class="stage" bind:this={box}>
		{#if !world.region}
			<p class="empty">{isDm ? "No region is open. Console → World: open a saved region for players." : "Your DM hasn't opened a region yet."}</p>
		{:else}
			<canvas bind:this={canvas} onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp} aria-label="Region"></canvas>
		{/if}
	</div>

	{#if world.region && !isDm}
		<div class="pad" aria-label="Walk">
			{#each [["up", 0, -1, "▲"], ["left", -1, 0, "◀"], ["right", 1, 0, "▶"], ["down", 0, 1, "▼"]] as const as [id, dx, dy, label] (id)}
				<button class="dir {id}" aria-label="Walk {id}" onpointerdown={(ev) => { ev.preventDefault(); startWalk(dx, dy) }} onpointerup={stopWalk} onpointerleave={stopWalk} onpointercancel={stopWalk}>{label}</button>
			{/each}
		</div>
	{/if}
	{#if isDm && world.positions.length}
		<div class="who">
			{#each world.positions as p (p.trainer_id)}<button class="btn ghost xs" onclick={() => lookAt(p.trainer_id)}>📍 {nameOf(p.trainer_id)} <small>({p.x}, {p.y})</small></button>{/each}
		</div>
	{/if}
</div>

<style>
	.world { position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; background: #0c0e16; color: var(--g-text); }
	.bar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #181c2c; border-bottom: 2px solid var(--g-edge); flex-wrap: wrap; }
	.title { font-size: 11px; }
	.where { font-size: 13px; color: var(--g-gold); }
	.zoom { margin-left: auto; display: flex; gap: 6px; align-items: center; font-size: 13px; }
	.note { margin: 0; padding: 6px 12px; background: #f4f1e8; color: #22222a; font-size: 14px; }
	.note.err { background: #5a1f1f; color: #ffd7d7; }
	.stage { flex: 1; min-height: 0; position: relative; }
	canvas { position: absolute; inset: 0; width: 100%; height: 100%; image-rendering: pixelated; touch-action: none; }
	.empty { margin: auto; padding: 40px 16px; text-align: center; color: var(--g-muted); }
	.pad { position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom)); display: grid; grid-template: "a up b" 52px "left c right" 52px "d down e" 52px / 52px 52px 52px; gap: 4px; z-index: 41; }
	.dir { border-radius: 10px; border: 2px solid var(--g-edge); background: rgb(24 28 44 / 0.85); color: #fff; font-size: 18px; touch-action: none; user-select: none; -webkit-user-select: none; cursor: pointer; }
	.dir:active { background: var(--g-red); }
	.up { grid-area: up; } .down { grid-area: down; } .left { grid-area: left; } .right { grid-area: right; }
	.who { position: fixed; left: 12px; bottom: 12px; display: flex; gap: 6px; flex-wrap: wrap; z-index: 41; }
	@media (pointer: fine) { .pad { opacity: 0.75; } }
</style>
