-- Shared map (owner request 2026-11-15). The DM uploads map images and picks the one on show; everyone opens it
-- with the Map button. Tokens (trainer and Pokémon sprites) sit on the map at fractional x/y positions.
-- Who may move what: the DM moves everything; a player moves only tokens they own (their trainer and their own
-- Pokémon). Players can place/remove their own trainer and Pokémon; the DM places/removes anything.

create table public.campaign_maps (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	name text not null default 'Map' check (length(trim(name)) between 1 and 80),
	image text not null check (image like 'data:image/%'),   -- resized on upload (data URL)
	width int not null check (width > 0),
	height int not null check (height > 0),
	created_at timestamptz not null default now()
);
create index on public.campaign_maps (campaign_id);
alter table public.campaign_maps enable row level security;
create policy "maps read" on public.campaign_maps for select to authenticated using (companion.is_member(campaign_id));
create policy "maps dm" on public.campaign_maps for all to authenticated using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

-- Which map is on show (kept apart from the images so live updates stay small).
create table public.campaign_map_state (
	campaign_id uuid primary key references public.campaigns (id) on delete cascade,
	map_id uuid references public.campaign_maps (id) on delete set null,
	updated_at timestamptz not null default now()
);
alter table public.campaign_map_state enable row level security;
create policy "map state read" on public.campaign_map_state for select to authenticated using (companion.is_member(campaign_id));
create policy "map state dm" on public.campaign_map_state for all to authenticated using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));
alter table public.campaign_map_state replica identity full;
alter publication supabase_realtime add table public.campaign_map_state;

create table public.campaign_map_tokens (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	map_id uuid not null references public.campaign_maps (id) on delete cascade,
	kind text not null check (kind in ('trainer', 'pokemon')),
	-- the trainer or Pokémon this token stands for (null: a wild Pokémon the DM dropped by species)
	ref_id uuid,
	-- the trainer who owns it (players can move tokens of trainers they own); null = DM-only
	owner_trainer uuid references public.campaign_trainers (id) on delete cascade,
	label text not null default '',
	image text not null default '',
	x real not null default 0.5 check (x between 0 and 1),
	y real not null default 0.5 check (y between 0 and 1),
	updated_at timestamptz not null default now(),
	unique (map_id, ref_id)
);
create index on public.campaign_map_tokens (campaign_id);
alter table public.campaign_map_tokens enable row level security;
create policy "tokens read" on public.campaign_map_tokens for select to authenticated using (companion.is_member(campaign_id));
create policy "tokens insert" on public.campaign_map_tokens for insert to authenticated with check (
	companion.is_dm(campaign_id) or (
		owner_trainer is not null and companion.owns_trainer(owner_trainer)
		and (select t.campaign_id from public.campaign_trainers t where t.id = owner_trainer) = campaign_id
		and ((kind = 'trainer' and ref_id = owner_trainer)
			or (kind = 'pokemon' and exists (select 1 from public.campaign_pokemon p where p.id = ref_id and p.trainer_id = owner_trainer)))
	));
create policy "tokens update" on public.campaign_map_tokens for update to authenticated
	using (companion.is_dm(campaign_id) or (owner_trainer is not null and companion.owns_trainer(owner_trainer)))
	with check (companion.is_dm(campaign_id) or (owner_trainer is not null and companion.owns_trainer(owner_trainer)));
create policy "tokens delete" on public.campaign_map_tokens for delete to authenticated
	using (companion.is_dm(campaign_id) or (owner_trainer is not null and companion.owns_trainer(owner_trainer)));
alter table public.campaign_map_tokens replica identity full;
alter publication supabase_realtime add table public.campaign_map_tokens;

-- Players may only move their tokens: everything but the position stays as it was.
create or replace function companion.guard_map_token() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null then return new; end if;
	if new.campaign_id is distinct from old.campaign_id or new.map_id is distinct from old.map_id or new.kind is distinct from old.kind
		or new.ref_id is distinct from old.ref_id or new.owner_trainer is distinct from old.owner_trainer
		or new.label is distinct from old.label or new.image is distinct from old.image then
		raise exception 'You can only move your tokens.' using errcode = '42501';
	end if;
	return new;
end
$$;
create trigger guard_map_token before update on public.campaign_map_tokens for each row execute function companion.guard_map_token();
