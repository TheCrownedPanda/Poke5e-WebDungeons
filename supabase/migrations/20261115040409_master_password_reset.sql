-- Password recovery for a home server without email.
--   * The server admin sets a master reset code (stored only as a bcrypt hash).
--   * Anyone who knows that code can set a new password for any username ("Forgot password?" on the sign-in screen).
--   * A DM can also reset the password of a player in their campaign directly.
-- The owner accepted the trade-off: whoever has the master code can take over any account on this server.
-- Failed code attempts are rate-limited to slow down guessing.

create table companion.server_settings (
	id boolean primary key default true check (id),
	master_reset_hash text,
	updated_at timestamptz not null default now()
);
insert into companion.server_settings (id) values (true);

create table companion.reset_attempts (
	at timestamptz not null default now(),
	username text not null,
	succeeded boolean not null
);
create index on companion.reset_attempts (at);

revoke all on companion.server_settings, companion.reset_attempts from anon, authenticated;

create or replace function companion.set_password(_user uuid, _password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
	if length(coalesce(_password, '')) < 6 then
		raise exception 'Passwords need at least 6 characters.' using errcode = '22023';
	end if;
	update auth.users set encrypted_password = extensions.crypt(_password, extensions.gen_salt('bf')), updated_at = now()
	where id = _user;
end
$$;
revoke execute on function companion.set_password(uuid, text) from public, anon, authenticated;

-- Admin: set or change the master reset code. Pass null to turn the feature off.
create or replace function public.set_master_reset_code(_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
	if not companion.is_admin() then
		raise exception 'Only the server admin can set the master reset code.' using errcode = '42501';
	end if;
	if _code is not null and length(trim(_code)) < 6 then
		raise exception 'The master code needs at least 6 characters.' using errcode = '22023';
	end if;
	update companion.server_settings
	set master_reset_hash = case when _code is null then null else extensions.crypt(trim(_code), extensions.gen_salt('bf')) end,
		updated_at = now()
	where id;
end
$$;

create or replace function public.has_master_reset_code() returns boolean
language sql stable security definer set search_path = '' as $$
	select master_reset_hash is not null from companion.server_settings
$$;

-- Anyone: reset a password with the master code. Usernames are case-insensitive.
create or replace function public.master_reset_password(_username text, _code text, _new_password text) returns void
language plpgsql security definer set search_path = '' as $$
declare
	_hash text;
	_user uuid;
	_name text := lower(trim(coalesce(_username, '')));
begin
	if (select count(*) from companion.reset_attempts where not succeeded and at > now() - interval '15 minutes') >= 10 then
		raise exception 'Too many wrong codes. Wait 15 minutes and try again.' using errcode = 'P0001';
	end if;
	select master_reset_hash into _hash from companion.server_settings;
	if _hash is null then
		raise exception 'Password reset is not set up on this server. Ask your DM.' using errcode = 'P0001';
	end if;
	select user_id into _user from public.profiles where username = _name;
	if _user is null or extensions.crypt(trim(coalesce(_code, '')), _hash) <> _hash then
		insert into companion.reset_attempts (username, succeeded) values (_name, false);
		raise exception 'Wrong username or master code.' using errcode = 'P0001';
	end if;
	perform companion.set_password(_user, _new_password);
	insert into companion.reset_attempts (username, succeeded) values (_name, true);
end
$$;

-- DM: reset the password of someone in one of their campaigns (or anyone, for the server admin).
create or replace function public.dm_reset_password(_user uuid, _new_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
	if not (companion.is_admin() or exists (
		select 1 from public.campaign_members target
		where target.user_id = _user and companion.is_dm(target.campaign_id)
	)) then
		raise exception 'You can only reset passwords for players in your campaigns.' using errcode = '42501';
	end if;
	perform companion.set_password(_user, _new_password);
end
$$;

revoke execute on function public.set_master_reset_code(text) from anon;
revoke execute on function public.dm_reset_password(uuid, text) from anon;
grant execute on function public.master_reset_password(text, text, text) to anon, authenticated;
grant execute on function public.has_master_reset_code() to anon, authenticated;
