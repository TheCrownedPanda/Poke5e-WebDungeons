-- Fix: with nothing in front of the party (event null) the shop / trader / Center / item checks let calls through
-- (null <> 'center' is null). Same functions, with the kind check made null-safe.

create or replace function public.expedition_heal(_expedition uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or companion.exp_caller(x) is null then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or coalesce(x.event ->> 'kind', '') <> 'center' then raise exception 'There''s no Pokémon Center here.' using errcode = 'P0001'; end if;
	if coalesce((x.event -> 'done' ->> 'healed')::boolean, false) then return; end if;
	perform companion.exp_heal(x.members);
	update public.campaign_expeditions set event = jsonb_set(event, '{done,healed}', 'true'::jsonb),
		log = log || to_jsonb('Your Pokémon were healed to full health.'::text), updated_at = now()
	where id = _expedition;
end
$$;

create or replace function public.expedition_buy(_expedition uuid, _trainer uuid, _item text, _quantity int) returns int
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	_row jsonb;
	_cost int;
	_money int;
begin
	select * into x from public.campaign_expeditions where id = _expedition;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or coalesce(x.event ->> 'kind', '') <> 'shop' then raise exception 'There''s no shop here.' using errcode = 'P0001'; end if;
	select s into _row from jsonb_array_elements(x.event -> 'stock') s where s ->> 'itemId' = _item;
	if _row is null then raise exception 'They don''t sell that.' using errcode = 'P0001'; end if;
	if _quantity is null or _quantity not between 1 and 99 then raise exception 'Buy 1–99.' using errcode = '22023'; end if;
	_cost := (_row ->> 'price')::int * _quantity;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_trainers set money = money - _cost where id = _trainer and money >= _cost returning money into _money;
	if not found then perform set_config('companion.bypass_guard', 'off', true); raise exception 'Not enough money (₽%).', _cost using errcode = 'P0001'; end if;
	insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, _item, _quantity)
	on conflict (trainer_id, item_id) do update set quantity = least(999, public.campaign_inventory.quantity + excluded.quantity);
	perform set_config('companion.bypass_guard', 'off', true);
	return _money;
end
$$;

create or replace function public.expedition_trade(_expedition uuid, _trainer uuid, _give uuid, _offer int) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	g public.campaign_pokemon;
	_mon jsonb;
	_new uuid;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or coalesce(x.event ->> 'kind', '') <> 'trader' then raise exception 'There''s no trader here.' using errcode = 'P0001'; end if;
	if x.event -> 'done' ? _trainer::text then raise exception 'You''ve already traded here.' using errcode = 'P0001'; end if;
	if x.event -> 'taken' @> to_jsonb(_offer) then raise exception 'Someone already took that one.' using errcode = 'P0001'; end if;
	_mon := x.event -> 'offers' -> _offer -> 'pokemon';
	if _mon is null then raise exception 'No such offer.' using errcode = 'P0002'; end if;
	select * into g from public.campaign_pokemon where id = _give and trainer_id = _trainer;
	if not found then raise exception 'That isn''t your Pokémon.' using errcode = '42501'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	delete from public.campaign_pokemon where id = _give;
	_new := companion.exp_add_mon(x.campaign_id, _trainer, null, _mon, g.location, g.box, g.slot);
	update public.campaign_trainers t set pokedex = jsonb_set(coalesce(t.pokedex, '{}'::jsonb), '{caught}',
		(select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(t.pokedex -> 'caught', '[]'::jsonb)) v union select _mon ->> 'species_id') s))
	where t.id = _trainer;
	perform companion.add_seen(_trainer, array[_mon ->> 'species_id']);
	perform set_config('companion.bypass_guard', 'off', true);
	update public.campaign_expeditions set
		event = jsonb_set(jsonb_set(event, '{taken}', (event -> 'taken') || to_jsonb(_offer)), array['done', _trainer::text], 'true'::jsonb),
		log = log || to_jsonb(format('%s traded %s for %s.', (select name from public.campaign_trainers where id = _trainer),
			coalesce(g.nickname, initcap(replace(g.species_id, '-', ' '))), initcap(replace(_mon ->> 'species_id', '-', ' ')))),
		updated_at = now()
	where id = _expedition;
	return _new;
end
$$;

create or replace function public.expedition_claim(_expedition uuid, _trainer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or coalesce(x.event ->> 'kind', '') <> 'item' then raise exception 'There''s nothing to pick up.' using errcode = 'P0001'; end if;
	if x.event -> 'done' ? _trainer::text then raise exception 'You already picked yours up.' using errcode = 'P0001'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, x.event ->> 'itemId', (x.event ->> 'quantity')::int)
	on conflict (trainer_id, item_id) do update set quantity = least(999, public.campaign_inventory.quantity + excluded.quantity);
	perform set_config('companion.bypass_guard', 'off', true);
	update public.campaign_expeditions set event = jsonb_set(event, array['done', _trainer::text], 'true'::jsonb), updated_at = now() where id = _expedition;
end
$$;
