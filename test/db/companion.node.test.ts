// Phase 2 acceptance: a player cannot read or write another player's data, and cannot grant themselves anything.
// Runs against the local Supabase (pnpm supabase start). Uses real sign-ups and sign-ins through the public API.
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import fs from "node:fs"
import path from "node:path"
import { planImport, type FoundryExport } from "../../src/lib/campaign/foundry/importer"

const URL = "http://127.0.0.1:54321"
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0"
const SERVICE = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU"
const PASSWORD = "pikachu-123"
const run = Math.random().toString(36).slice(2, 8)
const email = (u: string) => `${u}@players.local`

const client = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } })
const service = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } })

async function signUp(username: string, invite_code?: string) {
	const c = client()
	const res = await c.auth.signUp({ email: email(username), password: PASSWORD, options: { data: { username, invite_code } } })
	return { c, res }
}

async function signedIn(username: string): Promise<SupabaseClient> {
	const c = client()
	const { error } = await c.auth.signInWithPassword({ email: email(username), password: PASSWORD })
	if (error) throw error
	return c
}

/** A server admin for this run. Promotes a fresh account with the service role if the server is already set up. */
async function ensureAdmin(username: string): Promise<SupabaseClient> {
	const { data: needsSetup } = await client().rpc("needs_setup")
	if (needsSetup) {
		const { res } = await signUp(username)
		if (res.error) throw res.error
	} else {
		const { data, error } = await service.auth.admin.createUser({ email: email(username), password: PASSWORD, email_confirm: true, user_metadata: { username, invite_code: await serviceInvite() } })
		if (error) throw error
		await service.from("profiles").update({ is_admin: true }).eq("user_id", data.user.id)
	}
	return signedIn(username)
}

/** Invite into a throwaway campaign, used only to let the test admin account exist on an already-set-up server. */
async function serviceInvite(): Promise<string> {
	const { data: anyUser } = await service.from("profiles").select("user_id").limit(1).single()
	const { data: camp } = await service.from("campaigns").insert({ name: `scratch-${run}`, created_by: anyUser!.user_id }).select().single()
	const { data: inv } = await service.from("campaign_invites").insert({ campaign_id: camp!.id, created_by: anyUser!.user_id }).select().single()
	return inv!.code
}

let dm: SupabaseClient, ash: SupabaseClient, misty: SupabaseClient, outsider: SupabaseClient
let campaignId: string
let ashId: string, mistyId: string
let ashTrainer: string, mistyTrainer: string
let ashMon: string, mistyMon: string

const pokemonRow = (trainerId: string, overrides: Record<string, unknown> = {}) => ({
	campaign_id: campaignId, trainer_id: trainerId, species_id: "pikachu", level: 3, hp_max: 20, hp_current: 20,
	attributes: { str: 9, dex: 15, con: 10, int: 6, wis: 10, cha: 12 }, nature: "Calm", ability_id: "static",
	moves: [{ moveId: "thunder-shock", ppUsed: 0 }], location: "party", slot: 0, ...overrides,
})

beforeAll(async () => {
	dm = await ensureAdmin(`dm_${run}`)
	const { data: id, error } = await dm.rpc("create_campaign", { _name: `Kanto ${run}` })
	if (error) throw error
	campaignId = id

	for (const name of ["ash", "misty"]) {
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		const { res } = await signUp(`${name}_${run}`, code)
		if (res.error) throw res.error
	}
	ash = await signedIn(`ash_${run}`)
	misty = await signedIn(`misty_${run}`)
	ashId = (await ash.auth.getUser()).data.user!.id
	mistyId = (await misty.auth.getUser()).data.user!.id

	// An account in a different campaign
	const { data: other } = await dm.rpc("create_campaign", { _name: `Johto ${run}` })
	const { data: otherCode } = await dm.rpc("create_invite", { _campaign: other })
	await signUp(`gary_${run}`, otherCode)
	outsider = await signedIn(`gary_${run}`)

	const t = await dm.from("campaign_trainers").insert([
		{ campaign_id: campaignId, owner_id: ashId, name: "Ash", money: 500 },
		{ campaign_id: campaignId, owner_id: mistyId, name: "Misty", money: 800 },
	]).select()
	if (t.error) throw t.error
	ashTrainer = t.data.find((r) => r.name === "Ash")!.id
	mistyTrainer = t.data.find((r) => r.name === "Misty")!.id

	const p = await dm.from("campaign_pokemon").insert([pokemonRow(ashTrainer), pokemonRow(mistyTrainer, { species_id: "staryu" })]).select()
	if (p.error) throw p.error
	ashMon = p.data.find((r) => r.trainer_id === ashTrainer)!.id
	mistyMon = p.data.find((r) => r.trainer_id === mistyTrainer)!.id
}, 60_000)

/** Removes every account and campaign this run created, so tests never take the real first-admin slot. */
afterAll(async () => {
	const { data: users } = await service.from("profiles").select("user_id").like("username", `%_${run}`)
	const ids = (users ?? []).map((u) => u.user_id)
	if (ids.length) await service.from("campaigns").delete().in("created_by", ids)
	await service.from("campaigns").delete().eq("name", `scratch-${run}`)
	for (const id of ids) await service.auth.admin.deleteUser(id)
}, 60_000)

describe("accounts", () => {
	test("sign-up without an invite is rejected", async () => {
		const { res } = await signUp(`nobody_${run}`)
		expect(res.error).not.toBeNull()
	})

	test("an invite code works once", async () => {
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		expect((await signUp(`brock_${run}`, code)).res.error).toBeNull()
		expect((await signUp(`brock2_${run}`, code)).res.error).not.toBeNull()
	})

	test("invited players are campaign members with the player role", async () => {
		const { data } = await ash.from("campaign_members").select("user_id, role").eq("campaign_id", campaignId)
		expect(data?.find((m) => m.user_id === ashId)?.role).toBe("player")
	})

	test("players cannot create campaigns or invites", async () => {
		expect((await ash.rpc("create_campaign", { _name: "Mine" })).error).not.toBeNull()
		expect((await ash.rpc("create_invite", { _campaign: campaignId })).error).not.toBeNull()
		const direct = await ash.from("campaign_invites").insert({ campaign_id: campaignId, created_by: ashId })
		expect(direct.error).not.toBeNull()
	})

	test("players cannot promote themselves", async () => {
		await ash.from("profiles").update({ is_admin: true }).eq("user_id", ashId)
		await ash.from("campaign_members").update({ role: "dm" }).eq("campaign_id", campaignId).eq("user_id", ashId)
		const { data: prof } = await service.from("profiles").select("is_admin").eq("user_id", ashId).single()
		const { data: mem } = await service.from("campaign_members").select("role").eq("campaign_id", campaignId).eq("user_id", ashId).single()
		expect(prof?.is_admin).toBe(false)
		expect(mem?.role).toBe("player")
	})
})

describe("reading", () => {
	test("a player reads their own trainer and Pokémon", async () => {
		expect((await ash.from("campaign_trainers").select().eq("id", ashTrainer)).data).toHaveLength(1)
		expect((await ash.from("campaign_pokemon").select().eq("id", ashMon)).data).toHaveLength(1)
	})

	test("a player cannot read another player's trainer or Pokémon", async () => {
		expect((await ash.from("campaign_trainers").select().eq("id", mistyTrainer)).data).toHaveLength(0)
		expect((await ash.from("campaign_pokemon").select().eq("id", mistyMon)).data).toHaveLength(0)
	})

	test("the DM reads everything in the campaign", async () => {
		expect((await dm.from("campaign_trainers").select().eq("campaign_id", campaignId)).data!.length).toBeGreaterThanOrEqual(2)
		expect((await dm.from("campaign_pokemon").select().eq("campaign_id", campaignId)).data!.length).toBeGreaterThanOrEqual(2)
	})

	test("someone from another campaign sees nothing", async () => {
		expect((await outsider.from("campaigns").select().eq("id", campaignId)).data).toHaveLength(0)
		expect((await outsider.from("campaign_trainers").select().eq("campaign_id", campaignId)).data).toHaveLength(0)
		expect((await outsider.rpc("campaign_trainer_summaries", { _campaign: campaignId })).error).not.toBeNull()
	})

	test("friends menu: summary by default, full when the DM allows, nothing when off", async () => {
		const summary = await ash.rpc("campaign_trainer_summaries", { _campaign: campaignId })
		const mistyRow = summary.data.find((r: { trainer_id: string }) => r.trainer_id === mistyTrainer)
		expect(mistyRow.party[0].speciesId).toBe("staryu")
		expect(mistyRow.full_access).toBe(false)

		const settings = (await dm.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		await dm.from("campaigns").update({ settings: { ...settings, playerVisibility: "full" } }).eq("id", campaignId)
		expect((await ash.from("campaign_trainers").select().eq("id", mistyTrainer)).data).toHaveLength(1)
		expect((await ash.from("campaign_pokemon").select().eq("id", mistyMon)).data).toHaveLength(1)

		await dm.from("campaigns").update({ settings: { ...settings, playerVisibility: "none" } }).eq("id", campaignId)
		const none = await ash.rpc("campaign_trainer_summaries", { _campaign: campaignId })
		expect(none.data.map((r: { trainer_id: string }) => r.trainer_id)).toEqual([ashTrainer])

		await dm.from("campaigns").update({ settings }).eq("id", campaignId)
	})
})

describe("writing", () => {
	test("a player edits their own Pokémon day to day", async () => {
		const res = await ash.from("campaign_pokemon")
			.update({ nickname: "Sparky", hp_current: 12, moves: [{ moveId: "thunder-shock", ppUsed: 2 }], status: ["paralyzed"] })
			.eq("id", ashMon).select()
		expect(res.error).toBeNull()
		expect(res.data![0].nickname).toBe("Sparky")
	})

	test("a player cannot touch another player's Pokémon or trainer", async () => {
		const p = await ash.from("campaign_pokemon").update({ nickname: "Mine now" }).eq("id", mistyMon).select()
		expect(p.data ?? []).toHaveLength(0)
		const t = await ash.from("campaign_trainers").update({ notes: "hi" }).eq("id", mistyTrainer).select()
		expect(t.data ?? []).toHaveLength(0)
		const del = await ash.from("campaign_pokemon").delete().eq("id", mistyMon).select()
		expect(del.data ?? []).toHaveLength(0)
		const { data } = await service.from("campaign_pokemon").select("nickname").eq("id", mistyMon).single()
		expect(data?.nickname).toBeNull()
	})

	test("a player cannot grant themselves XP, money, levels or stats", async () => {
		expect((await ash.from("campaign_trainers").update({ money: 999999 }).eq("id", ashTrainer)).error).not.toBeNull()
		expect((await ash.from("campaign_trainers").update({ exp: 50000, level: 20 }).eq("id", ashTrainer)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ level: 20 }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ exp: 9999 }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ hp_max: 999, hp_current: 999 }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ species_id: "mewtwo" }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ shiny: true }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ moves: [{ moveId: "thunder", ppUsed: 0 }] }).eq("id", ashMon)).error).not.toBeNull()
		expect((await ash.from("campaign_pokemon").update({ trainer_id: mistyTrainer }).eq("id", ashMon)).error).not.toBeNull()
		const { data: t } = await service.from("campaign_trainers").select("money, exp, level").eq("id", ashTrainer).single()
		expect(t).toEqual({ money: 500, exp: 0, level: 1 })
	})

	test("a player cannot create Pokémon, trainers or items", async () => {
		expect((await ash.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { location: "box" }))).error).not.toBeNull()
		expect((await ash.from("campaign_trainers").insert({ campaign_id: campaignId, owner_id: ashId, name: "Alt" })).error).not.toBeNull()
		expect((await ash.from("campaign_inventory").insert({ trainer_id: ashTrainer, item_id: "master-ball", quantity: 99 })).error).not.toBeNull()
	})

	test("the DM can change anything", async () => {
		const res = await dm.from("campaign_trainers").update({ money: 1500, exp: 300 }).eq("id", ashTrainer).select()
		expect(res.data![0].money).toBe(1500)
		expect((await dm.from("campaign_inventory").insert({ trainer_id: ashTrainer, item_id: "poke-ball", quantity: 5 })).error).toBeNull()
		expect((await ash.from("campaign_inventory").select().eq("trainer_id", ashTrainer)).data).toHaveLength(1)
	})

	test("party size is enforced", async () => {
		const extra = Array.from({ length: 5 }, (_v, i) => pokemonRow(ashTrainer, { slot: i + 1 }))
		expect((await dm.from("campaign_pokemon").insert(extra)).error).toBeNull()
		const seventh = await dm.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { slot: 6 }))
		expect(seventh.error?.message).toMatch(/Party is full/)
		const boxed = await dm.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { location: "box" })).select().single()
		expect((await ash.from("campaign_pokemon").update({ location: "party" }).eq("id", boxed.data!.id)).error?.message).toMatch(/Party is full/)
	})
})

describe("password recovery", () => {
	test("a DM resets a player's password; players can't reset anyone's", async () => {
		expect((await dm.rpc("dm_reset_password", { _user: ashId, _new_password: "new-pass-1" })).error).toBeNull()
		const c = client()
		expect((await c.auth.signInWithPassword({ email: email(`ash_${run}`), password: "new-pass-1" })).error).toBeNull()
		expect((await misty.rpc("dm_reset_password", { _user: ashId, _new_password: "hijacked" })).error).not.toBeNull()
		expect((await outsider.rpc("dm_reset_password", { _user: ashId, _new_password: "hijacked" })).error).not.toBeNull()
		await dm.rpc("dm_reset_password", { _user: ashId, _new_password: PASSWORD })
	})

	test("a wrong master code is refused", async () => {
		const res = await client().rpc("master_reset_password", { _username: `misty_${run}`, _code: "definitely-wrong", _new_password: "hijacked" })
		expect(res.error).not.toBeNull()
		expect((await client().auth.signInWithPassword({ email: email(`misty_${run}`), password: PASSWORD })).error).toBeNull()
	})

	test("players can't set the master code", async () => {
		expect((await ash.rpc("set_master_reset_code", { _code: "123456" })).error).not.toBeNull()
	})

	test("master code resets any account, username case-insensitive (only when the server has no code yet)", async () => {
		const { data: hasCode } = await client().rpc("has_master_reset_code")
		if (hasCode) return // never overwrite the owner's real code
		expect((await dm.rpc("set_master_reset_code", { _code: `master-${run}` })).error).toBeNull()
		try {
			const res = await client().rpc("master_reset_password", { _username: `  MISTY_${run.toUpperCase()} `, _code: `master-${run}`, _new_password: "reset-pass" })
			expect(res.error).toBeNull()
			expect((await client().auth.signInWithPassword({ email: email(`misty_${run}`), password: "reset-pass" })).error).toBeNull()
		} finally {
			await dm.rpc("set_master_reset_code", { _code: null })
		}
	})
})

describe("trainer storage (phase 3)", () => {
	test("a player creates exactly one trainer for themselves, with campaign starting money", async () => {
		const settings = (await dm.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		await dm.from("campaigns").update({ settings: { ...settings, startingMoney: 3000 } }).eq("id", campaignId)
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		await signUp(`dawn_${run}`, code)
		const dawn = await signedIn(`dawn_${run}`)
		const { data: id, error } = await dawn.rpc("create_my_trainer", { _campaign: campaignId, _name: "Dawn" })
		expect(error).toBeNull()
		const row = (await dawn.from("campaign_trainers").select("money, level").eq("id", id).single()).data
		expect(row).toEqual({ money: 3000, level: 1 })
		expect((await dawn.rpc("create_my_trainer", { _campaign: campaignId, _name: "Dawn 2" })).error).not.toBeNull()
		expect((await outsider.rpc("create_my_trainer", { _campaign: campaignId, _name: "Spy" })).error).not.toBeNull()
		await dm.from("campaigns").update({ settings }).eq("id", campaignId)
	})

	test("arrange_pokemon applies a whole party/PC layout atomically", async () => {
		const { data: rows } = await ash.from("campaign_pokemon").select("id, location, slot").eq("trainer_id", ashTrainer).order("slot")
		const all = rows!.map((r) => r.id)
		const party = all.slice(0, 2).reverse()
		const box0 = all.slice(2)
		expect((await ash.rpc("arrange_pokemon", { _trainer: ashTrainer, _party: party, _boxes: [box0] })).error).toBeNull()
		const { data: after } = await ash.from("campaign_pokemon").select("id, location, box, slot").eq("trainer_id", ashTrainer)
		const partyNow = after!.filter((r) => r.location === "party").sort((a, b) => a.slot - b.slot).map((r) => r.id)
		expect(partyNow).toEqual(party)
		expect(after!.filter((r) => r.location === "box").length).toBe(box0.length)
	})

	test("arrange_pokemon refuses bad layouts and other players' trainers", async () => {
		const { data: rows } = await ash.from("campaign_pokemon").select("id").eq("trainer_id", ashTrainer)
		const all = rows!.map((r) => r.id)
		// too many in party
		expect((await ash.rpc("arrange_pokemon", { _trainer: ashTrainer, _party: all.slice(0, 7), _boxes: [all.slice(7)] })).error?.message).toMatch(/Party is full/)
		// missing a Pokémon
		expect((await ash.rpc("arrange_pokemon", { _trainer: ashTrainer, _party: all.slice(0, 1), _boxes: [] })).error).not.toBeNull()
		// someone else's Pokémon smuggled in
		expect((await ash.rpc("arrange_pokemon", { _trainer: ashTrainer, _party: [mistyMon], _boxes: [all] })).error).not.toBeNull()
		// someone else's trainer
		expect((await ash.rpc("arrange_pokemon", { _trainer: mistyTrainer, _party: [mistyMon], _boxes: [] })).error).not.toBeNull()
	})
})

describe("DM console (phase 4)", () => {
	const latest = async (table: string) =>
		(await dm.from("campaign_audit").select("*").eq("campaign_id", campaignId).eq("table_name", table).order("id", { ascending: false }).limit(1).single()).data!

	test("every change is logged with who did it; players can't read the log", async () => {
		await ash.from("campaign_pokemon").update({ nickname: "Logged" }).eq("id", ashMon)
		const row = await latest("campaign_pokemon")
		expect(row.actor).toBe(ashId)
		expect(row.action).toBe("UPDATE")
		expect(row.summary).toMatch(/nickname .* → Logged/)
		expect((await ash.from("campaign_audit").select("id").eq("campaign_id", campaignId)).data).toHaveLength(0)
	})

	test("undo restores an update", async () => {
		await dm.from("campaign_trainers").update({ money: 4242 }).eq("id", mistyTrainer)
		const entry = await latest("campaign_trainers")
		expect((await dm.rpc("undo_audit", { _id: entry.id })).error).toBeNull()
		expect((await service.from("campaign_trainers").select("money").eq("id", mistyTrainer).single()).data?.money).toBe(800)
		expect((await dm.rpc("undo_audit", { _id: entry.id })).error?.message).toMatch(/already undone/)
	})

	test("undo removes an insert and brings back a delete (inventory composite key)", async () => {
		await dm.from("campaign_inventory").insert({ trainer_id: mistyTrainer, item_id: "great-ball", quantity: 3 })
		const ins = await latest("campaign_inventory")
		await dm.rpc("undo_audit", { _id: ins.id })
		expect((await service.from("campaign_inventory").select().eq("trainer_id", mistyTrainer).eq("item_id", "great-ball")).data).toHaveLength(0)

		await dm.from("campaign_inventory").insert({ trainer_id: mistyTrainer, item_id: "potion", quantity: 2 })
		await dm.from("campaign_inventory").update({ quantity: 9 }).eq("trainer_id", mistyTrainer).eq("item_id", "potion")
		await dm.rpc("undo_audit", { _id: (await latest("campaign_inventory")).id })
		expect((await service.from("campaign_inventory").select("quantity").eq("trainer_id", mistyTrainer).eq("item_id", "potion").single()).data?.quantity).toBe(2)

		await dm.from("campaign_inventory").delete().eq("trainer_id", mistyTrainer).eq("item_id", "potion")
		await dm.rpc("undo_audit", { _id: (await latest("campaign_inventory")).id })
		expect((await service.from("campaign_inventory").select("quantity").eq("trainer_id", mistyTrainer).eq("item_id", "potion").single()).data?.quantity).toBe(2)
	})

	test("undo brings back a deleted Pokémon", async () => {
		const { data: p } = await dm.from("campaign_pokemon").insert(pokemonRow(mistyTrainer, { species_id: "psyduck", location: "box" })).select().single()
		await dm.from("campaign_pokemon").delete().eq("id", p!.id)
		await dm.rpc("undo_audit", { _id: (await latest("campaign_pokemon")).id })
		expect((await service.from("campaign_pokemon").select("species_id").eq("id", p!.id).single()).data?.species_id).toBe("psyduck")
	})

	test("players can't undo or award", async () => {
		const entry = await latest("campaign_trainers")
		expect((await ash.rpc("undo_audit", { _id: entry.id })).error).not.toBeNull()
		expect((await ash.rpc("dm_award", { _campaign: campaignId, _trainers: [ashTrainer], _exp: 1000, _money: 1000 })).error).not.toBeNull()
		expect((await ash.rpc("dm_heal", { _campaign: campaignId, _trainers: [ashTrainer] })).error).not.toBeNull()
	})

	test("bulk award and heal", async () => {
		const before = (await service.from("campaign_trainers").select("id, exp, money").in("id", [ashTrainer, mistyTrainer])).data!
		expect((await dm.rpc("dm_award", { _campaign: campaignId, _trainers: [ashTrainer, mistyTrainer], _exp: 100, _money: 50, _pokemon_exp: 25 })).error).toBeNull()
		const after = (await service.from("campaign_trainers").select("id, exp, money").in("id", [ashTrainer, mistyTrainer])).data!
		for (const b of before) {
			const a = after.find((x) => x.id === b.id)!
			expect(a.exp - b.exp).toBe(100)
			expect(a.money - b.money).toBe(50)
		}
		expect((await service.from("campaign_pokemon").select("exp").eq("id", mistyMon).single()).data?.exp).toBe(25)

		await dm.from("campaign_pokemon").update({ hp_current: 3, status: ["burned"], moves: [{ moveId: "thunder-shock", ppUsed: 4 }] }).eq("id", mistyMon)
		expect((await dm.rpc("dm_heal", { _campaign: campaignId, _trainers: [mistyTrainer] })).error).toBeNull()
		const healed = (await service.from("campaign_pokemon").select("hp_current, hp_max, status, moves").eq("id", mistyMon).single()).data!
		expect(healed.hp_current).toBe(healed.hp_max)
		expect(healed.status).toEqual([])
		expect(healed.moves[0].ppUsed).toBe(0)
	})
})

test("a DM can delete a whole campaign with trainers, Pokémon and history", async () => {
	const { data: id } = await dm.rpc("create_campaign", { _name: `Doomed ${run}` })
	const { data: t } = await dm.from("campaign_trainers").insert({ campaign_id: id, name: "Temp" }).select().single()
	await dm.from("campaign_pokemon").insert({ ...pokemonRow(t!.id), campaign_id: id })
	await dm.from("campaign_inventory").insert({ trainer_id: t!.id, item_id: "potion", quantity: 1 })
	const del = await dm.from("campaigns").delete().eq("id", id).select()
	expect(del.error).toBeNull()
	expect(del.data).toHaveLength(1)
	expect((await service.from("campaign_pokemon").select("id").eq("campaign_id", id)).data).toHaveLength(0)
})

describe("level up (phase 5, 2024 rules)", () => {
	// Needs `pnpm companion:sync-data` (species + evolutions in the database).
	let eevee: string
	const eeveeRow = () => pokemonRow(ashTrainer, {
		species_id: "eevee", level: 7, exp: 0, hp_max: 40, hp_current: 40, location: "box",
		attributes: { str: 13, dex: 14, con: 11, int: 6, wis: 11, cha: 12 }, ability_id: "run-away",
		moves: [{ moveId: "tackle", ppUsed: 2 }, { moveId: "growl", ppUsed: 0 }],
	})
	const espeonChoices = (id: string) => ({
		_pokemon: id, _species: "espeon", _hp_gain: 30,
		_attributes: { str: 13, dex: 18, con: 12, int: 8, wis: 17, cha: 16 },
		_moves: [{ moveId: "tackle", ppUsed: 2 }, { moveId: "growl", ppUsed: 0 }], _ability: "synchronize",
	})

	beforeAll(async () => {
		const { count } = await service.from("game_species").select("id", { count: "exact", head: true })
		if (!count) throw new Error("Run `pnpm companion:sync-data` first.")
		eevee = (await dm.from("campaign_pokemon").insert(eeveeRow()).select("id").single()).data!.id
	})

	test("a player can't level up without the XP", async () => {
		expect((await ash.rpc("level_up_pokemon", espeonChoices(eevee))).error?.message).toMatch(/Needs 30000 XP/)
	})

	test("the worked example: Eevee 7 → Espeon 8 is accepted for the player", async () => {
		await dm.from("campaign_pokemon").update({ exp: 30000 }).eq("id", eevee)
		const res = await ash.rpc("level_up_pokemon", espeonChoices(eevee))
		expect(res.error).toBeNull()
		const p = (await ash.from("campaign_pokemon").select("*").eq("id", eevee).single()).data!
		expect(p).toMatchObject({ species_id: "espeon", level: 8, hp_max: 70, hp_current: 70, ability_id: "synchronize" })
		expect(p.attributes.dex).toBe(18)
		// and it was logged with the player as the actor
		const log = (await dm.from("campaign_audit").select("actor, summary").eq("table_name", "campaign_pokemon").order("id", { ascending: false }).limit(1).single()).data!
		expect(log.actor).toBe(ashId)
		expect(log.summary).toMatch(/level 7 → 8/)
	})

	test("cheating is refused: too much HP, too many points, unlearnable moves, wrong evolution, wrong ability", async () => {
		const id = (await dm.from("campaign_pokemon").insert({ ...eeveeRow(), exp: 30000 }).select("id").single()).data!.id
		const base = espeonChoices(id)
		expect((await ash.rpc("level_up_pokemon", { ...base, _hp_gain: 35 })).error?.message).toMatch(/HP gain/)
		expect((await ash.rpc("level_up_pokemon", { ...base, _attributes: { ...base._attributes, str: 15 } })).error?.message).toMatch(/points available/)
		expect((await ash.rpc("level_up_pokemon", { ...base, _attributes: { ...base._attributes, dex: 21, wis: 13 } })).error?.message).toMatch(/above 20/)
		expect((await ash.rpc("level_up_pokemon", { ...base, _moves: [{ moveId: "psychic", ppUsed: 0 }, { moveId: "growl", ppUsed: 0 }] })).error?.message).toMatch(/can't learn psychic/)
		expect((await ash.rpc("level_up_pokemon", { ...base, _species: "mewtwo" })).error?.message).toMatch(/cannot evolve/)
		expect((await ash.rpc("level_up_pokemon", { ...base, _ability: "magic-bounce" })).error?.message).toMatch(/abilities/)
		// someone else can't level your Pokémon
		expect((await misty.rpc("level_up_pokemon", base)).error?.message).toMatch(/Not your/)
	})

	test("the DM's milestone switch also unlocks Pokémon level-ups (no EXP needed) up to the Pokémon cap", async () => {
		const id = (await dm.from("campaign_pokemon").insert({ ...eeveeRow(), exp: 0 }).select("id").single()).data!.id
		const before = (await service.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		const choices = espeonChoices(id)
		// switch on, but no Pokémon cap set: still needs the EXP
		await service.from("campaigns").update({ settings: { ...before, trainerLeveling: "milestone", milestoneUnlocked: true, milestoneLevel: 5 } }).eq("id", campaignId)
		expect((await ash.rpc("level_up_pokemon", choices)).error?.message).toMatch(/Needs 30000 XP/)
		// cap 7: level 8 is beyond it
		await service.from("campaigns").update({ settings: { ...before, trainerLeveling: "milestone", milestoneUnlocked: true, milestoneLevel: 5, pokemonMilestoneLevel: 7 } }).eq("id", campaignId)
		expect((await ash.rpc("level_up_pokemon", choices)).error?.message).toMatch(/Needs 30000 XP/)
		// cap 8: allowed without EXP, every other rule still checked
		await service.from("campaigns").update({ settings: { ...before, trainerLeveling: "milestone", milestoneUnlocked: true, milestoneLevel: 5, pokemonMilestoneLevel: 8 } }).eq("id", campaignId)
		expect((await ash.rpc("level_up_pokemon", { ...choices, _hp_gain: 35 })).error?.message).toMatch(/HP gain/)
		expect((await ash.rpc("level_up_pokemon", choices)).error).toBeNull()
		// switch off again: back to EXP
		await service.from("campaigns").update({ settings: { ...before, trainerLeveling: "milestone", milestoneUnlocked: false, pokemonMilestoneLevel: 20 } }).eq("id", campaignId)
		const id2 = (await dm.from("campaign_pokemon").insert({ ...eeveeRow(), exp: 0 }).select("id").single()).data!.id
		expect((await ash.rpc("level_up_pokemon", espeonChoices(id2))).error?.message).toMatch(/Needs 30000 XP/)
		await service.from("campaigns").update({ settings: before }).eq("id", campaignId)
	})

	test("the DM can override (no XP, any choice)", async () => {
		const id = (await dm.from("campaign_pokemon").insert(eeveeRow()).select("id").single()).data!.id
		expect((await dm.rpc("level_up_pokemon", { ...espeonChoices(id), _hp_gain: 99 })).error).toBeNull()
	})

	test("trainer levels by total Pokémon levels: the Renibel example from the rules", async () => {
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		await signUp(`renibel_${run}`, code)
		const renibel = await signedIn(`renibel_${run}`)
		const id = (await renibel.rpc("create_my_trainer", { _campaign: campaignId, _name: "Renibel" })).data as string
		await dm.from("campaign_trainers").update({ level: 4 }).eq("id", id)
		const mons = (await dm.from("campaign_pokemon").insert([4, 4, 3, 2].map((level, i) => pokemonRow(id, { level, slot: i }))).select("id, level")).data!
		// Level 4 = 3 Pokéslots: 4 + 4 + 3 = 11, needs 12 for level 5
		let prog = (await renibel.rpc("trainer_level_progress", { _trainer: id })).data
		expect(prog).toMatchObject({ method: "pokemon-levels", current: 11, target: 12, ready: false })
		expect((await renibel.rpc("level_up_trainer", { _trainer: id })).error?.message).toMatch(/Not ready: 11 of 12/)
		await dm.from("campaign_pokemon").update({ level: 5 }).eq("id", mons[0].id)
		expect((await renibel.rpc("level_up_trainer", { _trainer: id })).data).toBe(5)
		// Level 5 = 4 Pokéslots: 5 + 4 + 3 + 2 = 14
		prog = (await renibel.rpc("trainer_level_progress", { _trainer: id })).data
		expect(prog).toMatchObject({ current: 14, target: 20, ready: false })
		expect((await misty.rpc("level_up_trainer", { _trainer: id })).error).not.toBeNull()
	})

	test("Pokédex and milestone methods; the DM can always level a trainer", async () => {
		const settings = (await dm.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		await dm.from("campaigns").update({ settings: { ...settings, trainerLeveling: "pokedex" } }).eq("id", campaignId)
		await dm.from("campaign_trainers").update({ level: 1, pokedex: { seen: [], caught: ["a", "b", "c", "d", "e", "f", "g", "h"] } }).eq("id", mistyTrainer)
		expect((await misty.rpc("trainer_level_progress", { _trainer: mistyTrainer })).data).toMatchObject({ method: "pokedex", current: 8, target: 8, ready: true })
		expect((await misty.rpc("level_up_trainer", { _trainer: mistyTrainer })).data).toBe(2)
		await dm.from("campaigns").update({ settings: { ...settings, trainerLeveling: "milestone" } }).eq("id", campaignId)
		expect((await misty.rpc("level_up_trainer", { _trainer: mistyTrainer })).error?.message).toMatch(/hasn.t unlocked/)
		// DM unlocks level-ups up to level 3: Misty (Lv2) can level once, then not past the cap
		await dm.from("campaigns").update({ settings: { ...settings, trainerLeveling: "milestone", milestoneUnlocked: true, milestoneLevel: 3 } }).eq("id", campaignId)
		expect((await misty.rpc("trainer_level_progress", { _trainer: mistyTrainer })).data).toMatchObject({ method: "milestone", unlocked: true, target: 3, ready: true })
		expect((await misty.rpc("level_up_trainer", { _trainer: mistyTrainer })).data).toBe(3)
		expect((await misty.rpc("level_up_trainer", { _trainer: mistyTrainer })).error?.message).toMatch(/hasn.t unlocked/)
		await dm.from("campaigns").update({ settings: { ...settings, trainerLeveling: "milestone", milestoneUnlocked: false, milestoneLevel: 5 } }).eq("id", campaignId)
		expect((await misty.rpc("trainer_level_progress", { _trainer: mistyTrainer })).data).toMatchObject({ unlocked: false, ready: false })
		expect((await dm.rpc("level_up_trainer", { _trainer: mistyTrainer })).data).toBe(4)
		await dm.from("campaigns").update({ settings }).eq("id", campaignId)
	})
})

describe("encounters (phase 6)", () => {
	const wild = (overrides: Record<string, unknown> = {}) => ({
		species_id: "pidgey", level: 3, hp_max: 15, attributes: { str: 8, dex: 14, con: 10, int: 6, wis: 10, cha: 8 },
		nature: "Calm", ability_id: "keen-eye", moves: [{ moveId: "tackle", ppUsed: 0 }], shiny: false, ...overrides,
	})

	test("DM creates a draft with wild Pokémon; players only see it once launched (other players can then watch it)", async () => {
		const { data: id, error } = await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { title: "Route 1", biome: "field", participants: [ashTrainer] }, _pokemon: [wild(), wild({ shiny: true })] })
		expect(error).toBeNull()
		const mons = (await dm.from("campaign_pokemon").select("trainer_id, location, encounter_id, shiny").eq("encounter_id", id)).data!
		expect(mons).toHaveLength(2)
		expect(mons.every((m) => m.trainer_id === null && m.location === "none")).toBe(true)
		expect((await ash.from("campaign_encounters").select("id").eq("id", id)).data).toHaveLength(0) // draft: hidden
		await dm.from("campaign_encounters").update({ status: "active" }).eq("id", id)
		expect((await ash.from("campaign_encounters").select("id").eq("id", id)).data).toHaveLength(1)
		expect((await misty.from("campaign_encounters").select("id").eq("id", id)).data).toHaveLength(1) // not a participant: can spectate
		expect((await outsider.from("campaign_encounters").select("id").eq("id", id)).data).toHaveLength(0)
		expect((await ash.from("campaign_pokemon").select("id").eq("encounter_id", id)).data).toHaveLength(0) // wild stats stay hidden
	})

	test("players can't create or change encounters", async () => {
		expect((await ash.rpc("create_encounter", { _campaign: campaignId, _encounter: {}, _pokemon: [] })).error).not.toBeNull()
		const { data: e } = await dm.from("campaign_encounters").select("id").eq("campaign_id", campaignId).limit(1).single()
		expect((await ash.from("campaign_encounters").update({ prize_money: 99999 }).eq("id", e!.id).select()).data ?? []).toHaveLength(0)
	})

	test("NPC trainer battle: team on the NPC trainer's party, with prize money", async () => {
		const npc = (await dm.from("campaign_trainers").insert({ campaign_id: campaignId, name: "Hiker Dave" }).select("id").single()).data!.id
		const { data: id } = await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "trainer", title: "Hiker", npc_trainer_id: npc, prize_money: 1200 }, _pokemon: [wild({ trainer_id: npc }), wild({ trainer_id: npc })] })
		const mons = (await dm.from("campaign_pokemon").select("trainer_id, location").eq("encounter_id", id)).data!
		expect(mons.every((m) => m.trainer_id === npc && m.location === "party")).toBe(true)
		expect((await dm.from("campaign_encounters").select("prize_money").eq("id", id).single()).data?.prize_money).toBe(1200)
	})

	test("clean up removes unowned generated Pokémon not in a draft or live encounter", async () => {
		const { data: keep } = await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { title: "Keep" }, _pokemon: [wild()] })
		const { data: done } = await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { title: "Done", status: "ended" }, _pokemon: [wild(), wild()] })
		expect((await ash.rpc("cleanup_generated_pokemon", { _campaign: campaignId })).error).not.toBeNull()
		const { data: n } = await dm.rpc("cleanup_generated_pokemon", { _campaign: campaignId })
		expect(n).toBeGreaterThanOrEqual(2)
		expect((await dm.from("campaign_pokemon").select("id").eq("encounter_id", done)).data).toHaveLength(0)
		expect((await dm.from("campaign_pokemon").select("id").eq("encounter_id", keep)).data).toHaveLength(1)
	})
})

describe("battles (phase 7) and owner requests", () => {
	const wild = (overrides: Record<string, unknown> = {}) => ({
		species_id: "pidgey", level: 3, hp_max: 20, attributes: { str: 8, dex: 14, con: 10, int: 6, wis: 10, cha: 8 },
		nature: "Calm", ability_id: "keen-eye", moves: [{ moveId: "tackle", ppUsed: 0 }], shiny: false, ...overrides,
	})
	let enc: string
	let wildIds: string[]

	beforeAll(async () => {
		await dm.from("campaign_pokemon").update({ hp_current: 20, location: "party" }).eq("id", mistyMon)
		enc = (await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { title: "Battle test", participants: [mistyTrainer], reveal: { hp: false, level: true, moves: false } }, _pokemon: [wild(), wild({ species_id: "spearow" })] })).data
		wildIds = (await dm.from("campaign_pokemon").select("id").eq("encounter_id", enc).order("slot")).data!.map((r) => r.id)
	})

	test("starting a battle: nobody's lead is picked for them; each player chooses who to throw out", async () => {
		expect((await misty.rpc("start_battle", { _encounter: enc })).error).not.toBeNull()
		expect((await dm.rpc("start_battle", { _encounter: enc })).error).toBeNull()
		const e = (await misty.from("campaign_encounters").select("initiative, active, round").eq("id", enc).single()).data!
		expect(e.initiative).toHaveLength(2) // just the 2 wild; Misty has not chosen yet
		expect(e.active[mistyTrainer]).toBeUndefined()
		expect(e.round).toBe(1)
		expect((await ash.rpc("switch_pokemon", { _encounter: enc, _trainer: mistyTrainer, _pokemon: mistyMon })).error).not.toBeNull()
		expect((await misty.rpc("switch_pokemon", { _encounter: enc, _trainer: mistyTrainer, _pokemon: mistyMon })).error).toBeNull()
		const e2 = (await misty.from("campaign_encounters").select("initiative, active, fought").eq("id", enc).single()).data!
		expect(e2.active[mistyTrainer]).toEqual([mistyMon])
		expect(e2.initiative).toHaveLength(3)
		expect(e2.initiative[2]).toMatchObject({ pokemonId: mistyMon, trainerId: mistyTrainer, side: "player", total: null })
		expect(e2.fought).toContain(mistyMon)
	})

	test("players enter their own initiative total; not others'; only the DM advances turns", async () => {
		const e = (await misty.from("campaign_encounters").select("initiative, active").eq("id", enc).single()).data!
		const mine = e.active[mistyTrainer][0]
		expect((await misty.rpc("set_initiative", { _encounter: enc, _pokemon: mine, _total: 17 })).error).toBeNull()
		expect((await misty.rpc("set_initiative", { _encounter: enc, _pokemon: wildIds[0], _total: 30 })).error).not.toBeNull()
		expect((await ash.rpc("set_initiative", { _encounter: enc, _pokemon: mine, _total: 1 })).error).not.toBeNull()
		expect((await dm.rpc("set_initiative", { _encounter: enc, _pokemon: wildIds[0], _total: 12 })).error).toBeNull()
		expect((await misty.rpc("next_turn", { _encounter: enc })).error).not.toBeNull()
		expect((await dm.rpc("next_turn", { _encounter: enc })).error).toBeNull()
		const after = (await misty.from("campaign_encounters").select("initiative, turn").eq("id", enc).single()).data!
		expect(after.initiative.find((x: { pokemonId: string }) => x.pokemonId === mine).total).toBe(17)
		expect(after.turn).toBe(1)
	})

	test("the player view hides what the DM has not revealed", async () => {
		const v = (await misty.rpc("encounter_view", { _encounter: enc })).data
		expect(v.enemies).toHaveLength(2)
		expect(v.enemies[0].hp.current).toBeUndefined()
		expect(v.enemies[0].level).toBe(3)
		expect(v.enemies[0].moves).toBeNull()
		expect(v.allies[0].active[0].hp.current).toBe(20)
		// other players in the campaign can watch (spectate) but not act; outsiders can't even watch
		const watched = await ash.rpc("encounter_view", { _encounter: enc })
		expect(watched.error).toBeNull()
		expect(watched.data.enemies[0].hp.current).toBeUndefined()
		expect((await ash.rpc("encounter_damage", { _encounter: enc, _target: wildIds[0], _amount: 1 })).error).not.toBeNull()
		expect((await outsider.rpc("encounter_view", { _encounter: enc })).error).not.toBeNull()
		expect((await ash.from("campaign_encounters").select("id").eq("id", enc)).data).toHaveLength(1)
		// only the DM sees catch DCs, even if an old "reveal DC" flag is set
		await dm.from("campaign_encounters").update({ reveal: { hp: false, level: true, moves: false, dc: true } }).eq("id", enc)
		expect((await misty.rpc("encounter_catch_dcs", { _encounter: enc })).data).toEqual({})
		await dm.from("campaign_encounters").update({ reveal: { hp: false, level: true, moves: false } }).eq("id", enc)
	})

	test("players report damage against opponents (and recoil on their own Pokémon) but cannot heal; fainting is recorded", async () => {
		expect((await misty.rpc("encounter_damage", { _encounter: enc, _target: ashMon, _amount: 5 })).error).not.toBeNull() // another player's Pokémon
		expect((await misty.rpc("encounter_damage", { _encounter: enc, _target: mistyMon, _amount: -5 })).error).not.toBeNull() // no self-healing here
		expect((await misty.rpc("encounter_damage", { _encounter: enc, _target: mistyMon, _amount: 0, _note: "Recoil!" })).error).toBeNull() // recoil on your own Pokémon
		expect((await misty.rpc("encounter_damage", { _encounter: enc, _target: wildIds[1], _amount: -5 })).error).not.toBeNull()
		expect((await misty.rpc("encounter_damage", { _encounter: enc, _target: wildIds[1], _amount: 25 })).data).toBe(0)
		const e = (await dm.from("campaign_encounters").select("defeated, log").eq("id", enc).single()).data!
		expect(e.defeated).toContain(wildIds[1])
		expect(e.log.join(" ")).toMatch(/fainted/)
	})

	test("catch DC: 2024 formula by default, the DM can change it, players cannot", async () => {
		const dcs = (await dm.rpc("encounter_catch_dcs", { _encounter: enc })).data
		expect(dcs[wildIds[0]]).toMatchObject({ dc: 13, auto: 13, override: false }) // Pidgey Lv3, SR 1/2, full HP
		expect((await misty.rpc("set_catch_dc", { _encounter: enc, _pokemon: wildIds[0], _dc: 1 })).error).not.toBeNull()
		expect((await dm.rpc("set_catch_dc", { _encounter: enc, _pokemon: wildIds[0], _dc: 15 })).error).toBeNull()
		expect((await dm.rpc("encounter_catch_dcs", { _encounter: enc })).data[wildIds[0]]).toMatchObject({ dc: 15, override: true })
	})

	test("capture: needs a ball, uses it, checks the DC, moves the Pokémon to the catcher, marks caught", async () => {
		expect((await misty.rpc("attempt_capture", { _encounter: enc, _trainer: mistyTrainer, _target: wildIds[0], _ball: "poke-ball", _roll: 30 })).error?.message).toMatch(/no Poke Ball/i)
		await dm.from("campaign_inventory").upsert({ trainer_id: mistyTrainer, item_id: "poke-ball", quantity: 2 })
		const missRes = await misty.rpc("attempt_capture", { _encounter: enc, _trainer: mistyTrainer, _target: wildIds[0], _ball: "poke-ball", _roll: 14 })
		const miss = missRes.data
		expect(miss).toMatchObject({ caught: false, dc: 15 })
		const hitRes = await misty.rpc("attempt_capture", { _encounter: enc, _trainer: mistyTrainer, _target: wildIds[0], _ball: "poke-ball", _roll: 15 })
		const hit = hitRes.data
		expect(hit.caught).toBe(true)
		expect((await misty.from("campaign_pokemon").select("trainer_id").eq("id", wildIds[0]).single()).data?.trainer_id).toBe(mistyTrainer)
		expect((await misty.from("campaign_inventory").select("item_id").eq("trainer_id", mistyTrainer).eq("item_id", "poke-ball")).data).toHaveLength(0)
		expect((await misty.from("campaign_trainers").select("pokedex").eq("id", mistyTrainer).single()).data?.pokedex.caught).toContain("pidgey")
	})

	test("the DM plays the opposing side: sees attributes, spends PP, a wild Pokémon can flee; players only announce a run", async () => {
		const v = (await dm.rpc("encounter_view", { _encounter: enc })).data
		const byId = (list: { id: string }[]) => list.find((x) => x.id === wildIds[1]) as unknown as Record<string, unknown> & { attributes: { dex: number } | null }
		expect(byId(v.enemies).attributes?.dex).toBe(14)
		expect(byId((await misty.rpc("encounter_view", { _encounter: enc })).data.enemies).attributes).toBeNull()
		expect((await misty.rpc("battle_spend_pp", { _encounter: enc, _pokemon: wildIds[1], _move: "tackle" })).error).not.toBeNull()
		expect((await dm.rpc("battle_spend_pp", { _encounter: enc, _pokemon: wildIds[1], _move: "tackle" })).error).toBeNull()
		expect((await dm.from("campaign_pokemon").select("moves").eq("id", wildIds[1]).single()).data!.moves[0].ppUsed).toBe(1)
		expect((await misty.rpc("battle_run", { _encounter: enc, _pokemon: wildIds[1] })).error).not.toBeNull()
		expect((await misty.rpc("battle_run", { _encounter: enc, _trainer: mistyTrainer })).error).toBeNull()
		expect((await dm.rpc("battle_run", { _encounter: enc, _pokemon: wildIds[1] })).error).toBeNull()
		const e = (await dm.from("campaign_encounters").select("fled, initiative, log").eq("id", enc).single()).data!
		expect(e.fled).toContain(wildIds[1])
		expect(e.initiative.some((x: { pokemonId: string }) => x.pokemonId === wildIds[1])).toBe(false)
		expect(e.log.join(" ")).toMatch(/trying to run away.*fled!/)
		expect(byId((await dm.rpc("encounter_view", { _encounter: enc })).data.enemies).fled).toBe(true)
	})

	test("a species met in battle only counts as seen once the battle ends (its type stays hidden until then)", async () => {
		const dex = (await misty.from("campaign_trainers").select("pokedex").eq("id", mistyTrainer).single()).data!.pokedex
		expect(dex.seen).not.toContain("spearow")
	})

	test("end of battle: confirmed awards apply XP and money; players cannot end it", async () => {
		const before = (await service.from("campaign_trainers").select("money").eq("id", mistyTrainer).single()).data!.money
		const exp0 = (await service.from("campaign_pokemon").select("exp").eq("id", mistyMon).single()).data!.exp
		expect((await misty.rpc("end_encounter", { _encounter: enc, _awards: [] })).error).not.toBeNull()
		expect((await dm.rpc("end_encounter", { _encounter: enc, _awards: [{ trainerId: mistyTrainer, money: 300, pokemon: [{ id: mistyMon, exp: 360 }] }] })).error).toBeNull()
		expect((await service.from("campaign_trainers").select("money").eq("id", mistyTrainer).single()).data!.money).toBe(before + 300)
		expect((await service.from("campaign_pokemon").select("exp").eq("id", mistyMon).single()).data!.exp).toBe(exp0 + 360)
		expect((await dm.rpc("encounter_damage", { _encounter: enc, _target: wildIds[1], _amount: 1 })).error?.message).toMatch(/over/)
		expect((await misty.from("campaign_trainers").select("pokedex").eq("id", mistyTrainer).single()).data!.pokedex.seen).toEqual(expect.arrayContaining(["pidgey", "spearow"]))
	})

	test("action economy: action, bonus action and reaction once per turn; the turn ends by itself when nothing is left", async () => {
		const id = (await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "wild", title: "Economy", participants: [mistyTrainer], status: "active" }, _pokemon: [wild()] })).data
		const foe = (await dm.from("campaign_pokemon").select("id").eq("encounter_id", id).single()).data!.id
		await service.from("campaign_pokemon").update({ hp_current: 20 }).eq("id", mistyMon)
		await dm.rpc("start_battle", { _encounter: id })
		await misty.rpc("switch_pokemon", { _encounter: id, _trainer: mistyTrainer, _pokemon: mistyMon })
		await misty.rpc("set_initiative", { _encounter: id, _pokemon: mistyMon, _total: 20 })
		await dm.rpc("set_initiative", { _encounter: id, _pokemon: foe, _total: 5 })
		const read = async () => (await dm.from("campaign_encounters").select("turn, round, economy").eq("id", id).single()).data!
		expect((await read()).turn).toBe(0) // Misty first
		// players can't spend for Pokémon that aren't theirs; spectators can't act
		expect((await misty.rpc("battle_act", { _encounter: id, _pokemon: foe, _cost: "action" })).error).not.toBeNull()
		expect((await ash.rpc("battle_act", { _encounter: id, _pokemon: mistyMon, _cost: "action" })).error).not.toBeNull()
		// a reaction doesn't end the turn; the action does when no bonus action is usable
		expect((await misty.rpc("battle_act", { _encounter: id, _pokemon: mistyMon, _cost: "reaction" })).data).toMatchObject({ turnEnded: false })
		expect((await misty.rpc("battle_act", { _encounter: id, _pokemon: mistyMon, _cost: "reaction" })).error?.message).toMatch(/No reaction left/)
		expect((await misty.rpc("battle_act", { _encounter: id, _pokemon: mistyMon, _cost: "action", _has_bonus: true })).data).toMatchObject({ turnEnded: false })
		expect((await misty.rpc("battle_act", { _encounter: id, _pokemon: mistyMon, _cost: "bonus" })).data).toMatchObject({ turnEnded: true })
		let e = await read()
		expect(e.turn).toBe(1)
		// the foe acts (DM); its action ends its turn → new round, Misty's Pokémon gets everything back
		expect((await misty.rpc("end_my_turn", { _encounter: id })).error).not.toBeNull() // not Misty's turn
		expect((await dm.rpc("battle_act", { _encounter: id, _pokemon: foe, _cost: "action" })).data).toMatchObject({ turnEnded: true })
		e = await read()
		expect(e).toMatchObject({ turn: 0, round: 2 })
		expect(e.economy[mistyMon]).toBeUndefined()
		// a player can end their own turn early
		expect((await misty.rpc("end_my_turn", { _encounter: id })).error).toBeNull()
		expect((await read()).turn).toBe(1)
		await dm.from("campaign_encounters").update({ status: "ended" }).eq("id", id)
	})

	test("players set the quantities in their own bag; not anyone else's", async () => {
		expect((await misty.rpc("set_item_quantity", { _trainer: mistyTrainer, _item: "potion", _quantity: 4 })).error).toBeNull()
		expect((await misty.from("campaign_inventory").select("quantity").eq("trainer_id", mistyTrainer).eq("item_id", "potion").single()).data!.quantity).toBe(4)
		expect((await misty.rpc("set_item_quantity", { _trainer: mistyTrainer, _item: "potion", _quantity: 1 })).error).toBeNull()
		expect((await misty.rpc("set_item_quantity", { _trainer: ashTrainer, _item: "potion", _quantity: 9 })).error).not.toBeNull()
		expect((await misty.rpc("set_item_quantity", { _trainer: mistyTrainer, _item: "potion", _quantity: -1 })).error).not.toBeNull()
		expect((await misty.rpc("set_item_quantity", { _trainer: mistyTrainer, _item: "potion", _quantity: 0 })).error).toBeNull()
		expect((await misty.from("campaign_inventory").select("item_id").eq("trainer_id", mistyTrainer).eq("item_id", "potion")).data).toHaveLength(0)
	})

	test("send-out count: the DM chooses how many Pokémon a trainer has out at once", async () => {
		const npc = (await dm.from("campaign_trainers").insert({ campaign_id: campaignId, name: "Twins" }).select("id").single()).data!.id
		const team = ["geodude", "onix", "zubat"].map((species_id) => wild({ species_id, trainer_id: npc }))
		const id = (await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "trainer", title: "Double", npc_trainer_id: npc, participants: [mistyTrainer], status: "active" }, _pokemon: team })).data
		const mons = (await dm.from("campaign_pokemon").select("id, species_id").eq("trainer_id", npc).order("slot")).data!
		const [geo, onix, zubat] = ["geodude", "onix", "zubat"].map((sp) => mons.find((m) => m.species_id === sp)!.id)
		expect((await misty.rpc("set_send_out", { _encounter: id, _trainer: npc, _count: 2 })).error).not.toBeNull()
		expect((await dm.rpc("set_send_out", { _encounter: id, _trainer: npc, _count: 9 })).error).not.toBeNull()
		expect((await dm.rpc("set_send_out", { _encounter: id, _trainer: npc, _count: 2 })).error).toBeNull()
		expect((await dm.rpc("start_battle", { _encounter: id, _npc_leads: [zubat, onix] })).error).toBeNull()
		let e = (await dm.from("campaign_encounters").select("active, initiative, log").eq("id", id).single()).data!
		expect(e.active[npc]).toEqual([zubat, onix])
		expect(e.initiative).toHaveLength(2)
		expect(e.log.at(-1)).toMatch(/Twins sent out Zubat and Onix!/)
		// full: a third needs a Pokémon to swap with
		expect((await dm.rpc("switch_pokemon", { _encounter: id, _trainer: npc, _pokemon: geo })).error?.message).toMatch(/Choose which one to swap/)
		expect((await dm.rpc("switch_pokemon", { _encounter: id, _trainer: npc, _pokemon: geo, _replace: zubat })).error).toBeNull()
		e = (await dm.from("campaign_encounters").select("active, initiative, log").eq("id", id).single()).data!
		expect(e.active[npc]).toEqual([geo, onix])
		expect(e.initiative.map((x: { pokemonId: string }) => x.pokemonId)).toEqual([geo, onix])
		// the player's count shows in their view
		await dm.rpc("set_send_out", { _encounter: id, _trainer: mistyTrainer, _count: 2 })
		const v = (await misty.rpc("encounter_view", { _encounter: id })).data
		expect(v.allies[0]).toMatchObject({ sendOut: 2, active: [] })
		expect(v.allies[0].available).toBeGreaterThanOrEqual(1)
		await dm.from("campaign_encounters").update({ status: "ended" }).eq("id", id)
	})

	test("multi-Pokémon battle: a catch or a knock-out takes that Pokémon out of the fight and the turn stays put; an empty total never breaks the order", async () => {
		const team = ["pidgey", "rattata", "spearow"].map((species_id) => wild({ species_id }))
		const id = (await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "wild", title: "Grass", participants: [mistyTrainer], status: "active" }, _pokemon: team })).data
		const mons = (await dm.from("campaign_pokemon").select("id, species_id").eq("encounter_id", id)).data!
		const [a, b, c] = ["pidgey", "rattata", "spearow"].map((sp) => mons.find((m) => m.species_id === sp)!.id)
		await service.from("campaign_pokemon").update({ hp_current: 20 }).eq("id", mistyMon)
		expect((await dm.rpc("start_battle", { _encounter: id })).error).toBeNull()
		expect((await misty.rpc("switch_pokemon", { _encounter: id, _trainer: mistyTrainer, _pokemon: mistyMon })).error).toBeNull()
		for (const [p, t] of [[mistyMon, 20], [a, 15], [b, 10], [c, 5]] as const) await dm.rpc("set_initiative", { _encounter: id, _pokemon: p, _total: t })
		await dm.rpc("next_turn", { _encounter: id }); await dm.rpc("next_turn", { _encounter: id }) // Rattata's turn
		const read = async () => (await dm.from("campaign_encounters").select("initiative, turn, round, active").eq("id", id).single()).data!
		/** in turn order (highest total first, no total last) */
		const ids = (e: { initiative: { pokemonId: string, total: number | null }[] }) =>
			e.initiative.map((x, i) => ({ x, i })).sort((p, q) => (q.x.total ?? -99) - (p.x.total ?? -99) || p.i - q.i).map(({ x }) => x.pokemonId)
		// clearing a total keeps the entry (it used to become null and freeze every battle screen)
		expect((await dm.rpc("set_initiative", { _encounter: id, _pokemon: c, _total: null })).error).toBeNull()
		let e = await read()
		expect(e.initiative.every((x: unknown) => x && typeof x === "object")).toBe(true)
		expect(e.initiative.find((x: { pokemonId: string }) => x.pokemonId === c).total).toBeNull()
		await dm.rpc("set_initiative", { _encounter: id, _pokemon: c, _total: 5 })
		// catching Pidgey (ahead of Rattata in the order) keeps it Rattata's turn
		await dm.from("campaign_inventory").upsert({ trainer_id: mistyTrainer, item_id: "poke-ball", quantity: 1 })
		expect((await misty.rpc("attempt_capture", { _encounter: id, _trainer: mistyTrainer, _target: a, _ball: "poke-ball", _roll: 40 })).data?.caught).toBe(true)
		e = await read()
		expect(ids(e)).toEqual([mistyMon, b, c])
		expect(e.turn).toBe(1)
		// Rattata is knocked out on its turn: it leaves, and the turn passes to Spearow
		await misty.rpc("encounter_damage", { _encounter: id, _target: b, _amount: 99 })
		e = await read()
		expect(ids(e)).toEqual([mistyMon, c])
		expect(e.turn).toBe(1)
		const v = (await dm.rpc("encounter_view", { _encounter: id })).data
		expect(v.enemies.map((x: { id: string }) => x.id)).not.toContain(a)
		// a player's Pokémon that faints leaves the field too, so the player picks the next one
		await dm.rpc("encounter_damage", { _encounter: id, _target: mistyMon, _amount: 99 })
		e = await read()
		expect(e.active[mistyTrainer]).toEqual([])
		expect(ids(e)).toEqual([c])
		expect(e.turn).toBe(0)
		// the DM healing a knocked-out wild Pokémon brings it back into the order
		await dm.rpc("encounter_damage", { _encounter: id, _target: b, _amount: -5 })
		expect(ids(await read())).toEqual([c, b])
		await service.from("campaign_pokemon").update({ hp_current: 20 }).eq("id", mistyMon)
		await dm.from("campaign_encounters").update({ status: "ended" }).eq("id", id)
	})

	test("per-trainer party size is set by the DM; players cannot change it", async () => {
		expect((await misty.from("campaign_trainers").update({ party_size: 12 }).eq("id", mistyTrainer)).error).not.toBeNull()
		await dm.from("campaign_trainers").update({ party_size: 1 }).eq("id", mistyTrainer)
		const extra = await dm.from("campaign_pokemon").insert(pokemonRow(mistyTrainer, { slot: 9 }))
		expect(extra.error?.message).toMatch(/Party is full \(1/)
		await dm.from("campaign_trainers").update({ party_size: null }).eq("id", mistyTrainer)
	})

	test("players see what is in the other players' parties, not their PCs", async () => {
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		await signUp(`gary2_${run}`, code)
		const gary = await signedIn(`gary2_${run}`)
		const garyTrainer = (await gary.rpc("create_my_trainer", { _campaign: campaignId, _name: "Gary" })).data
		await dm.from("campaign_pokemon").insert([pokemonRow(garyTrainer, { species_id: "eevee" }), pokemonRow(garyTrainer, { species_id: "mew", location: "box" })])
		const ashDex = (await ash.from("campaign_trainers").select("pokedex").eq("id", ashTrainer).single()).data!.pokedex
		expect(ashDex.seen).toContain("eevee")
		expect(ashDex.seen).not.toContain("mew")
	})

	test("using an item decreases it automatically and applies its effect to your Pokémon", async () => {
		await dm.from("campaign_inventory").upsert({ trainer_id: mistyTrainer, item_id: "potion", quantity: 2 })
		await dm.from("campaign_pokemon").update({ hp_current: 5, status: ["poisoned", "confused"] }).eq("id", mistyMon)
		expect((await misty.rpc("use_item", { _trainer: mistyTrainer, _item: "potion", _target: mistyMon, _heal: 7 })).data).toBe(1)
		expect((await service.from("campaign_pokemon").select("hp_current").eq("id", mistyMon).single()).data!.hp_current).toBe(12)
		await dm.from("campaign_inventory").upsert({ trainer_id: mistyTrainer, item_id: "antidote", quantity: 1 })
		expect((await misty.rpc("use_item", { _trainer: mistyTrainer, _item: "antidote", _target: mistyMon, _cure: ["poisoned", "badly-poisoned"] })).data).toBe(0)
		expect((await service.from("campaign_pokemon").select("status").eq("id", mistyMon).single()).data!.status).toEqual(["confused"])
		expect((await misty.from("campaign_inventory").select().eq("trainer_id", mistyTrainer).eq("item_id", "antidote")).data).toHaveLength(0)
		expect((await ash.rpc("use_item", { _trainer: mistyTrainer, _item: "potion" })).error).not.toBeNull()
		expect((await misty.rpc("use_item", { _trainer: mistyTrainer, _item: "potion", _target: ashMon, _heal: 5 })).error).not.toBeNull()
	})

	test("players edit their own trainer sheet (not others'); level and money stay DM-only", async () => {
		const sheet = { attributes: { str: 10, dex: 14, con: 12, int: 13, wis: 15, cha: 8 }, hpMax: 9, ac: 12, path: "Researcher", skills: { nature: 1 } }
		expect((await ash.from("campaign_trainers").update({ sheet, hp_current: 7 }).eq("id", ashTrainer)).error).toBeNull()
		expect((await service.from("campaign_trainers").select("sheet").eq("id", ashTrainer).single()).data!.sheet.path).toBe("Researcher")
		expect((await ash.from("campaign_trainers").update({ sheet: {} }).eq("id", mistyTrainer).select()).data ?? []).toHaveLength(0)
		expect((await ash.from("campaign_trainers").update({ sheet, money: 1 }).eq("id", ashTrainer)).error).not.toBeNull()
	})

	test("players change their own Pokémon's moves to anything learnable at its level; PP kept", async () => {
		const id = (await dm.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { species_id: "bulbasaur", level: 6, location: "box", moves: [{ moveId: "tackle", ppUsed: 4 }] })).select("id").single()).data!.id
		expect((await ash.rpc("set_moves", { _pokemon: id, _moves: ["tackle", "vine-whip", "razor-leaf", "growl"] })).error).toBeNull()
		const p = (await ash.from("campaign_pokemon").select("moves").eq("id", id).single()).data!
		expect(p.moves).toEqual([{ moveId: "tackle", ppUsed: 4 }, { moveId: "vine-whip", ppUsed: 0 }, { moveId: "razor-leaf", ppUsed: 0 }, { moveId: "growl", ppUsed: 0 }])
		expect((await ash.rpc("set_moves", { _pokemon: id, _moves: ["seed-bomb"] })).error?.message).toMatch(/can't learn seed-bomb/)
		expect((await ash.rpc("set_moves", { _pokemon: id, _moves: ["tackle", "growl", "vine-whip", "razor-leaf", "leech-seed"] })).error?.message).toMatch(/at most 4/)
		expect((await misty.rpc("set_moves", { _pokemon: id, _moves: ["tackle"] })).error).not.toBeNull()
	})
})

describe("Foundry import (trimmed copy of the real export)", () => {
	const root = path.resolve(__dirname, "../..")
	const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"))
	const data = {
		species: new Map(read("static/data/pokemon.json").items.map((x: { id: string }) => [x.id, x])),
		moves: new Map(read("static/data/moves.json").moves.map((x: { id: string }) => [x.id, x])),
		items: new Map(read("static/data/items.json").items.map((x: { id: string }) => [x.id, x])),
		abilities: new Map(read("static/data/abilities.json").items.map((x: { id: string }) => [x.id, x])),
		origins: read("static/data/origins.json").items,
	}
	const payload = () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const plan = planImport(read("test/fixtures/foundry-export.trimmed.json") as FoundryExport, data as any)
		return plan.players.map((p) => ({
			ownerId: dawnId,
			trainer: p.trainer,
			pokemon: p.pokemon.map((m) => ({ ...m, hpMax: m.hp.max, hpCurrent: m.hp.current })),
		}))
	}
	let dawnId: string
	beforeAll(async () => {
		const { data: code } = await dm.rpc("create_invite", { _campaign: campaignId })
		await signUp(`importee_${run}`, code)
		const c = await signedIn(`importee_${run}`)
		dawnId = (await c.auth.getUser()).data.user!.id
	})

	test("players cannot import", async () => {
		expect((await ash.rpc("import_foundry", { _campaign: campaignId, _players: payload() })).error).not.toBeNull()
	})

	test("DM import creates the trainer, sheet, bag and Pokémon (party vs PC) for the chosen account", async () => {
		const r = await dm.rpc("import_foundry", { _campaign: campaignId, _players: payload() })
		expect(r.error).toBeNull()
		expect(r.data).toMatchObject({ created: 3 })
		const t = (await service.from("campaign_trainers").select("*").eq("campaign_id", campaignId).eq("source_ref", `foundry:${read("test/fixtures/foundry-export.trimmed.json").actors.find((a: { type: string }) => a.type === "character")._id}`).single()).data!
		expect(t).toMatchObject({ name: "Aegis", owner_id: dawnId, level: 3, money: 3830 })
		expect(t.sheet.path).toBe("Ace Trainer")
		const bag = (await service.from("campaign_inventory").select("item_id, quantity").eq("trainer_id", t.id)).data!
		expect(bag).toEqual(expect.arrayContaining([{ item_id: "poke-ball", quantity: 16 }]))
		const mons = (await service.from("campaign_pokemon").select("species_id, location, nature, shiny").eq("trainer_id", t.id)).data!
		expect(mons.find((m) => m.species_id === "sprigatito")).toMatchObject({ location: "party", nature: "Hardy", shiny: true })
		expect(mons.find((m) => m.species_id === "galarian-zigzagoon")?.location).toBe("box")
		expect(t.pokedex.caught).toEqual(expect.arrayContaining(["sprigatito", "galarian-zigzagoon"]))
	})

	test("re-running updates in place (no duplicates)", async () => {
		await dm.rpc("import_foundry", { _campaign: campaignId, _players: payload() })
		const r = await dm.rpc("import_foundry", { _campaign: campaignId, _players: payload() })
		expect(r.data).toMatchObject({ created: 0, updated: 3 })
		expect((await service.from("campaign_trainers").select("id").eq("campaign_id", campaignId).like("source_ref", "foundry:%")).data).toHaveLength(1)
		expect((await service.from("campaign_pokemon").select("id").eq("campaign_id", campaignId).like("source_ref", "foundry:%")).data).toHaveLength(2)
	})
})

test("an encounter's Pokémon are registered as seen for the participants when it ends, not before", async () => {
	const npc = (await dm.from("campaign_trainers").insert({ campaign_id: campaignId, name: "Leader Test" }).select("id").single()).data!.id
	const { data: liveId } = await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "trainer", status: "active", title: "Live now", npc_trainer_id: npc, participants: [ashTrainer] },
		_pokemon: [{ trainer_id: npc, species_id: "golduck", level: 8, hp_max: 40, attributes: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, nature: "Hardy", ability_id: "damp", moves: [] }] })
	expect((await ash.from("campaign_trainers").select("pokedex").eq("id", ashTrainer).single()).data!.pokedex.seen).not.toContain("golduck")
	await dm.from("campaign_encounters").update({ status: "ended" }).eq("id", liveId)
	expect((await ash.from("campaign_trainers").select("pokedex").eq("id", ashTrainer).single()).data!.pokedex.seen).toContain("golduck")
})

describe("shops, loot and trades (phase 8)", () => {
	test("DM gives items (stacking) and charges money; refuses when they can't afford it; players can't", async () => {
		await dm.from("campaign_trainers").update({ money: 1000 }).eq("id", ashTrainer)
		await dm.from("campaign_inventory").upsert({ trainer_id: ashTrainer, item_id: "potion", quantity: 1 })
		const r = await dm.rpc("dm_give_items", { _trainer: ashTrainer, _items: [{ itemId: "potion", quantity: 2 }, { itemId: "repel", quantity: 1 }], _cost: 950 })
		expect(r.error).toBeNull()
		expect(r.data).toBe(50)
		const bag = (await service.from("campaign_inventory").select("item_id, quantity").eq("trainer_id", ashTrainer)).data!
		expect(bag.find((b) => b.item_id === "potion")?.quantity).toBe(3)
		expect((await dm.rpc("dm_give_items", { _trainer: ashTrainer, _items: [{ itemId: "potion", quantity: 1 }], _cost: 500 })).error?.message).toMatch(/costs/)
		expect((await ash.rpc("dm_give_items", { _trainer: ashTrainer, _items: [{ itemId: "master-ball", quantity: 9 }], _cost: 0 })).error).not.toBeNull()
	})

	test("trade: offer, accept, swap Pokémon/items/money; checks ownership; DM approval when the setting is on", async () => {
		const mine = (await dm.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { species_id: "ponyta", location: "box" })).select("id").single()).data!.id
		const theirs = (await dm.from("campaign_pokemon").insert(pokemonRow(mistyTrainer, { species_id: "horsea", location: "box" })).select("id").single()).data!.id
		await dm.from("campaign_trainers").update({ money: 500 }).eq("id", mistyTrainer)
		// can't offer something you don't own
		expect((await ash.rpc("propose_trade", { _from: ashTrainer, _to: mistyTrainer, _offer: { pokemon: [theirs] }, _request: {} })).error).not.toBeNull()
		const { data: id, error } = await ash.rpc("propose_trade", { _from: ashTrainer, _to: mistyTrainer, _offer: { pokemon: [mine], items: [], money: 0 }, _request: { pokemon: [theirs], items: [], money: 100 }, _message: "Fire for water?" })
		expect(error).toBeNull()
		expect((await ash.rpc("respond_trade", { _trade: id, _accept: true })).error).not.toBeNull() // only Misty answers
		expect((await misty.rpc("respond_trade", { _trade: id, _accept: true })).data).toBe("completed")
		expect((await service.from("campaign_pokemon").select("trainer_id").eq("id", mine).single()).data!.trainer_id).toBe(mistyTrainer)
		expect((await service.from("campaign_pokemon").select("trainer_id").eq("id", theirs).single()).data!.trainer_id).toBe(ashTrainer)
		expect((await service.from("campaign_trainers").select("money").eq("id", mistyTrainer).single()).data!.money).toBe(400)
		expect((await service.from("campaign_trainers").select("pokedex").eq("id", ashTrainer).single()).data!.pokedex.caught).toContain("horsea")

		const settings = (await dm.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		await dm.from("campaigns").update({ settings: { ...settings, tradeApproval: true } }).eq("id", campaignId)
		const { data: id2 } = await ash.rpc("propose_trade", { _from: ashTrainer, _to: mistyTrainer, _offer: { money: 10 }, _request: {} })
		expect((await misty.rpc("respond_trade", { _trade: id2, _accept: true })).data).toBe("accepted")
		expect((await misty.rpc("approve_trade", { _trade: id2, _approve: true })).error).not.toBeNull()
		expect((await dm.rpc("approve_trade", { _trade: id2, _approve: true })).data).toBe("completed")
		await dm.from("campaigns").update({ settings }).eq("id", campaignId)
	})
})

describe("campaign export / import (phase 9)", () => {
	test("export → import into a new campaign copies trainers, Pokémon, bags, encounters; owners matched by username", async () => {
		expect((await ash.rpc("export_campaign", { _campaign: campaignId })).error).not.toBeNull()
		const { data: backup, error } = await dm.rpc("export_campaign", { _campaign: campaignId })
		expect(error).toBeNull()
		expect(backup.format).toBe("table-companion-campaign")
		const { data: copyId } = await dm.rpc("create_campaign", { _name: `Restore ${run}` })
		// Ash joins the copy so his trainer reconnects to his account
		const { data: code } = await dm.rpc("create_invite", { _campaign: copyId })
		await ash.rpc("redeem_invite", { _code: code })
		expect((await ash.rpc("import_campaign", { _campaign: copyId, _data: backup })).error).not.toBeNull()
		const r = await dm.rpc("import_campaign", { _campaign: copyId, _data: backup })
		expect(r.error).toBeNull()
		expect(r.data.trainers).toBe(backup.trainers.length)
		expect(r.data.pokemon).toBe(backup.pokemon.length)
		const ashCopy = (await service.from("campaign_trainers").select("id, owner_id, money").eq("campaign_id", copyId).eq("name", "Ash").single()).data!
		expect(ashCopy.owner_id).toBe(ashId)
		const original = (await service.from("campaign_trainers").select("money").eq("id", ashTrainer).single()).data!
		expect(ashCopy.money).toBe(original.money)
		expect((await service.from("campaign_pokemon").select("id").eq("trainer_id", ashCopy.id)).data!.length)
			.toBe((await service.from("campaign_pokemon").select("id").eq("trainer_id", ashTrainer)).data!.length)
		// restoring again replaces rather than duplicates
		await dm.rpc("import_campaign", { _campaign: copyId, _data: backup })
		expect((await service.from("campaign_trainers").select("id").eq("campaign_id", copyId)).data).toHaveLength(backup.trainers.length)
	})
})

describe("custom species (Fakémon)", () => {
	const id = `custom-sparkfox-${run}`
	const species = {
		id, name: "Sparkfox", number: 10001, type: ["electric"], size: "small", sr: 1, minLevel: 2, ac: 13, hp: 18, hitDice: "d8",
		speed: [{ type: "walking", value: 35 }], attributes: { str: 8, dex: 15, con: 12, int: 8, wis: 10, cha: 11 },
		abilities: [{ id: "static", hidden: false }], moves: { start: ["thunder-shock", "growl"], level6: ["spark"] }, media: {},
	}

	test("only the DM can create one; members can read it; outsiders can't", async () => {
		expect((await ash.from("campaign_species").insert({ campaign_id: campaignId, id, data: species })).error).not.toBeNull()
		const r = await dm.from("campaign_species").insert({ campaign_id: campaignId, id, data: species })
		expect(r.error).toBeNull()
		const seen = await ash.from("campaign_species").select("id, data").eq("campaign_id", campaignId)
		expect(seen.data?.map((x) => x.id)).toContain(id)
		expect(seen.data?.find((x) => x.id === id)?.data.custom).toBe(true)
		expect((await outsider.from("campaign_species").select("id").eq("campaign_id", campaignId)).data).toEqual([])
	})

	test("is mirrored into game_species so server rules (capture DC, level-up) use it", async () => {
		const g = (await service.from("game_species").select("*").eq("id", id).single()).data!
		expect(g).toMatchObject({ name: "Sparkfox", sr: 1, min_level: 2, hit_die: 8, ac: 13 })
		await dm.from("campaign_species").update({ data: { ...species, sr: 2 } }).eq("campaign_id", campaignId).eq("id", id)
		expect((await service.from("game_species").select("sr").eq("id", id).single()).data!.sr).toBe(2)
	})

	test("a Pokémon of the species can be owned; the species can't be deleted while it exists", async () => {
		const p = await dm.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { species_id: id, location: "box", slot: 40 })).select().single()
		expect(p.error).toBeNull()
		const del = await dm.from("campaign_species").delete().eq("campaign_id", campaignId).eq("id", id)
		expect(del.error?.message).toMatch(/still exist/)
		await service.from("campaign_pokemon").delete().eq("id", p.data!.id)
	})

	test("travels with campaign backups", async () => {
		const { data: exported } = await dm.rpc("export_campaign_species", { _campaign: campaignId })
		expect(exported.map((x: { id: string }) => x.id)).toContain(id)
		expect((await ash.rpc("export_campaign_species", { _campaign: campaignId })).data).toEqual([])
		const { data: copyId } = await dm.rpc("create_campaign", { _name: `Species copy ${run}` })
		const r = await dm.rpc("import_campaign_species", { _campaign: copyId, _species: exported })
		expect(r.error).toBeNull()
		expect((await service.from("campaign_species").select("id").eq("campaign_id", copyId)).data).toHaveLength(exported.length)
		// deleting one campaign's copy keeps the shared game_species row for the other
		await dm.from("campaign_species").delete().eq("campaign_id", copyId).eq("id", id)
		expect((await service.from("game_species").select("id").eq("id", id)).data).toHaveLength(1)
		await dm.from("campaign_species").delete().eq("campaign_id", campaignId).eq("id", id)
		expect((await service.from("game_species").select("id").eq("id", id)).data).toHaveLength(0)
	})
})

describe("badges", () => {
	test("only the DM can award badges; a player's sheet save keeps them", async () => {
		const sheetOf = async () => (await service.from("campaign_trainers").select("sheet").eq("id", ashTrainer).single()).data!.sheet
		const base = await sheetOf()
		const award = await dm.from("campaign_trainers").update({ sheet: { ...base, badges: [{ name: "Boulder Badge", type: "rock" }] } }).eq("id", ashTrainer)
		expect(award.error).toBeNull()
		// Ash tries to give himself a badge while also editing his notes: notes save, badges stay as the DM set them
		const forged = await ash.from("campaign_trainers").update({ sheet: { ...base, notes: "hello", badges: [{ name: "Boulder Badge" }, { name: "Earth Badge" }] } }).eq("id", ashTrainer)
		expect(forged.error).toBeNull()
		let sheet = await sheetOf()
		expect(sheet.notes).toBe("hello")
		expect(sheet.badges).toEqual([{ name: "Boulder Badge", type: "rock" }])
		// a stale sheet without badges doesn't wipe them either
		await ash.from("campaign_trainers").update({ sheet: { ...base, notes: "stale" } }).eq("id", ashTrainer)
		sheet = await sheetOf()
		expect(sheet.badges).toHaveLength(1)
	})
})

describe("shared map", () => {
	const IMG = "data:image/png;base64,iVBORw0KGgo="
	let mapId: string

	test("the DM uploads a map and puts it on show; players can see it but not change it", async () => {
		expect((await ash.from("campaign_maps").insert({ campaign_id: campaignId, name: "Route 1", image: IMG, width: 100, height: 80 })).error).not.toBeNull()
		const { data, error } = await dm.from("campaign_maps").insert({ campaign_id: campaignId, name: "Route 1", image: IMG, width: 100, height: 80 }).select("id").single()
		expect(error).toBeNull()
		mapId = data!.id
		expect((await dm.from("campaign_map_state").upsert({ campaign_id: campaignId, map_id: mapId })).error).toBeNull()
		expect((await ash.from("campaign_map_state").upsert({ campaign_id: campaignId, map_id: null })).error).not.toBeNull()
		expect((await ash.from("campaign_map_state").select("map_id").eq("campaign_id", campaignId).single()).data?.map_id).toBe(mapId)
		expect((await outsider.from("campaign_maps").select("id").eq("id", mapId)).data).toHaveLength(0)
	})

	test("players place and move only tokens they own; the DM moves anything", async () => {
		const tok = (o: Record<string, unknown>) => ({ campaign_id: campaignId, map_id: mapId, label: "x", image: "/x.png", ...o })
		// Ash can place his own trainer and Pokémon, not Misty's
		const mine = await ash.from("campaign_map_tokens").insert(tok({ kind: "trainer", ref_id: ashTrainer, owner_trainer: ashTrainer })).select("id").single()
		expect(mine.error).toBeNull()
		expect((await ash.from("campaign_map_tokens").insert(tok({ kind: "pokemon", ref_id: ashMon, owner_trainer: ashTrainer }))).error).toBeNull()
		expect((await ash.from("campaign_map_tokens").insert(tok({ kind: "trainer", ref_id: mistyTrainer, owner_trainer: mistyTrainer }))).error).not.toBeNull()
		expect((await ash.from("campaign_map_tokens").insert(tok({ kind: "pokemon", ref_id: mistyMon, owner_trainer: ashTrainer }))).error).not.toBeNull()
		// the DM drops Misty's trainer and a wild Pokémon
		const hers = (await dm.from("campaign_map_tokens").insert(tok({ kind: "trainer", ref_id: mistyTrainer, owner_trainer: mistyTrainer })).select("id").single()).data!.id
		const wildTok = (await dm.from("campaign_map_tokens").insert(tok({ kind: "pokemon", label: "Wild Pidgey" })).select("id").single()).data!.id
		// moving
		expect((await ash.from("campaign_map_tokens").update({ x: 0.2, y: 0.3 }).eq("id", mine.data!.id).select("id")).data).toHaveLength(1)
		expect((await ash.from("campaign_map_tokens").update({ x: 0.9 }).eq("id", hers).select("id")).data).toHaveLength(0)
		expect((await ash.from("campaign_map_tokens").update({ x: 0.9 }).eq("id", wildTok).select("id")).data).toHaveLength(0)
		expect((await ash.from("campaign_map_tokens").update({ label: "Boss" }).eq("id", mine.data!.id)).error?.message).toMatch(/only move/)
		expect((await misty.from("campaign_map_tokens").update({ x: 0.7 }).eq("id", hers).select("id")).data).toHaveLength(1)
		expect((await dm.from("campaign_map_tokens").update({ x: 0.1, y: 0.1 }).eq("id", wildTok).select("id")).data).toHaveLength(1)
		expect((await dm.from("campaign_map_tokens").select("x").eq("id", mine.data!.id).single()).data?.x).toBeCloseTo(0.2)
		// removing: own only (DM anything)
		expect((await ash.from("campaign_map_tokens").delete().eq("id", hers).select("id")).data).toHaveLength(0)
		expect((await ash.from("campaign_map_tokens").delete().eq("id", mine.data!.id).select("id")).data).toHaveLength(1)
		expect((await dm.from("campaign_map_tokens").delete().eq("id", wildTok).select("id")).data).toHaveLength(1)
	})

	test("deleting a map removes its tokens and clears it from show", async () => {
		expect((await dm.from("campaign_maps").delete().eq("id", mapId)).error).toBeNull()
		expect((await dm.from("campaign_map_tokens").select("id").eq("map_id", mapId)).data).toHaveLength(0)
		expect((await dm.from("campaign_map_state").select("map_id").eq("campaign_id", campaignId).single()).data?.map_id).toBeNull()
	})
})

describe("deleting NPCs", () => {
	test("only the DM; only NPCs; never one still used by a prepared or live encounter", async () => {
		const mk = async (name: string) => (await dm.from("campaign_trainers").insert({ campaign_id: campaignId, name }).select("id").single()).data!.id as string
		const [idle, busy, spare] = [await mk("Idle NPC"), await mk("Busy NPC"), await mk("Spare NPC")]
		await dm.from("campaign_pokemon").insert(pokemonRow(idle, { slot: 0 }))
		await dm.rpc("create_encounter", { _campaign: campaignId, _encounter: { kind: "trainer", title: "Busy", npc_trainer_id: busy }, _pokemon: [] })
		expect((await ash.rpc("delete_npcs", { _campaign: campaignId, _ids: [idle] })).error).not.toBeNull()
		expect((await dm.rpc("npcs_in_use", { _campaign: campaignId })).data).toContain(busy)
		// a player trainer is never deleted, a busy NPC is skipped
		expect((await dm.rpc("delete_npcs", { _campaign: campaignId, _ids: [idle, busy, ashTrainer] })).data).toBe(1)
		expect((await dm.from("campaign_trainers").select("id").in("id", [idle, busy, ashTrainer])).data!.map((r) => r.id).sort()).toEqual([busy, ashTrainer].sort())
		expect((await dm.from("campaign_pokemon").select("id").eq("trainer_id", idle)).data).toHaveLength(0)
		// "all unused": removes Spare, keeps Busy
		expect((await dm.rpc("delete_npcs", { _campaign: campaignId })).data).toBeGreaterThanOrEqual(1)
		expect((await dm.from("campaign_trainers").select("id").in("id", [busy, spare])).data!.map((r) => r.id)).toEqual([busy])
	})
})


describe("explore (random-path adventures)", () => {
	const ATTR = { str: 10, dex: 12, con: 10, int: 6, wis: 10, cha: 8 }
	const mon = (species_id = "rattata", level = 2) => ({ species_id, level, hp_max: 12, attributes: ATTR, nature: "Calm", ability_id: "run-away", moves: [{ moveId: "tackle", ppUsed: 0 }] })
	const paths = (left: string, forward = "item", right = "shop") => [{ dir: "left", hint: "?", kind: left }, { dir: "forward", hint: "?", kind: forward }, { dir: "right", hint: "?", kind: right }]
	const enc = async (id: string) => (await service.from("campaign_encounters").select("*").eq("id", id).single()).data!
	const hp = async (id: string) => (await service.from("campaign_pokemon").select("hp_current").eq("id", id).single()).data!.hp_current as number
	const sorted = (init: { pokemonId: string, side: string, total: number }[]) => init.map((e, i) => ({ e, i })).sort((a, b) => b.e.total - a.e.total || a.i - b.i).map((x) => x.e)
	let exp: string

	beforeAll(async () => {
		await service.from("campaign_pokemon").update({ hp_current: 20 }).in("id", [ashMon, mistyMon])
		await service.from("campaign_trainers").update({ money: 1000 }).eq("id", ashTrainer)
	})

	test("the DM's switch, starting, joining, and choosing a path together", async () => {
		const settings = (await dm.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
		await service.from("campaigns").update({ settings: { ...settings, explore: false } }).eq("id", campaignId)
		expect((await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "forest", _paths: paths("wild") })).error?.message).toMatch(/switched exploring off/)
		await service.from("campaigns").update({ settings: { ...settings, explore: true } }).eq("id", campaignId)
		expect((await ash.rpc("expedition_start", { _trainer: mistyTrainer, _biome: "forest", _paths: paths("wild") })).error).not.toBeNull()
		expect((await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "forest", _paths: [{ dir: "up", hint: "", kind: "wild" }] })).error).not.toBeNull()
		exp = (await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "forest", _paths: paths("wild") })).data as string
		expect(exp).toBeTruthy()
		expect((await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "", _paths: paths("wild") })).error?.message).toMatch(/already exploring/)
		expect((await misty.rpc("expedition_join", { _expedition: exp, _trainer: mistyTrainer })).error).toBeNull()
		expect((await misty.from("campaign_expeditions").select("members").eq("id", exp).single()).data!.members).toEqual([ashTrainer, mistyTrainer])
		expect((await outsider.from("campaign_expeditions").select("id").eq("id", exp)).data).toHaveLength(0)
		expect((await outsider.rpc("expedition_vote", { _expedition: exp, _trainer: ashTrainer, _dir: "left" })).error).not.toBeNull()
		expect((await ash.rpc("expedition_vote", { _expedition: exp, _trainer: ashTrainer, _dir: "left" })).data).toMatchObject({ everyone: false })
		expect((await misty.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "wild" }, _pokemon: [mon()] })).error?.message).toMatch(/Waiting for everyone/)
		// 1–1: the leader's pick wins
		expect((await misty.rpc("expedition_vote", { _expedition: exp, _trainer: mistyTrainer, _dir: "forward" })).data).toMatchObject({ everyone: true, winner: "left" })
		expect((await misty.rpc("expedition_go", { _expedition: exp, _dir: "forward", _event: { kind: "item", itemId: "potion", quantity: 1 } })).error?.message).toMatch(/another path/)
		expect((await misty.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "shop" } })).error).not.toBeNull() // wrong kind
		expect((await misty.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "wild" }, _pokemon: [mon("not-a-mon")] })).error).not.toBeNull()
	})

	test("a wild battle runs itself: initiative, the opponent's turn, the end and the XP", async () => {
		const r = await misty.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "wild", title: "Wild Rattata appeared!" }, _pokemon: [mon()] })
		expect(r.error).toBeNull()
		const id = (r.data as { encounter: string }).encounter
		let e = await enc(id)
		expect(e).toMatchObject({ status: "active", round: 1, expedition_id: exp, participants: [ashTrainer, mistyTrainer] })
		expect(e.initiative).toHaveLength(1)
		expect(e.initiative[0].total).not.toBeNull()
		const foe = e.initiative[0].pokemonId as string
		expect((await ash.rpc("switch_pokemon", { _encounter: id, _trainer: ashTrainer, _pokemon: ashMon })).error).toBeNull()
		expect((await misty.rpc("switch_pokemon", { _encounter: id, _trainer: mistyTrainer, _pokemon: mistyMon })).error).toBeNull()
		e = await enc(id)
		expect(e.initiative).toHaveLength(3)
		expect(e.initiative.every((x: { total: number | null }) => x.total != null)).toBe(true)
		// the party's apps get the opponent's stats and moves (they play it)
		const view = (await misty.rpc("encounter_view", { _encounter: id })).data
		expect(view.enemies[0].ai).toMatchObject({ level: 2, moves: [{ moveId: "tackle" }] })
		// play turns until the Rattata's comes up; its attack lands on Ash's Pikachu, played from Misty's app
		let played = false
		for (let i = 0; i < 4 && !played; i++) {
			e = await enc(id)
			const cur = sorted(e.initiative)[e.turn]
			if (cur.side === "enemy") {
				expect((await misty.rpc("auto_foe_turn", { _encounter: id, _round: e.round + 1, _turn: e.turn, _actor: foe, _move: "tackle", _hits: [], _note: "x" })).data).toBe(false)
				expect((await outsider.rpc("auto_foe_turn", { _encounter: id, _round: e.round, _turn: e.turn, _actor: foe, _move: "tackle", _hits: [], _note: "x" })).error).not.toBeNull()
				expect((await misty.rpc("auto_foe_turn", { _encounter: id, _round: e.round, _turn: e.turn, _actor: foe, _move: "tackle",
					_hits: [{ target: ashMon, amount: 3 }], _note: "The wild Rattata used Tackle! (rolled 15 hit)" })).data).toBe(true)
				expect((await ash.rpc("auto_foe_turn", { _encounter: id, _round: e.round, _turn: e.turn, _actor: foe, _move: "tackle", _hits: [{ target: ashMon, amount: 3 }], _note: "again" })).data).toBe(false)
				played = true
			} else {
				const owner = cur.pokemonId === ashMon ? ash : misty
				expect((await owner.rpc("end_my_turn", { _encounter: id })).error).toBeNull()
			}
		}
		expect(played).toBe(true)
		expect(await hp(ashMon)).toBe(17)
		e = await enc(id)
		expect(sorted(e.initiative)[e.turn].pokemonId).not.toBe(foe)
		expect(e.log.some((l: string) => l.includes("Rattata used Tackle"))).toBe(true)
		const foeRow = (await service.from("campaign_pokemon").select("moves").eq("id", foe).single()).data!
		expect(foeRow.moves[0].ppUsed).toBe(1)
		// a miss logs just the roll
		expect((await ash.rpc("encounter_damage", { _encounter: id, _target: foe, _amount: 0, _note: "Pikachu used Thunder Shock! (rolled 3 miss) It missed!" })).error).toBeNull()
		expect((await enc(id)).log.at(-1)).toBe("Pikachu used Thunder Shock! (rolled 3 miss) It missed!")
		expect((await ash.rpc("auto_end", { _encounter: id })).error?.message).toMatch(/isn't over/)
		const ashExp = (await service.from("campaign_pokemon").select("exp").eq("id", ashMon).single()).data!.exp
		await ash.rpc("encounter_damage", { _encounter: id, _target: foe, _amount: 99, _note: null })
		const end = (await misty.rpc("auto_end", { _encounter: id })).data
		const sr = (await service.from("game_species").select("sr").eq("id", "rattata").single()).data!.sr
		expect(end).toMatchObject({ outcome: "won", xp: Math.floor(200 * 2 * sr), xpEach: Math.floor(Math.floor(200 * 2 * sr) / 2) })
		expect((await service.from("campaign_pokemon").select("exp").eq("id", ashMon).single()).data!.exp).toBe(ashExp + end.xpEach)
		expect((await enc(id)).status).toBe("ended")
		expect((await ash.rpc("auto_end", { _encounter: id })).data).toMatchObject({ outcome: "won" }) // a second app gets the same answer
		expect((await ash.from("campaign_expeditions").select("event").eq("id", exp).single()).data!.event.result.outcome).toBe("won")
		expect((await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("trainer") })).error).toBeNull()
		expect((await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("wild") })).error).toBeNull() // already moved on: no-op
		const x = (await ash.from("campaign_expeditions").select("event, paths").eq("id", exp).single()).data!
		expect(x.event).toBeNull()
		expect(x.paths[0].kind).toBe("trainer")
		expect((await service.from("campaign_pokemon").select("id").eq("id", foe)).data).toHaveLength(0) // the wild one is gone
	})

	test("a trainer battle: the next Pokémon comes out by itself, no running, prize money split", async () => {
		await service.from("campaign_pokemon").update({ hp_current: 20 }).in("id", [ashMon, mistyMon])
		// the leader can just go
		const r = await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "trainer", title: "Youngster Joey wants to battle!" },
			_pokemon: [mon("rattata", 3), mon("pidgey", 3), mon("sentret", 3)], _npc: { name: "Youngster Joey", avatar: "youngster", prize: 600 } })
		expect(r.error).toBeNull()
		const id = (r.data as { encounter: string }).encounter
		let e = await enc(id)
		expect(e.kind).toBe("trainer")
		const npc = e.npc_trainer_id as string
		expect(e.active[npc]).toHaveLength(2) // one per player
		expect(e.prize_money).toBe(600)
		const team = (await service.from("campaign_pokemon").select("id, slot").eq("trainer_id", npc).order("slot")).data!
		await ash.rpc("switch_pokemon", { _encounter: id, _trainer: ashTrainer, _pokemon: ashMon })
		expect((await ash.rpc("auto_end", { _encounter: id, _run: true })).error?.message).toMatch(/no running/)
		await ash.rpc("encounter_damage", { _encounter: id, _target: team[0].id, _amount: 99 })
		e = await enc(id)
		expect(e.active[npc]).toEqual([team[1].id, team[2].id])
		expect(e.log.some((l: string) => l === "Youngster Joey sent out Sentret!")).toBe(true)
		const money = async (t: string) => (await service.from("campaign_trainers").select("money").eq("id", t).single()).data!.money as number
		const [a0, m0] = [await money(ashTrainer), await money(mistyTrainer)]
		for (const p of team.slice(1)) await ash.rpc("encounter_damage", { _encounter: id, _target: p.id, _amount: 99 })
		expect((await ash.rpc("auto_end", { _encounter: id })).data).toMatchObject({ outcome: "won", money: 300 })
		expect([await money(ashTrainer), await money(mistyTrainer)]).toEqual([a0 + 300, m0 + 300])
		expect((await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("shop", "trader", "center") })).error).toBeNull()
		expect((await service.from("campaign_trainers").select("id").eq("id", npc)).data).toHaveLength(0) // Joey went home
	})

	test("shop, trader, Pokémon Center and items", async () => {
		await service.from("campaign_trainers").update({ money: 1000 }).eq("id", ashTrainer)
		expect((await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "shop", stock: [{ itemId: "potion", price: 300 }] } })).error).toBeNull()
		expect((await ash.rpc("expedition_buy", { _expedition: exp, _trainer: ashTrainer, _item: "potion", _quantity: 2 })).data).toBe(400)
		expect((await ash.rpc("expedition_buy", { _expedition: exp, _trainer: ashTrainer, _item: "potion", _quantity: 5 })).error?.message).toMatch(/Not enough money/)
		expect((await ash.rpc("expedition_buy", { _expedition: exp, _trainer: ashTrainer, _item: "master-ball", _quantity: 1 })).error?.message).toMatch(/sell that/)
		expect((await ash.rpc("expedition_buy", { _expedition: exp, _trainer: mistyTrainer, _item: "potion", _quantity: 1 })).error).not.toBeNull()
		await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("trader", "center", "item") })

		const spare = (await service.from("campaign_pokemon").insert(pokemonRow(ashTrainer, { species_id: "caterpie", location: "box", box: 0, slot: 5 })).select().single()).data!
		expect((await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "trader", offers: [{ pokemon: mon("eevee", 4) }, { pokemon: mon("pidgey", 3) }] } })).error).toBeNull()
		expect((await ash.rpc("expedition_trade", { _expedition: exp, _trainer: ashTrainer, _give: mistyMon, _offer: 0 })).error).not.toBeNull()
		const got = (await ash.rpc("expedition_trade", { _expedition: exp, _trainer: ashTrainer, _give: spare.id, _offer: 0 })).data as string
		expect((await service.from("campaign_pokemon").select("species_id, level, location, box, slot, trainer_id").eq("id", got).single()).data)
			.toMatchObject({ species_id: "eevee", level: 4, location: "box", box: 0, slot: 5, trainer_id: ashTrainer })
		expect((await service.from("campaign_pokemon").select("id").eq("id", spare.id)).data).toHaveLength(0)
		expect((await service.from("campaign_trainers").select("pokedex").eq("id", ashTrainer).single()).data!.pokedex.caught).toContain("eevee")
		expect((await ash.rpc("expedition_trade", { _expedition: exp, _trainer: ashTrainer, _give: got, _offer: 1 })).error?.message).toMatch(/already traded/)
		await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("center") })

		await service.from("campaign_pokemon").update({ hp_current: 2, moves: [{ moveId: "thunder-shock", ppUsed: 5 }] }).eq("id", ashMon)
		await service.from("campaign_pokemon").update({ hp_current: 1 }).eq("id", mistyMon)
		expect((await ash.rpc("expedition_heal", { _expedition: exp })).error?.message).toMatch(/no Pokémon Center/)
		await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "center" } })
		expect((await misty.rpc("expedition_heal", { _expedition: exp })).error).toBeNull()
		expect([await hp(ashMon), await hp(mistyMon)]).toEqual([20, 20])
		expect((await service.from("campaign_pokemon").select("moves").eq("id", ashMon).single()).data!.moves[0].ppUsed).toBe(0)
		await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("item") })

		await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "item", itemId: "great-ball", quantity: 2 } })
		expect((await misty.rpc("expedition_claim", { _expedition: exp, _trainer: mistyTrainer })).error).toBeNull()
		expect((await misty.rpc("expedition_claim", { _expedition: exp, _trainer: mistyTrainer })).error?.message).toMatch(/already picked/)
		expect((await service.from("campaign_inventory").select("quantity").eq("trainer_id", mistyTrainer).eq("item_id", "great-ball").single()).data!.quantity).toBeGreaterThanOrEqual(2)
		await ash.rpc("expedition_next", { _expedition: exp, _paths: paths("wild") })
	})

	test("blacking out ends the expedition and heals; leaving hands over the lead", async () => {
		const r = await ash.rpc("expedition_go", { _expedition: exp, _dir: "left", _event: { kind: "wild" }, _pokemon: [mon("rattata", 5)] })
		const id = (r.data as { encounter: string }).encounter
		expect((await misty.rpc("expedition_leave", { _expedition: exp, _trainer: mistyTrainer })).error?.message).toMatch(/Finish the battle/)
		await service.from("campaign_pokemon").update({ hp_current: 0 }).in("trainer_id", [ashTrainer, mistyTrainer]).eq("location", "party")
		expect((await misty.rpc("auto_end", { _encounter: id })).data).toMatchObject({ outcome: "lost" })
		expect((await service.from("campaign_expeditions").select("status").eq("id", exp).single()).data!.status).toBe("ended")
		expect([await hp(ashMon), await hp(mistyMon)]).toEqual([20, 20])

		const x2 = (await misty.rpc("expedition_start", { _trainer: mistyTrainer, _biome: "", _paths: paths("wild") })).data as string
		await ash.rpc("expedition_join", { _expedition: x2, _trainer: ashTrainer })
		expect((await misty.rpc("expedition_leave", { _expedition: x2, _trainer: mistyTrainer })).error).toBeNull()
		expect((await ash.from("campaign_expeditions").select("leader, members, status").eq("id", x2).single()).data).toEqual({ leader: ashTrainer, members: [ashTrainer], status: "active" })
		await ash.rpc("expedition_leave", { _expedition: x2, _trainer: ashTrainer })
		expect((await ash.from("campaign_expeditions").select("status").eq("id", x2).single()).data!.status).toBe("ended")
	})
})

describe("explore: DM limits, empty paths with trails, drops", () => {
	const ATTR = { str: 10, dex: 12, con: 10, int: 6, wis: 10, cha: 8 }
	const mon = (species_id = "caterpie", level = 2) => ({ species_id, level, hp_max: 12, attributes: ATTR, nature: "Calm", ability_id: "shield-dust", moves: [{ moveId: "tackle", ppUsed: 0 }] })
	const one = (kind: string, extra: Record<string, unknown> = {}) => [{ dir: "left", hint: "There is rustling in the grass.", kind, ...extra }]
	let settings: Record<string, unknown>

	beforeAll(async () => {
		await service.from("campaign_pokemon").update({ hp_current: 20 }).in("id", [ashMon, mistyMon])
		settings = (await service.from("campaigns").select("settings").eq("id", campaignId).single()).data!.settings
	})
	afterAll(async () => {
		await service.from("campaigns").update({ settings: { ...settings, exploreBiomes: [], exploreSteps: null } }).eq("id", campaignId)
	})

	test("only the DM's biomes; the journey ends after the DM's number of steps", async () => {
		await service.from("campaigns").update({ settings: { ...settings, explore: true, exploreBiomes: ["forest", "grassland"], exploreSteps: 2 } }).eq("id", campaignId)
		expect((await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "cave", _paths: one("nothing") })).error?.message).toMatch(/hasn't opened that area/)
		const x = (await ash.rpc("expedition_start", { _trainer: ashTrainer, _biome: "forest", _paths: one("nothing", { speciesId: "caterpie", clue: 0 }) })).data as string
		expect((await ash.from("campaign_expeditions").select("max_steps").eq("id", x).single()).data!.max_steps).toBe(2)
		// step 1: an empty path, but close to a Caterpie — the trail is kept on the event
		expect((await ash.rpc("expedition_go", { _expedition: x, _dir: "left", _event: { kind: "nothing", title: "Nothing here… but something is close by." } })).error).toBeNull()
		expect((await ash.from("campaign_expeditions").select("event").eq("id", x).single()).data!.event).toMatchObject({ kind: "nothing", speciesId: "caterpie", clue: 0 })
		await ash.rpc("expedition_next", { _expedition: x, _paths: one("wild", { speciesId: "caterpie", clue: 1 }) })
		// step 2: found it; it drops an item when beaten
		const r = await ash.rpc("expedition_go", { _expedition: x, _dir: "left", _event: { kind: "wild", title: "Wild Caterpie appeared!", drops: [{ index: 0, itemId: "oran-berry", quantity: 2 }, { index: 5, itemId: "potion" }] }, _pokemon: [mon()] })
		const id = (r.data as { encounter: string }).encounter
		const ev = (await ash.from("campaign_expeditions").select("event").eq("id", x).single()).data!.event
		expect(ev.drops).toHaveLength(1) // the bad index is ignored
		const foe = ev.drops[0].pokemonId
		await ash.rpc("switch_pokemon", { _encounter: id, _trainer: ashTrainer, _pokemon: ashMon })
		const berries = async () => (await service.from("campaign_inventory").select("quantity").eq("trainer_id", ashTrainer).eq("item_id", "oran-berry").maybeSingle()).data?.quantity ?? 0
		const before = await berries()
		await ash.rpc("encounter_damage", { _encounter: id, _target: foe, _amount: 99 })
		const end = (await ash.rpc("auto_end", { _encounter: id })).data
		expect(end.drops).toEqual([expect.objectContaining({ itemId: "oran-berry", quantity: 2, trainer: "Ash", from: "Caterpie" })])
		expect(await berries()).toBe(before + 2)
		expect((await enc2(id)).log.some((l: string) => /Caterpie dropped 2× Oran Berry! Ash picked it up\./.test(l))).toBe(true)
		// that was the last step: moving on ends the journey
		expect((await ash.rpc("expedition_next", { _expedition: x, _paths: one("wild") })).error).toBeNull()
		const done = (await ash.from("campaign_expeditions").select("status, event").eq("id", x).single()).data!
		expect(done).toMatchObject({ status: "ended", event: { kind: "end", steps: 2 } })
	})

	const enc2 = async (id: string) => (await service.from("campaign_encounters").select("*").eq("id", id).single()).data!
})

describe("held (stolen) Pokémon", () => {
	let grunt: string, mon2: string
	beforeAll(async () => {
		grunt = (await dm.from("campaign_trainers").insert({ campaign_id: campaignId, owner_id: null, name: "Rocket Grunt" }).select().single()).data!.id
		mon2 = (await service.from("campaign_pokemon").insert(pokemonRow(mistyTrainer, { species_id: "psyduck", location: "box", box: 0, slot: 3 })).select().single()).data!.id
	})

	test("the DM takes a Pokémon: gone from the player, kept with its original trainer, given back later", async () => {
		expect((await misty.rpc("hold_pokemon", { _pokemon: mon2, _holder: grunt, _note: "x" })).error).not.toBeNull()
		expect((await dm.rpc("hold_pokemon", { _pokemon: mon2, _holder: ashTrainer, _note: "x" })).error?.message).toMatch(/one of your NPCs/)
		expect((await dm.rpc("hold_pokemon", { _pokemon: mon2, _holder: grunt, _note: "Stolen by Team Rocket" })).error).toBeNull()
		expect((await misty.from("campaign_pokemon").select("id").eq("id", mon2)).data).toHaveLength(0)
		const row = (await service.from("campaign_pokemon").select("trainer_id, held_from, held_note, location").eq("id", mon2).single()).data!
		expect(row).toEqual({ trainer_id: grunt, held_from: mistyTrainer, held_note: "Stolen by Team Rocket", location: "box" })
		expect((await dm.rpc("hold_pokemon", { _pokemon: mon2, _holder: null })).error?.message).toMatch(/already being held/)
		expect((await dm.rpc("hold_pokemon", { _pokemon: (await service.from("campaign_pokemon").insert(pokemonRow(grunt, { location: "box", slot: 9 })).select().single()).data!.id })).error?.message).toMatch(/player trainers/)
		// deleting the NPC holder doesn't delete the Pokémon; Clean Up doesn't touch it
		await dm.from("campaign_trainers").delete().eq("id", grunt)
		expect((await service.from("campaign_pokemon").select("trainer_id, location, held_from").eq("id", mon2).single()).data).toEqual({ trainer_id: null, location: "none", held_from: mistyTrainer })
		await dm.rpc("cleanup_generated_pokemon", { _campaign: campaignId })
		expect((await service.from("campaign_pokemon").select("id").eq("id", mon2)).data).toHaveLength(1)
		// give it back
		expect((await misty.rpc("release_pokemon", { _pokemon: mon2 })).error).not.toBeNull()
		const where = (await dm.rpc("release_pokemon", { _pokemon: mon2 })).data
		expect(["party", "box"]).toContain(where)
		expect((await misty.from("campaign_pokemon").select("held_from, held_note").eq("id", mon2).single()).data).toEqual({ held_from: null, held_note: null })
	})
})
