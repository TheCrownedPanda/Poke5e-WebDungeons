import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_KEY } from "$env/static/public"
import { createClient } from "@supabase/supabase-js"
import { browser } from "$app/environment"

/**
 * Players connect from phones on the home Wi-Fi, so "127.0.0.1" in the config must become the host's LAN address.
 * If the app is opened via 192.168.1.20:3000, Supabase is reached at 192.168.1.20:54321.
 */
export function resolveSupabaseUrl(configured: string, pageHost: string | null): string {
	const url = new URL(configured)
	const local = url.hostname === "127.0.0.1" || url.hostname === "localhost"
	if (local && pageHost && pageHost !== "127.0.0.1" && pageHost !== "localhost") url.hostname = pageHost
	return url.toString().replace(/\/$/, "")
}

/**
 * Served by the production web server (Caddy, deploy/Caddyfile) the database is proxied at the same origin under
 * /supabase, so phones only talk to one https address (no mixed content, works in Chrome's https-first mode).
 * The dev servers (vite on 3000/5173/4173) keep talking to Supabase directly.
 */
export function campaignSupabaseUrl(configured: string, location: { hostname: string, port: string, origin: string } | null): string {
	if (location && !["3000", "5173", "4173"].includes(location.port)) return `${location.origin}/supabase`
	return resolveSupabaseUrl(configured, location?.hostname ?? null)
}

export const campaignDb = createClient(
	campaignSupabaseUrl(PUBLIC_SUPABASE_URL, browser ? window.location : null),
	PUBLIC_SUPABASE_KEY,
	{ auth: { storageKey: "table-companion-auth", persistSession: browser, autoRefreshToken: browser } },
)

export const USERNAME_DOMAIN = "players.local"
export const usernameToEmail = (username: string) => `${username.trim().toLowerCase()}@${USERNAME_DOMAIN}`
export const USERNAME_PATTERN = /^[a-z0-9_.-]{2,32}$/

/** Turns Supabase/Postgres errors into something a player can read. */
export function friendlyError(e: unknown): string {
	const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e)
	if (/Invalid login credentials/i.test(msg)) return "Wrong username or password."
	if (/Database error saving new user/i.test(msg)) return "That invite code isn't valid, or the username is taken."
	if (/User already registered/i.test(msg)) return "That username is taken."
	if (/Failed to fetch|NetworkError/i.test(msg)) return "Can't reach the game server. Is it running?"
	return msg
}
