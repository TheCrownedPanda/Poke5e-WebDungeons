-- Phase 6: encounter and trainer generators (port of TheCrownedPanda/Pokemon5e-Tools-Module's encounter app).
-- Generated Pokémon are real campaign_pokemon rows (trainer_id null) so players can catch and keep them.
-- Encounters can be prepared ahead (draft), launched to players (active), and ended. Encounter tables are saved
-- generator setups per route/area. "Clean up" deletes generated Pokémon nobody owns that aren't in a live encounter.

create table public.campaign_encounters (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	kind text not null default 'wild' check (kind in ('wild', 'trainer')),
	title text not null,
	status text not null default 'draft' check (status in ('draft', 'active', 'ended')),
	biome text,
	npc_trainer_id uuid references public.campaign_trainers (id) on delete set null,
	participants uuid[] not null default '{}',  -- player trainer ids taking part
	reveal jsonb not null default '{"hp": true, "level": true, "moves": false}'::jsonb,
	prize_money int not null default 0,
	config jsonb not null default '{}'::jsonb,   -- the generator settings that produced it
	log jsonb not null default '[]'::jsonb,
	created_by uuid references auth.users (id) on delete set null,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on public.campaign_encounters (campaign_id, status);

create table public.campaign_encounter_tables (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	name text not null check (length(name) between 1 and 80),
	config jsonb not null,
	created_at timestamptz not null default now()
);

alter table public.campaign_pokemon add column encounter_id uuid references public.campaign_encounters (id) on delete set null;
create index on public.campaign_pokemon (encounter_id);

alter table public.campaign_encounters enable row level security;
alter table public.campaign_encounter_tables enable row level security;

create policy "encounters dm" on public.campaign_encounters for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));
-- Players see the encounters they're in once launched (enemy details come through campaign_encounter_view()).
create policy "encounters participant read" on public.campaign_encounters for select to authenticated using (
	status <> 'draft' and companion.is_member(campaign_id) and exists (
		select 1 from public.campaign_trainers t where t.id = any (participants) and t.owner_id = auth.uid()
	)
);
create policy "encounter tables dm" on public.campaign_encounter_tables for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

alter table public.campaign_encounters replica identity full;
alter publication supabase_realtime add table public.campaign_encounters;

-- Creates an encounter and its generated Pokémon in one step (DM only). _pokemon: array of campaign_pokemon-shaped objects.
create or replace function public.create_encounter(_campaign uuid, _encounter jsonb, _pokemon jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	_id uuid;
	_p jsonb;
	_i int := 0;
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can create encounters.' using errcode = '42501';
	end if;
	insert into public.campaign_encounters (campaign_id, kind, title, status, biome, npc_trainer_id, participants, reveal, prize_money, config, created_by)
	values (
		_campaign,
		coalesce(_encounter ->> 'kind', 'wild'),
		coalesce(nullif(trim(_encounter ->> 'title'), ''), 'Wild encounter'),
		coalesce(_encounter ->> 'status', 'draft'),
		nullif(_encounter ->> 'biome', ''),
		nullif(_encounter ->> 'npc_trainer_id', '')::uuid,
		coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(_encounter -> 'participants', '[]'::jsonb)) x), '{}'),
		coalesce(_encounter -> 'reveal', '{"hp": true, "level": true, "moves": false}'::jsonb),
		coalesce((_encounter ->> 'prize_money')::int, 0),
		coalesce(_encounter -> 'config', '{}'::jsonb),
		auth.uid()
	)
	returning id into _id;

	for _p in select value from jsonb_array_elements(coalesce(_pokemon, '[]'::jsonb)) loop
		insert into public.campaign_pokemon (
			id, campaign_id, trainer_id, encounter_id, species_id, level, exp, hp_max, hp_current, attributes, nature, ability_id,
			shiny, nickname, moves, held_item_id, status, location, box, slot, source_ref
		) values (
			coalesce(nullif(_p ->> 'id', '')::uuid, gen_random_uuid()), _campaign,
			nullif(_p ->> 'trainer_id', '')::uuid, _id,
			_p ->> 'species_id', (_p ->> 'level')::int, 0, (_p ->> 'hp_max')::int, (_p ->> 'hp_max')::int,
			_p -> 'attributes', _p ->> 'nature', _p ->> 'ability_id', coalesce((_p ->> 'shiny')::boolean, false),
			nullif(_p ->> 'nickname', ''), coalesce(_p -> 'moves', '[]'::jsonb), nullif(_p ->> 'held_item_id', ''), '{}',
			case when nullif(_p ->> 'trainer_id', '') is null then 'none' else 'party' end, 0, _i,
			nullif(_p ->> 'source_ref', '')
		);
		_i := _i + 1;
	end loop;
	return _id;
end
$$;

-- Module "Clean Up": delete generated Pokémon nobody owns that aren't part of a draft or active encounter.
create or replace function public.cleanup_generated_pokemon(_campaign uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare _n int;
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can clean up.' using errcode = '42501';
	end if;
	delete from public.campaign_pokemon p
	where p.campaign_id = _campaign and p.trainer_id is null
		and not exists (
			select 1 from public.campaign_encounters e where e.id = p.encounter_id and e.status in ('draft', 'active')
		);
	get diagnostics _n = row_count;
	return _n;
end
$$;

revoke execute on function public.create_encounter(uuid, jsonb, jsonb) from anon;
revoke execute on function public.cleanup_generated_pokemon(uuid) from anon;
