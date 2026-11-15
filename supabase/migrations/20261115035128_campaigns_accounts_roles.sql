-- Table Companion, phase 2: accounts, campaigns, membership, invites, and the campaign data the roles protect.
-- Security model:
--   * No public sign-up. auth.users inserts are rejected unless they carry a valid invite code,
--     except the very first account on the server, which becomes the server admin (the DM).
--   * Every campaign row is readable by campaign members only (RLS on campaign membership).
--   * DMs can write anything in their campaign. Players can update only their own trainer and Pokémon,
--     and a trigger rejects changes to DM-only columns (level, XP, money, species, stats, ownership...).
--   * Logins use usernames: the app maps "ash" to the auth email "ash@players.local".

create schema if not exists companion;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
	user_id uuid primary key references auth.users (id) on delete cascade,
	username text not null unique check (username ~ '^[a-z0-9_.-]{2,32}$'),
	display_name text not null,
	is_admin boolean not null default false,
	created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- campaigns
create table public.campaigns (
	id uuid primary key default gen_random_uuid(),
	name text not null check (length(name) between 1 and 80),
	settings jsonb not null default jsonb_build_object(
		'partySize', 6,
		'boxSize', 30,
		'shinyOdds', 100,
		'edition', '2024',
		'startingMoney', 0,
		'playerVisibility', 'summary'
	),
	created_by uuid not null references auth.users (id),
	created_at timestamptz not null default now()
);

create table public.campaign_members (
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	user_id uuid not null references auth.users (id) on delete cascade,
	role text not null check (role in ('dm', 'player')),
	joined_at timestamptz not null default now(),
	primary key (campaign_id, user_id)
);

create table public.campaign_invites (
	code text primary key default upper(substr(md5(gen_random_uuid()::text), 1, 8)),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	role text not null default 'player' check (role in ('dm', 'player')),
	created_by uuid not null references auth.users (id),
	created_at timestamptz not null default now(),
	expires_at timestamptz not null default now() + interval '14 days',
	used_by uuid references auth.users (id),
	used_at timestamptz
);

-- ---------------------------------------------------------------- campaign data
create table public.campaign_trainers (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	owner_id uuid references auth.users (id) on delete set null, -- null = NPC trainer
	name text not null,
	-- DM-only
	level int not null default 1 check (level between 1 and 20),
	exp int not null default 0 check (exp >= 0),
	money int not null default 0 check (money >= 0),
	sheet jsonb not null default '{}'::jsonb,       -- ability scores, class/path choices, proficiencies...
	pokedex jsonb not null default '{"seen": [], "caught": []}'::jsonb,
	source_ref text,                                -- e.g. 'foundry:<actorId>' for idempotent imports
	-- player-editable
	hp_current int,
	notes text not null default '',
	box_names text[] not null default array['Box 1'],
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	unique (campaign_id, source_ref)
);

create table public.campaign_inventory (
	trainer_id uuid not null references public.campaign_trainers (id) on delete cascade,
	item_id text not null,
	quantity int not null check (quantity > 0),
	primary key (trainer_id, item_id)
);

create table public.campaign_pokemon (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	trainer_id uuid references public.campaign_trainers (id) on delete cascade, -- null = wild / unowned
	-- DM-only
	species_id text not null,
	level int not null check (level between 1 and 20),
	exp int not null default 0 check (exp >= 0),
	hp_max int not null check (hp_max > 0),
	attributes jsonb not null,
	nature text not null,
	ability_id text not null,
	shiny boolean not null default false,
	source_ref text,
	-- player-editable (own Pokémon only)
	nickname text,
	hp_current int not null check (hp_current >= 0),
	moves jsonb not null default '[]'::jsonb,        -- [{ "moveId": "tackle", "ppUsed": 0 }]
	held_item_id text,
	status text[] not null default '{}',
	location text not null default 'box' check (location in ('party', 'box', 'none')),
	box int not null default 0,
	slot int not null default 0,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	unique (campaign_id, source_ref)
);

create index on public.campaign_members (user_id);
create index on public.campaign_trainers (campaign_id);
create index on public.campaign_trainers (owner_id);
create index on public.campaign_pokemon (campaign_id);
create index on public.campaign_pokemon (trainer_id);

-- ---------------------------------------------------------------- helpers (security definer: no RLS recursion)
create or replace function companion.is_member(_campaign uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.campaign_members m where m.campaign_id = _campaign and m.user_id = auth.uid())
$$;

create or replace function companion.is_dm(_campaign uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.campaign_members m where m.campaign_id = _campaign and m.user_id = auth.uid() and m.role = 'dm')
$$;

create or replace function companion.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
	select coalesce((select p.is_admin from public.profiles p where p.user_id = auth.uid()), false)
$$;

create or replace function companion.owns_trainer(_trainer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.campaign_trainers t where t.id = _trainer and t.owner_id = auth.uid())
$$;

create or replace function companion.players_see_full(_campaign uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select companion.is_member(_campaign) and coalesce((select c.settings ->> 'playerVisibility' from public.campaigns c where c.id = _campaign), 'summary') = 'full'
$$;

grant usage on schema companion to authenticated, anon;
grant execute on all functions in schema companion to authenticated;

-- ---------------------------------------------------------------- sign-up gate
-- Runs inside the auth.users insert. Raising here aborts the sign-up.
create or replace function companion.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	_code text := upper(trim(coalesce(new.raw_user_meta_data ->> 'invite_code', '')));
	_username text := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1))));
	_display text := coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), _username);
	_invite public.campaign_invites;
	_first boolean := not exists (select 1 from public.profiles);
begin
	if not _first then
		select * into _invite from public.campaign_invites i
		where i.code = _code and i.used_by is null and i.expires_at > now()
		for update;
		if not found then
			raise exception 'A valid invite code is required to create an account.' using errcode = 'P0001';
		end if;
	end if;

	insert into public.profiles (user_id, username, display_name, is_admin)
	values (new.id, _username, _display, _first);

	if not _first then
		update public.campaign_invites set used_by = new.id, used_at = now() where code = _invite.code;
		insert into public.campaign_members (campaign_id, user_id, role) values (_invite.campaign_id, new.id, _invite.role);
	end if;
	return new;
end
$$;

create trigger on_auth_user_created
	after insert on auth.users
	for each row execute function companion.handle_new_user();

-- ---------------------------------------------------------------- player edit guard
create or replace function companion.guard_trainer_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null then
		return new; -- DM or service role / migrations
	end if;
	if new.campaign_id is distinct from old.campaign_id
		or new.owner_id is distinct from old.owner_id
		or new.level is distinct from old.level
		or new.exp is distinct from old.exp
		or new.money is distinct from old.money
		or new.sheet is distinct from old.sheet
		or new.pokedex is distinct from old.pokedex
		or new.source_ref is distinct from old.source_ref then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	return new;
end
$$;

create trigger guard_trainer_update before update on public.campaign_trainers
	for each row execute function companion.guard_trainer_update();

create or replace function companion.move_ids(_moves jsonb) returns text[]
language sql immutable as $$
	select coalesce(array_agg(m ->> 'moveId' order by ord), '{}') from jsonb_array_elements(_moves) with ordinality as x(m, ord)
$$;

create or replace function companion.guard_pokemon_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null then
		return new;
	end if;
	if new.campaign_id is distinct from old.campaign_id
		or new.trainer_id is distinct from old.trainer_id
		or new.species_id is distinct from old.species_id
		or new.level is distinct from old.level
		or new.exp is distinct from old.exp
		or new.hp_max is distinct from old.hp_max
		or new.attributes is distinct from old.attributes
		or new.nature is distinct from old.nature
		or new.ability_id is distinct from old.ability_id
		or new.shiny is distinct from old.shiny
		or new.source_ref is distinct from old.source_ref
		or companion.move_ids(new.moves) is distinct from companion.move_ids(old.moves) then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	if new.hp_current > new.hp_max then
		raise exception 'HP cannot exceed max HP.' using errcode = '23514';
	end if;
	return new;
end
$$;

create trigger guard_pokemon_update before update on public.campaign_pokemon
	for each row execute function companion.guard_pokemon_update();

-- Party size is a campaign setting; enforce it for everyone.
create or replace function companion.guard_party_size() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	_max int;
	_count int;
begin
	if new.location <> 'party' or new.trainer_id is null then return new; end if;
	select coalesce((c.settings ->> 'partySize')::int, 6) into _max from public.campaigns c where c.id = new.campaign_id;
	select count(*) into _count from public.campaign_pokemon p
	where p.trainer_id = new.trainer_id and p.location = 'party' and p.id <> new.id;
	if _count >= _max then
		raise exception 'Party is full (% Pokémon).', _max using errcode = '23514';
	end if;
	return new;
end
$$;

create trigger guard_party_size before insert or update of location, trainer_id on public.campaign_pokemon
	for each row execute function companion.guard_party_size();

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.campaigns enable row level security;
alter table public.campaign_members enable row level security;
alter table public.campaign_invites enable row level security;
alter table public.campaign_trainers enable row level security;
alter table public.campaign_inventory enable row level security;
alter table public.campaign_pokemon enable row level security;

-- profiles: yourself, and people who share a campaign with you
create policy "profiles read" on public.profiles for select to authenticated using (
	user_id = auth.uid() or exists (
		select 1 from public.campaign_members a join public.campaign_members b on a.campaign_id = b.campaign_id
		where a.user_id = auth.uid() and b.user_id = profiles.user_id
	)
);
create policy "profiles update own" on public.profiles for update to authenticated
	using (user_id = auth.uid()) with check (user_id = auth.uid() and is_admin = companion.is_admin());

-- campaigns
create policy "campaigns read" on public.campaigns for select to authenticated using (companion.is_member(id));
create policy "campaigns update" on public.campaigns for update to authenticated using (companion.is_dm(id)) with check (companion.is_dm(id));
create policy "campaigns delete" on public.campaigns for delete to authenticated using (companion.is_dm(id));
-- insert goes through create_campaign()

-- members
create policy "members read" on public.campaign_members for select to authenticated using (companion.is_member(campaign_id));
create policy "members remove" on public.campaign_members for delete to authenticated using (companion.is_dm(campaign_id) and user_id <> auth.uid());
create policy "members change role" on public.campaign_members for update to authenticated using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

-- invites: DMs only
create policy "invites dm" on public.campaign_invites for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id) and created_by = auth.uid());

-- trainers: DM sees all; players see their own in full (others via campaign_trainer_summaries())
create policy "trainers read" on public.campaign_trainers for select to authenticated
	using (companion.is_dm(campaign_id) or owner_id = auth.uid() or (owner_id is not null and companion.players_see_full(campaign_id)));
create policy "trainers dm insert" on public.campaign_trainers for insert to authenticated with check (companion.is_dm(campaign_id));
create policy "trainers dm delete" on public.campaign_trainers for delete to authenticated using (companion.is_dm(campaign_id));
create policy "trainers update" on public.campaign_trainers for update to authenticated
	using (companion.is_dm(campaign_id) or owner_id = auth.uid())
	with check (companion.is_dm(campaign_id) or owner_id = auth.uid());

-- inventory: read own / DM; writes DM only (players spend items through checked functions later)
create policy "inventory read" on public.campaign_inventory for select to authenticated using (
	exists (select 1 from public.campaign_trainers t where t.id = trainer_id and (t.owner_id = auth.uid() or companion.is_dm(t.campaign_id)))
);
create policy "inventory dm write" on public.campaign_inventory for all to authenticated
	using (exists (select 1 from public.campaign_trainers t where t.id = trainer_id and companion.is_dm(t.campaign_id)))
	with check (exists (select 1 from public.campaign_trainers t where t.id = trainer_id and companion.is_dm(t.campaign_id)));

-- pokemon
create policy "pokemon read" on public.campaign_pokemon for select to authenticated
	using (companion.is_dm(campaign_id) or companion.owns_trainer(trainer_id) or (trainer_id is not null and companion.players_see_full(campaign_id)));
create policy "pokemon dm insert" on public.campaign_pokemon for insert to authenticated with check (companion.is_dm(campaign_id));
create policy "pokemon dm delete" on public.campaign_pokemon for delete to authenticated using (companion.is_dm(campaign_id));
create policy "pokemon update" on public.campaign_pokemon for update to authenticated
	using (companion.is_dm(campaign_id) or companion.owns_trainer(trainer_id))
	with check (companion.is_dm(campaign_id) or companion.owns_trainer(trainer_id));

-- ---------------------------------------------------------------- checked functions
create or replace function public.create_campaign(_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare _id uuid;
begin
	if not companion.is_admin() then
		raise exception 'Only the server admin can create campaigns.' using errcode = '42501';
	end if;
	insert into public.campaigns (name, created_by) values (_name, auth.uid()) returning id into _id;
	insert into public.campaign_members (campaign_id, user_id, role) values (_id, auth.uid(), 'dm');
	return _id;
end
$$;

create or replace function public.create_invite(_campaign uuid, _role text default 'player') returns text
language plpgsql security definer set search_path = '' as $$
declare _code text;
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can invite players.' using errcode = '42501';
	end if;
	insert into public.campaign_invites (campaign_id, role, created_by) values (_campaign, _role, auth.uid()) returning code into _code;
	return _code;
end
$$;

-- Existing account joins another campaign with a code.
create or replace function public.redeem_invite(_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare _invite public.campaign_invites;
begin
	if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
	select * into _invite from public.campaign_invites i
	where i.code = upper(trim(_code)) and i.used_by is null and i.expires_at > now() for update;
	if not found then raise exception 'That invite code is not valid.' using errcode = 'P0001'; end if;
	update public.campaign_invites set used_by = auth.uid(), used_at = now() where code = _invite.code;
	insert into public.campaign_members (campaign_id, user_id, role) values (_invite.campaign_id, auth.uid(), _invite.role)
	on conflict (campaign_id, user_id) do nothing;
	return _invite.campaign_id;
end
$$;

-- Anyone may check whether a code is usable before signing up (reveals only the campaign name).
create or replace function public.check_invite(_code text) returns text
language sql stable security definer set search_path = '' as $$
	select c.name from public.campaign_invites i join public.campaigns c on c.id = i.campaign_id
	where i.code = upper(trim(_code)) and i.used_by is null and i.expires_at > now()
$$;

-- Whether the server still needs its first (admin) account.
create or replace function public.needs_setup() returns boolean
language sql stable security definer set search_path = '' as $$
	select not exists (select 1 from public.profiles)
$$;

-- "Friends menu": what players may see of each other, per the campaign's playerVisibility setting.
create or replace function public.campaign_trainer_summaries(_campaign uuid)
returns table (trainer_id uuid, owner_id uuid, name text, level int, party jsonb, full_access boolean)
language plpgsql stable security definer set search_path = '' as $$
declare _vis text;
begin
	if not companion.is_member(_campaign) then
		raise exception 'Not a member of this campaign.' using errcode = '42501';
	end if;
	select coalesce(c.settings ->> 'playerVisibility', 'summary') into _vis from public.campaigns c where c.id = _campaign;
	if _vis = 'none' and not companion.is_dm(_campaign) then
		return query select t.id, t.owner_id, t.name, t.level, '[]'::jsonb, true
			from public.campaign_trainers t where t.campaign_id = _campaign and t.owner_id = auth.uid();
		return;
	end if;
	return query
	select t.id, t.owner_id, t.name, t.level,
		coalesce((
			select jsonb_agg(jsonb_build_object('speciesId', p.species_id, 'nickname', p.nickname, 'level', p.level, 'shiny', p.shiny) order by p.slot)
			from public.campaign_pokemon p where p.trainer_id = t.id and p.location = 'party'
		), '[]'::jsonb),
		(companion.is_dm(_campaign) or t.owner_id = auth.uid() or _vis = 'full')
	from public.campaign_trainers t
	where t.campaign_id = _campaign and t.owner_id is not null;
end
$$;

revoke execute on function public.create_campaign(text) from anon;
revoke execute on function public.create_invite(uuid, text) from anon;
revoke execute on function public.redeem_invite(text) from anon;
revoke execute on function public.campaign_trainer_summaries(uuid) from anon;

-- ---------------------------------------------------------------- realtime
alter publication supabase_realtime add table public.campaign_trainers, public.campaign_pokemon, public.campaign_inventory, public.campaign_members, public.campaigns;
