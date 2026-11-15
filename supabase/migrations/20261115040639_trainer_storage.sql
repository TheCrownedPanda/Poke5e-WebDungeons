-- Phase 3: server-stored trainers, party and PC.

-- Realtime needs the old row on UPDATE/DELETE so filtered subscriptions (trainer_id=eq.X) see moves and deletions.
alter table public.campaign_trainers replica identity full;
alter table public.campaign_pokemon replica identity full;
alter table public.campaign_inventory replica identity full;

-- A player makes their own trainer: one per campaign, DM-only fields start at campaign defaults.
create or replace function public.create_my_trainer(_campaign uuid, _name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	_id uuid;
	_money int;
begin
	if not companion.is_member(_campaign) then
		raise exception 'Not a member of this campaign.' using errcode = '42501';
	end if;
	if exists (select 1 from public.campaign_trainers t where t.campaign_id = _campaign and t.owner_id = auth.uid()) then
		raise exception 'You already have a trainer in this campaign.' using errcode = '23505';
	end if;
	if length(trim(coalesce(_name, ''))) = 0 then
		raise exception 'Give your trainer a name.' using errcode = '22023';
	end if;
	select coalesce((c.settings ->> 'startingMoney')::int, 0) into _money from public.campaigns c where c.id = _campaign;
	insert into public.campaign_trainers (campaign_id, owner_id, name, money)
	values (_campaign, auth.uid(), trim(_name), _money)
	returning id into _id;
	return _id;
end
$$;

-- Rearranges a trainer's party and PC in one atomic step.
-- _party: ordered Pokémon ids. _boxes: array of arrays of ids, one per box, in order.
-- Every Pokémon the trainer owns must appear exactly once.
create or replace function public.arrange_pokemon(_trainer uuid, _party uuid[], _boxes jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	_campaign uuid;
	_max int;
	_listed uuid[];
	_owned uuid[];
	_box jsonb;
	_b int := 0;
	_i int;
begin
	select t.campaign_id into _campaign from public.campaign_trainers t where t.id = _trainer;
	if _campaign is null or not (companion.owns_trainer(_trainer) or companion.is_dm(_campaign)) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	select coalesce((c.settings ->> 'partySize')::int, 6) into _max from public.campaigns c where c.id = _campaign;
	if coalesce(array_length(_party, 1), 0) > _max then
		raise exception 'Party is full (% Pokémon).', _max using errcode = '23514';
	end if;

	select coalesce(_party, '{}') || coalesce(array_agg(x::uuid), '{}')
	into _listed
	from jsonb_array_elements(coalesce(_boxes, '[]'::jsonb)) b, jsonb_array_elements_text(b) x;
	select coalesce(array_agg(p.id), '{}') into _owned from public.campaign_pokemon p where p.trainer_id = _trainer;
	if (select count(distinct x) from unnest(_listed) x) <> coalesce(array_length(_listed, 1), 0)
		or not (_listed @> _owned and _owned @> _listed) then
		raise exception 'The layout must list each of your Pokémon exactly once.' using errcode = '22023';
	end if;

	-- Park everything first so the party-size trigger never sees a half-applied layout.
	update public.campaign_pokemon set location = 'none' where trainer_id = _trainer;
	for _i in 1 .. coalesce(array_length(_party, 1), 0) loop
		update public.campaign_pokemon set location = 'party', box = 0, slot = _i - 1 where id = _party[_i];
	end loop;
	for _box in select value from jsonb_array_elements(coalesce(_boxes, '[]'::jsonb)) loop
		_i := 0;
		update public.campaign_pokemon p set location = 'box', box = _b, slot = x.ord - 1
		from jsonb_array_elements_text(_box) with ordinality as x(id, ord)
		where p.id = x.id::uuid;
		_b := _b + 1;
	end loop;
end
$$;

revoke execute on function public.create_my_trainer(uuid, text) from anon;
revoke execute on function public.arrange_pokemon(uuid, uuid[], jsonb) from anon;
