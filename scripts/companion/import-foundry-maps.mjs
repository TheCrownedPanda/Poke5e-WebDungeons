// Imports a Foundry VTT world's scene maps into a campaign's shared-map gallery.
//
// Usage: node scripts/companion/import-foundry-maps.mjs <world-folder> <images-folder> "<campaign name>"
//   <world-folder>   the Foundry world (contains world.json and data/scenes)
//   <images-folder>  where the scene pictures are (Foundry keeps them in its shared Data/assets folder, so they are
//                    usually not inside the world; point this at that folder or at your own copy of the maps)
// Scenes are matched to pictures by file name (spaces/%20, case, extension and "one"→"1" are forgiven).
// Pictures are shrunk to ≤4096 px (plus a small preview) in a headless browser. Re-running updates the same maps
// (source_ref = foundry:<sceneId>). Nothing is put on show; the DM picks the active map in the app.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (defaults to the local dev stack).
import { ClassicLevel } from "classic-level"
import { createClient } from "@supabase/supabase-js"
import { chromium } from "playwright"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const [worldDir, imagesDir, campaignName] = process.argv.slice(2)
if (!worldDir || !imagesDir || !campaignName || !fs.existsSync(path.join(worldDir, "world.json"))) {
	console.error("Usage: node scripts/companion/import-foundry-maps.mjs <world-folder> <images-folder> \"<campaign name>\"")
	process.exit(1)
}
const url = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321"
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
	?? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU"
const db = createClient(url, key, { auth: { persistSession: false } })

// ---- read scenes (and their level backgrounds) from the world's LevelDB
async function readScenes() {
	const dir = path.join(worldDir, "data", "scenes")
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fvtt-"))
	fs.cpSync(dir, tmp, { recursive: true })
	try { fs.rmSync(path.join(tmp, "LOCK")) } catch { /* none */ }
	const current = path.join(tmp, "CURRENT")
	if (fs.existsSync(current)) fs.writeFileSync(current, fs.readFileSync(current, "utf8").replace(/\r/g, ""))
	const level = new ClassicLevel(tmp, { valueEncoding: "json" })
	await level.open()
	const scenes = new Map()
	const images = new Map()
	for await (const [k, v] of level.iterator()) {
		if (k.startsWith("!scenes!")) scenes.set(v._id, { id: v._id, name: v.name, sort: v.sort ?? 0, src: v.background?.src ?? v.img ?? null })
		else if (k.startsWith("!scenes.levels!")) {
			const sceneId = k.slice("!scenes.levels!".length).split(".")[0]
			const src = JSON.stringify(v).match(/"([^"]+\.(?:webp|png|jpe?g|gif|avif))"/i)?.[1]
			if (src && !images.has(sceneId)) images.set(sceneId, src)
		}
	}
	await level.close()
	fs.rmSync(tmp, { recursive: true, force: true })
	return [...scenes.values()].map((s) => ({ ...s, src: s.src ?? images.get(s.id) ?? null })).sort((a, b) => a.sort - b.sort)
}

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }
const stem = (f) => decodeURIComponent(path.basename(f)).replace(/\.[^.]+$/, "").toLowerCase()
	.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (w) => String(NUM[w])).replace(/[^a-z0-9]+/g, " ").trim()

const files = fs.readdirSync(imagesDir).filter((f) => /\.(webp|png|jpe?g|gif|avif)$/i.test(f))
const findFile = (src) => {
	if (!src) return null
	const want = decodeURIComponent(path.basename(src))
	return files.find((f) => f === want) ?? files.find((f) => f.toLowerCase() === want.toLowerCase()) ?? files.find((f) => stem(f) === stem(want)) ?? null
}

const { data: camp, error: campErr } = await db.from("campaigns").select("id, name").ilike("name", campaignName).maybeSingle()
if (campErr || !camp) { console.error(`No campaign called "${campaignName}".`); process.exit(1) }

const scenes = await readScenes()
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setContent("<body></body>")
const resize = (dataUrl, max, quality) => page.evaluate(async ([src, max, quality]) => {
	const img = new Image()
	await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("not an image")); img.src = src })
	const scale = Math.min(1, max / Math.max(img.width, img.height))
	const c = document.createElement("canvas")
	c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale)
	const g = c.getContext("2d")
	g.fillStyle = "#1a1d2b"; g.fillRect(0, 0, c.width, c.height)
	g.imageSmoothingQuality = "high"
	g.drawImage(img, 0, 0, c.width, c.height)
	return { image: c.toDataURL("image/jpeg", quality), width: c.width, height: c.height }
}, [dataUrl, max, quality])

let done = 0
try {
	for (const s of scenes) {
		const file = findFile(s.src)
		if (!file) { console.log(`✗ ${s.name}: picture "${s.src ? decodeURIComponent(s.src) : "(none)"}" not found in ${imagesDir}`); continue }
		const buf = fs.readFileSync(path.join(imagesDir, file))
		const mime = /\.png$/i.test(file) ? "image/png" : /\.webp$/i.test(file) ? "image/webp" : /\.gif$/i.test(file) ? "image/gif" : "image/jpeg"
		const src = `data:${mime};base64,${buf.toString("base64")}`
		const full = await resize(src, 4096, 0.85)
		const thumb = await resize(src, 360, 0.75)
		const row = { campaign_id: camp.id, name: s.name, image: full.image, width: full.width, height: full.height, thumb: thumb.image, source_ref: `foundry:${s.id}` }
		const { data: existing } = await db.from("campaign_maps").select("id").eq("campaign_id", camp.id).eq("source_ref", row.source_ref).maybeSingle()
		const { error } = existing
			? await db.from("campaign_maps").update(row).eq("id", existing.id)
			: await db.from("campaign_maps").insert(row)
		if (error) { console.log(`✗ ${s.name}: ${error.message}`); continue }
		done++
		console.log(`✓ ${s.name} ← ${file} (${full.width}×${full.height}, ${(full.image.length / 1e6).toFixed(1)} MB)${existing ? " [updated]" : ""}`)
	}
} finally {
	await browser.close()
}
console.log(`${done} of ${scenes.length} scene maps imported into "${camp.name}".`)
