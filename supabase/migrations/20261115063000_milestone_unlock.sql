-- Owner request: with milestone leveling, the DM flips one switch that lets players level their own trainers,
-- and it stays on until the DM switches it off. Campaign settings:
--   milestoneUnlocked: boolean   — players may click "Level up"
--   milestoneLevel:    int|null  — up to this level (so nobody runs past the milestone)
create or replace function public.trainer_level_progress(_trainer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_settings jsonb;
	_method text;
	_current int;
	_cap int;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or not (companion.is_dm(t.campaign_id) or t.owner_id = auth.uid() or companion.players_see_full(t.campaign_id)) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	select c.settings into _settings from public.campaigns c where c.id = t.campaign_id;
	_method := coalesce(_settings ->> 'trainerLeveling', 'pokemon-levels');
	if _method = 'milestone' then
		_cap := case when coalesce((_settings ->> 'milestoneUnlocked')::boolean, false)
			then least(20, coalesce((_settings ->> 'milestoneLevel')::int, t.level + 1)) end;
		return jsonb_build_object(
			'method', _method, 'level', t.level, 'current', null,
			'target', _cap, 'unlocked', _cap is not null,
			'ready', _cap is not null and t.level < _cap
		);
	end if;
	if _method = 'pokedex' then
		_current := jsonb_array_length(coalesce(t.pokedex -> 'caught', '[]'::jsonb));
	else
		select coalesce(sum(level), 0) into _current from (
			select p.level from public.campaign_pokemon p where p.trainer_id = _trainer
			order by p.level desc limit companion.pokeslots(t.level)
		) top;
	end if;
	return jsonb_build_object(
		'method', _method,
		'level', t.level,
		'current', _current,
		'target', case when t.level >= 20 then null else companion.trainer_level_target(_method, t.level + 1) end,
		'ready', t.level < 20 and _current >= companion.trainer_level_target(_method, t.level + 1)
	);
end
$$;

create or replace function public.level_up_trainer(_trainer uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_progress jsonb;
begin
	select * into t from public.campaign_trainers where id = _trainer for update;
	if not found or not (companion.is_dm(t.campaign_id) or t.owner_id = auth.uid()) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	if t.level >= 20 then raise exception 'Already level 20.' using errcode = 'P0001'; end if;
	if not companion.is_dm(t.campaign_id) then
		_progress := public.trainer_level_progress(_trainer);
		if _progress ->> 'method' = 'milestone' and not coalesce((_progress ->> 'ready')::boolean, false) then
			raise exception 'Your DM hasn''t unlocked the next level yet.' using errcode = 'P0001';
		end if;
		if not (_progress ->> 'ready')::boolean then
			raise exception 'Not ready: % of % toward level %.', _progress ->> 'current', _progress ->> 'target', t.level + 1 using errcode = 'P0001';
		end if;
	end if;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_trainers set level = level + 1 where id = _trainer;
	perform set_config('companion.bypass_guard', 'off', true);
	return t.level + 1;
end
$$;
