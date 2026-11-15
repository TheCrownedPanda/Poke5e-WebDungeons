// One-command start for the self-hosted Table Companion (see SELF_HOSTING.md):
//   1. makes sure Docker is running (starts Docker Desktop on Windows if needed)
//   2. starts the local Supabase stack (database, auth, realtime)
//   3. refreshes the species/evolution reference data in the database
//   4. builds the web app if it hasn't been built yet (or with --rebuild)
//   5. starts the web server (Caddy, https + http on this machine's home-network address)
// Usage: node scripts/companion/start.mjs [--rebuild]
import { execSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const run = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: "inherit", ...opts })
const quiet = (cmd) => spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8" })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (s) => console.log(`\n▶ ${s}`)

if (!fs.existsSync(path.join(root, ".env"))) {
	step("Creating settings (.env)")
	fs.copyFileSync(path.join(root, ".env.example"), path.join(root, ".env"))
}
if (!fs.existsSync(path.join(root, "node_modules"))) {
	step("Installing the app's packages (first time only)")
	run("pnpm install")
}

step("Checking Docker")
if (quiet("docker info").status !== 0) {
	const desktop = "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"
	if (process.platform === "win32" && fs.existsSync(desktop)) {
		console.log("Starting Docker Desktop…")
		spawnSync("cmd", ["/c", "start", "", desktop], { detached: true })
	}
	for (let i = 0; i < 60 && quiet("docker info").status !== 0; i++) await sleep(3000)
	if (quiet("docker info").status !== 0) { console.error("Docker isn't running. Open Docker Desktop and try again."); process.exit(1) }
}

step("Starting the database (Supabase)")
run("pnpm exec supabase start")

step("Loading species and evolution data")
run("node scripts/companion/sync-reference-data.mjs")

if (process.argv.includes("--rebuild") || !fs.existsSync(path.join(root, "build", "play.html"))) {
	step("Building the app (first time takes a few minutes)")
	run("pnpm build")
}

const lan = Object.values(os.networkInterfaces()).flat()
	.find((a) => a && a.family === "IPv4" && !a.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address))?.address ?? "localhost"
step(`Starting the web server for ${lan}`)
run("docker compose up -d web", { env: { ...process.env, LAN_HOST: lan } })

console.log(`
✔ Table Companion is running.

  On this PC:        https://localhost/play
  Players (Wi-Fi):   https://${lan}/play     (or http://${lan}/play)

  The first time a phone opens the https address it shows a security warning,
  because the certificate is made on this PC. See SELF_HOSTING.md to accept it once.
`)
