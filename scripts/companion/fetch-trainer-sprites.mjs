// Downloads Pokémon Showdown's trainer sprites into static/assets/trainers (served locally; no runtime dependency)
// and writes static/assets/trainers/index.json (the list the trainer-icon picker uses). Re-runnable: skips existing files.
// Usage: node scripts/companion/fetch-trainer-sprites.mjs
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
const BASE = "https://play.pokemonshowdown.com/sprites/trainers/"
const OUT = fileURLToPath(new URL("../../static/assets/trainers/", import.meta.url))
fs.mkdirSync(OUT, { recursive: true })
const headers = { "User-Agent": "table-companion (self-hosted fan app; one-time sprite download)" }
const html = await (await fetch(BASE, { headers })).text()
const names = [...new Set([...html.matchAll(/href="([a-z0-9-]+)\.png"/gi)].map((m) => m[1]))].sort()
let done = 0, skipped = 0, failed = []
const queue = [...names]
async function worker() {
	while (queue.length) {
		const n = queue.shift()
		const file = path.join(OUT, `${n}.png`)
		if (fs.existsSync(file) && fs.statSync(file).size > 0) { skipped++; continue }
		try {
			const r = await fetch(`${BASE}${n}.png`, { headers })
			if (!r.ok) throw new Error(String(r.status))
			fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()))
			done++
		} catch (e) { failed.push(`${n} (${e.message})`) }
		await new Promise((res) => setTimeout(res, 40))
	}
}
await Promise.all(Array.from({ length: 6 }, worker))
const present = names.filter((n) => fs.existsSync(path.join(OUT, `${n}.png`)))
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ source: "Pokémon Showdown trainer sprites (play.pokemonshowdown.com/sprites/trainers)", sprites: present }))
console.log(`downloaded ${done}, already had ${skipped}, failed ${failed.length}${failed.length ? ": " + failed.slice(0, 10).join(", ") : ""}; index has ${present.length}`)
