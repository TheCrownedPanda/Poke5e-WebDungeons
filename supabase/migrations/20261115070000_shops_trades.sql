-- Phase 8: shops (Tools module shop app), loot hand-outs, and trades between players (DM approval optional).

-- ---------------------------------------------------------------- saved shops (module setting "savedShops")
create table public.campaign_shops (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	name text not null,
	percent int not null default 100,
	rows jsonb not null default '[]'::jsonb,   -- [{ id, name, priceOverride }]
	created_at timestamptz not null default now()
);
alter table public.campaign_shops enable row level security;
create policy "shops dm" on public.campaign_shops for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

-- DM: give items to a trainer (loot), optionally charging money (shop sale). Items stack onto what they already have.
-- _items: [{ itemId, quantity }]
create or replace function public.dm_give_items(_trainer uuid, _items jsonb, _cost int default 0) returns int
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	i jsonb;
begin
	select * into t from public.campaign_trainers where id = _trainer for update;
	if not found or not companion.is_dm(t.campaign_id) then raise exception 'Only the DM can hand out items.' using errcode = '42501'; end if;
	if coalesce(_cost, 0) > t.money then
		raise exception '% has ₽% but this costs ₽%. Untick "Charge money" to give it anyway.', t.name, t.money, _cost using errcode = 'P0001';
	end if;
	update public.campaign_trainers set money = money - greatest(0, coalesce(_cost, 0)) where id = _trainer and coalesce(_cost, 0) > 0;
	for i in select value from jsonb_array_elements(coalesce(_items, '[]'::jsonb)) loop
		continue when coalesce((i ->> 'quantity')::int, 0) <= 0;
		insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, i ->> 'itemId', (i ->> 'quantity')::int)
		on conflict (trainer_id, item_id) do update set quantity = public.campaign_inventory.quantity + excluded.quantity;
	end loop;
	return (select money from public.campaign_trainers where id = _trainer);
end
$$;

-- ---------------------------------------------------------------- trades
create table public.campaign_trades (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	from_trainer uuid not null references public.campaign_trainers (id) on delete cascade,
	to_trainer uuid not null references public.campaign_trainers (id) on delete cascade,
	offer jsonb not null default '{"pokemon": [], "items": [], "money": 0}'::jsonb,
	request jsonb not null default '{"pokemon": [], "items": [], "money": 0}'::jsonb,
	message text not null default '',
	status text not null default 'proposed' check (status in ('proposed', 'accepted', 'completed', 'declined', 'cancelled')),
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on public.campaign_trades (campaign_id, status);
alter table public.campaign_trades enable row level security;
create policy "trades read" on public.campaign_trades for select to authenticated using (
	companion.is_dm(campaign_id) or companion.owns_trainer(from_trainer) or companion.owns_trainer(to_trainer));
alter table public.campaign_trades replica identity full;
alter publication supabase_realtime add table public.campaign_trades;

-- Checks a trader still has what one side of the deal promises.
create or replace function companion.trade_side_ok(_trainer uuid, _side jsonb) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
	_pid text;
	i jsonb;
	_have int;
begin
	for _pid in select jsonb_array_elements_text(coalesce(_side -> 'pokemon', '[]'::jsonb)) loop
		if not exists (select 1 from public.campaign_pokemon where id = _pid::uuid and trainer_id = _trainer) then
			return 'A Pokémon in the trade no longer belongs to its trainer.';
		end if;
	end loop;
	for i in select value from jsonb_array_elements(coalesce(_side -> 'items', '[]'::jsonb)) loop
		select quantity into _have from public.campaign_inventory where trainer_id = _trainer and item_id = i ->> 'itemId';
		if coalesce(_have, 0) < (i ->> 'quantity')::int then return format('Not enough %s.', i ->> 'itemId'); end if;
	end loop;
	if coalesce((_side ->> 'money')::int, 0) > (select money from public.campaign_trainers where id = _trainer) then
		return 'Not enough money.';
	end if;
	return null;
end
$$;

-- Moves one side of a trade from one trainer to the other.
create or replace function companion.trade_move(_from uuid, _to uuid, _side jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	_pid text;
	i jsonb;
	_q int;
	_in_party int;
	_species text;
begin
	for _pid in select jsonb_array_elements_text(coalesce(_side -> 'pokemon', '[]'::jsonb)) loop
		select count(*) into _in_party from public.campaign_pokemon where trainer_id = _to and location = 'party';
		update public.campaign_pokemon set trainer_id = _to,
			location = case when _in_party < companion.party_limit(_to) then 'party' else 'box' end,
			box = 0, slot = case when _in_party < companion.party_limit(_to) then _in_party
				else (select count(*) from public.campaign_pokemon where trainer_id = _to and location = 'box' and box = 0) end
		where id = _pid::uuid returning species_id into _species;
		update public.campaign_trainers tr set pokedex = jsonb_build_object(
			'seen', (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(tr.pokedex -> 'seen', '[]'::jsonb)) x union select _species) s),
			'caught', (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(tr.pokedex -> 'caught', '[]'::jsonb)) x union select _species) s)
		) || (coalesce(tr.pokedex, '{}'::jsonb) - 'seen' - 'caught') where tr.id = _to;
	end loop;
	for i in select value from jsonb_array_elements(coalesce(_side -> 'items', '[]'::jsonb)) loop
		_q := (i ->> 'quantity')::int;
		update public.campaign_inventory set quantity = quantity - _q where trainer_id = _from and item_id = i ->> 'itemId';
		delete from public.campaign_inventory where trainer_id = _from and item_id = i ->> 'itemId' and quantity <= 0;
		insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_to, i ->> 'itemId', _q)
		on conflict (trainer_id, item_id) do update set quantity = public.campaign_inventory.quantity + excluded.quantity;
	end loop;
	if coalesce((_side ->> 'money')::int, 0) > 0 then
		update public.campaign_trainers set money = money - (_side ->> 'money')::int where id = _from;
		update public.campaign_trainers set money = money + (_side ->> 'money')::int where id = _to;
	end if;
end
$$;

create or replace function companion.trade_execute(_trade uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	tr public.campaign_trades;
	_err text;
begin
	select * into tr from public.campaign_trades where id = _trade for update;
	_err := coalesce(companion.trade_side_ok(tr.from_trainer, tr.offer), companion.trade_side_ok(tr.to_trainer, tr.request));
	if _err is not null then raise exception '%', _err using errcode = 'P0001'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	-- Party-size checks see the final layout only: move Pokémon out first, then place them.
	perform companion.trade_move(tr.from_trainer, tr.to_trainer, tr.offer);
	perform companion.trade_move(tr.to_trainer, tr.from_trainer, tr.request);
	update public.campaign_trades set status = 'completed', updated_at = now() where id = _trade;
	perform set_config('companion.bypass_guard', 'off', true);
end
$$;

create or replace function public.propose_trade(_from uuid, _to uuid, _offer jsonb, _request jsonb, _message text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	f public.campaign_trainers;
	t public.campaign_trainers;
	_err text;
	_id uuid;
begin
	select * into f from public.campaign_trainers where id = _from;
	select * into t from public.campaign_trainers where id = _to;
	if f.id is null or t.id is null or f.campaign_id <> t.campaign_id or _from = _to then raise exception 'Pick another trainer in your campaign.' using errcode = 'P0001'; end if;
	if not (f.owner_id = auth.uid() or companion.is_dm(f.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if t.owner_id is null then raise exception 'You can only trade with other players.' using errcode = 'P0001'; end if;
	_err := coalesce(companion.trade_side_ok(_from, _offer), companion.trade_side_ok(_to, _request));
	if _err is not null then raise exception '%', _err using errcode = 'P0001'; end if;
	insert into public.campaign_trades (campaign_id, from_trainer, to_trainer, offer, request, message)
	values (f.campaign_id, _from, _to, coalesce(_offer, '{}'::jsonb), coalesce(_request, '{}'::jsonb), coalesce(_message, ''))
	returning id into _id;
	return _id;
end
$$;

-- The other player accepts or declines. With the campaign setting "tradeApproval" the DM must approve accepted trades.
create or replace function public.respond_trade(_trade uuid, _accept boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
	tr public.campaign_trades;
	_approval boolean;
begin
	select * into tr from public.campaign_trades where id = _trade for update;
	if not found or tr.status <> 'proposed' then raise exception 'That trade is no longer open.' using errcode = 'P0001'; end if;
	if not companion.owns_trainer(tr.to_trainer) then raise exception 'This offer is not for you.' using errcode = '42501'; end if;
	if not _accept then
		update public.campaign_trades set status = 'declined', updated_at = now() where id = _trade;
		return 'declined';
	end if;
	select coalesce((settings ->> 'tradeApproval')::boolean, false) into _approval from public.campaigns where id = tr.campaign_id;
	if _approval then
		update public.campaign_trades set status = 'accepted', updated_at = now() where id = _trade;
		return 'accepted';
	end if;
	perform companion.trade_execute(_trade);
	return 'completed';
end
$$;

create or replace function public.approve_trade(_trade uuid, _approve boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare tr public.campaign_trades;
begin
	select * into tr from public.campaign_trades where id = _trade for update;
	if not found or not companion.is_dm(tr.campaign_id) then raise exception 'Only the DM approves trades.' using errcode = '42501'; end if;
	if tr.status not in ('proposed', 'accepted') then raise exception 'That trade is no longer open.' using errcode = 'P0001'; end if;
	if not _approve then
		update public.campaign_trades set status = 'declined', updated_at = now() where id = _trade;
		return 'declined';
	end if;
	perform companion.trade_execute(_trade);
	return 'completed';
end
$$;

create or replace function public.cancel_trade(_trade uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare tr public.campaign_trades;
begin
	select * into tr from public.campaign_trades where id = _trade for update;
	if not found or not (companion.owns_trainer(tr.from_trainer) or companion.is_dm(tr.campaign_id)) then raise exception 'Not your trade.' using errcode = '42501'; end if;
	if tr.status in ('completed', 'declined', 'cancelled') then return; end if;
	update public.campaign_trades set status = 'cancelled', updated_at = now() where id = _trade;
end
$$;

revoke execute on function public.dm_give_items(uuid, jsonb, int) from anon;
revoke execute on function public.propose_trade(uuid, uuid, jsonb, jsonb, text) from anon;
revoke execute on function public.respond_trade(uuid, boolean) from anon;
revoke execute on function public.approve_trade(uuid, boolean) from anon;
revoke execute on function public.cancel_trade(uuid) from anon;
