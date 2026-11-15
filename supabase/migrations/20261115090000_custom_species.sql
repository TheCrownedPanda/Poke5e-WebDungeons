-- Fakémon and DM-made custom species (brief: "supported the same way as official ones").
-- A campaign's custom species are stored as full species entries (the same shape as static/data/pokemon.json) and
-- mirrored into public.game_species so the server-side rules (level-up, capture DC, XP awards) treat them exactly
-- like official species. Ids are "custom-<random>" so they never collide with official ids.

create table public.campaign_species (
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	id text not null check (id ~ '^custom-[a-z0-9-]+$'),
	data jsonb not null,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	primary key (campaign_id, id)
);

alter table public.campaign_species enable row level security;
create policy "custom species read" on public.campaign_species for select to authenticated using (companion.is_member(campaign_id));
create policy "custom species dm" on public.campaign_species for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));
alter table public.campaign_species replica identity full;
alter publication supabase_realtime add table public.campaign_species;

-- Keep game_species in step with the campaign's custom species.
create or replace function companion.sync_custom_species() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d jsonb;
begin
	if tg_op = 'DELETE' then
		-- (skipped when the whole campaign is being deleted: its Pokémon go too)
		if exists (select 1 from public.campaigns where id = old.campaign_id)
			and exists (select 1 from public.campaign_pokemon where campaign_id = old.campaign_id and species_id = old.id) then
			raise exception 'Pokémon of this species still exist in the campaign. Release or change them first.' using errcode = '23503';
		end if;
		if not exists (select 1 from public.campaign_species where id = old.id and campaign_id <> old.campaign_id) then
			delete from public.game_species where id = old.id;
		end if;
		return old;
	end if;
	d := new.data;
	if coalesce(trim(d ->> 'name'), '') = '' then raise exception 'A custom species needs a name.' using errcode = '22023'; end if;
	if jsonb_typeof(d -> 'type') <> 'array' or jsonb_array_length(d -> 'type') = 0 then raise exception 'A custom species needs at least one type.' using errcode = '22023'; end if;
	new.data := d || jsonb_build_object('id', new.id, 'custom', true);
	new.updated_at := now();
	insert into public.game_species (id, name, type, sr, min_level, hit_die, ac, attributes, abilities, moves)
	values (new.id, d ->> 'name', array(select jsonb_array_elements_text(d -> 'type')), coalesce((d ->> 'sr')::numeric, 0),
		coalesce((d ->> 'minLevel')::int, 1), coalesce(nullif(regexp_replace(coalesce(d ->> 'hitDice', 'd6'), '^\d*d', ''), '')::int, 6),
		coalesce((d ->> 'ac')::int, 10), coalesce(d -> 'attributes', '{}'::jsonb), coalesce(d -> 'abilities', '[]'::jsonb),
		coalesce(d -> 'moves', '{"start":[]}'::jsonb))
	on conflict (id) do update set name = excluded.name, type = excluded.type, sr = excluded.sr, min_level = excluded.min_level,
		hit_die = excluded.hit_die, ac = excluded.ac, attributes = excluded.attributes, abilities = excluded.abilities, moves = excluded.moves;
	return new;
end
$$;

create trigger campaign_species_sync before insert or update or delete on public.campaign_species
	for each row execute function companion.sync_custom_species();


-- Campaign backups carry the custom species too (restored before the Pokémon that use them).
create or replace function public.export_campaign_species(_campaign uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
	select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'data', s.data)), '[]'::jsonb)
	from public.campaign_species s where s.campaign_id = _campaign and companion.is_dm(_campaign)
$$;

create or replace function public.import_campaign_species(_campaign uuid, _species jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
	if not companion.is_dm(_campaign) then raise exception 'Only the DM can import custom species.' using errcode = '42501'; end if;
	insert into public.campaign_species (campaign_id, id, data)
	select _campaign, x ->> 'id', x -> 'data' from jsonb_array_elements(coalesce(_species, '[]'::jsonb)) x
	on conflict (campaign_id, id) do update set data = excluded.data;
	get diagnostics n = row_count;
	return n;
end
$$;

revoke execute on function public.export_campaign_species(uuid) from anon;
revoke execute on function public.import_campaign_species(uuid, jsonb) from anon;
