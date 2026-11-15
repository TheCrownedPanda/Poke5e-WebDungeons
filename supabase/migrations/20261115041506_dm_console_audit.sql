-- Phase 4: DM console. Audit log of every change to trainers, Pokémon and inventory, one-click undo,
-- and bulk DM actions (XP, money, healing) applied atomically.

create table public.campaign_audit (
	id bigint generated always as identity primary key,
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	actor uuid references auth.users (id) on delete set null,
	table_name text not null check (table_name in ('campaign_trainers', 'campaign_pokemon', 'campaign_inventory')),
	action text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
	row_key jsonb not null,           -- {"id": ...} or {"trainer_id": ..., "item_id": ...}
	old_row jsonb,
	new_row jsonb,
	summary text not null default '',
	at timestamptz not null default now(),
	undone_at timestamptz,
	undone_by uuid references auth.users (id) on delete set null
);
create index on public.campaign_audit (campaign_id, at desc);

alter table public.campaign_audit enable row level security;
create policy "audit dm read" on public.campaign_audit for select to authenticated using (companion.is_dm(campaign_id));
alter publication supabase_realtime add table public.campaign_audit;

-- Human-readable one-liner, e.g. "money 500 → 1500, exp 0 → 300".
create or replace function companion.audit_diff(_old jsonb, _new jsonb) returns text
language sql immutable as $$
	select coalesce(string_agg(
		case when jsonb_typeof(_new -> k) in ('object', 'array') and k not in ('status')
			then format('%s updated', k)
			else format('%s %s → %s', k, coalesce(_old ->> k, '∅'), coalesce(_new ->> k, '∅')) end,
		', ' order by k), '')
	from jsonb_object_keys(coalesce(_new, '{}'::jsonb)) k
	where k not in ('updated_at', 'created_at') and (_old -> k) is distinct from (_new -> k)
$$;

create or replace function companion.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
	_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
	_row jsonb := coalesce(_new, _old);
	_campaign uuid;
	_key jsonb;
	_summary text;
begin
	if tg_table_name = 'campaign_inventory' then
		select t.campaign_id into _campaign from public.campaign_trainers t where t.id = (_row ->> 'trainer_id')::uuid;
		_key := jsonb_build_object('trainer_id', _row -> 'trainer_id', 'item_id', _row -> 'item_id');
	else
		_campaign := (_row ->> 'campaign_id')::uuid;
		_key := jsonb_build_object('id', _row -> 'id');
	end if;
	-- Parent trainer or the whole campaign is being deleted (cascade): nothing to log, and nothing to undo into.
	if _campaign is null or not exists (select 1 from public.campaigns c where c.id = _campaign) then return null; end if;

	if tg_op = 'UPDATE' then
		_summary := companion.audit_diff(_old, _new);
		if _summary = '' then return null; end if; -- nothing meaningful changed
	elsif tg_table_name = 'campaign_pokemon' then
		_summary := coalesce(_row ->> 'nickname', _row ->> 'species_id') || ' Lv' || (_row ->> 'level');
	elsif tg_table_name = 'campaign_inventory' then
		_summary := (_row ->> 'item_id') || ' ×' || (_row ->> 'quantity');
	else
		_summary := _row ->> 'name';
	end if;

	insert into public.campaign_audit (campaign_id, actor, table_name, action, row_key, old_row, new_row, summary)
	values (_campaign, auth.uid(), tg_table_name, tg_op, _key, _old, _new, _summary);
	return null;
end
$$;

create trigger audit_trainers after insert or update or delete on public.campaign_trainers for each row execute function companion.audit_row();
create trigger audit_pokemon after insert or update or delete on public.campaign_pokemon for each row execute function companion.audit_row();
create trigger audit_inventory after insert or update or delete on public.campaign_inventory for each row execute function companion.audit_row();

-- Undo one change: delete what was inserted, re-insert what was deleted, restore the old values of an update.
create or replace function public.undo_audit(_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
	_a public.campaign_audit;
	_where text;
	_twhere text; -- same condition, qualified with the "t" alias for UPDATE ... FROM
	_cols text;
begin
	select * into _a from public.campaign_audit where id = _id for update;
	if not found or not companion.is_dm(_a.campaign_id) then
		raise exception 'Only the DM can undo changes.' using errcode = '42501';
	end if;
	if _a.undone_at is not null then
		raise exception 'That change was already undone.' using errcode = 'P0001';
	end if;

	_where := case when _a.table_name = 'campaign_inventory'
		then format('trainer_id = %L and item_id = %L', _a.row_key ->> 'trainer_id', _a.row_key ->> 'item_id')
		else format('id = %L', _a.row_key ->> 'id') end;
	_twhere := case when _a.table_name = 'campaign_inventory'
		then format('t.trainer_id = %L and t.item_id = %L', _a.row_key ->> 'trainer_id', _a.row_key ->> 'item_id')
		else format('t.id = %L', _a.row_key ->> 'id') end;

	if _a.action = 'INSERT' then
		execute format('delete from public.%I where %s', _a.table_name, _where);
	elsif _a.action = 'DELETE' then
		execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)', _a.table_name, _a.table_name)
			using _a.old_row;
	else
		select string_agg(format('%I = r.%I', k, k), ', ') into _cols
		from jsonb_object_keys(_a.old_row) k
		where k not in ('id', 'campaign_id', 'created_at', 'updated_at', 'trainer_id', 'item_id');
		execute format('update public.%I t set %s from jsonb_populate_record(null::public.%I, $1) r where %s',
			_a.table_name, _cols, _a.table_name, _twhere)
			using _a.old_row;
	end if;

	update public.campaign_audit set undone_at = now(), undone_by = auth.uid() where id = _id;
end
$$;

-- Bulk award: trainer XP and money, plus XP for each trainer's party Pokémon.
create or replace function public.dm_award(_campaign uuid, _trainers uuid[], _exp int default 0, _money int default 0, _pokemon_exp int default 0)
returns void
language plpgsql security definer set search_path = '' as $$
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can award XP or money.' using errcode = '42501';
	end if;
	update public.campaign_trainers
	set exp = greatest(0, exp + coalesce(_exp, 0)), money = greatest(0, money + coalesce(_money, 0))
	where campaign_id = _campaign and id = any (_trainers) and (coalesce(_exp, 0) <> 0 or coalesce(_money, 0) <> 0);
	if coalesce(_pokemon_exp, 0) <> 0 then
		update public.campaign_pokemon
		set exp = greatest(0, exp + _pokemon_exp)
		where campaign_id = _campaign and trainer_id = any (_trainers) and location = 'party';
	end if;
end
$$;

-- Bulk heal: full HP, clear status, restore PP for every Pokémon of the given trainers.
create or replace function public.dm_heal(_campaign uuid, _trainers uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can heal everyone.' using errcode = '42501';
	end if;
	update public.campaign_pokemon
	set hp_current = hp_max, status = '{}',
		moves = coalesce((select jsonb_agg(jsonb_set(m, '{ppUsed}', '0'::jsonb)) from jsonb_array_elements(moves) m), '[]'::jsonb)
	where campaign_id = _campaign and trainer_id = any (_trainers)
		and (hp_current <> hp_max or status <> '{}' or exists (select 1 from jsonb_array_elements(moves) m where (m ->> 'ppUsed')::int > 0));
end
$$;

revoke execute on function public.undo_audit(bigint) from anon;
revoke execute on function public.dm_award(uuid, uuid[], int, int, int) from anon;
revoke execute on function public.dm_heal(uuid, uuid[]) from anon;
