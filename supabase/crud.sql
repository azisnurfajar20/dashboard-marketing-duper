-- Apply after setup.sql. Coordination only; marketing data stays in Google Sheets.
-- Do not expire/delete receipts automatically: pending/uncertain requires operator reconciliation.
begin;
create table if not exists public.marketing_record_leases (
  workbook text primary key check (workbook ~ '^[a-f0-9]{64}$'),
  token uuid,
  expires_at timestamptz
);
-- Durable invalidation metadata, never a copy of the marketing workbook.
alter table public.marketing_record_leases add column if not exists generation bigint not null default 0;
create table if not exists public.marketing_record_receipts (
  workbook text not null references public.marketing_record_leases(workbook),
  mutation uuid not null,
  payload text not null check (payload ~ '^[a-f0-9]{64}$'),
  actor text not null,
  token uuid not null,
  state text not null check (state in ('pending','sending','committed','rejected','uncertain')),
  result jsonb,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workbook, mutation)
);
create index if not exists marketing_record_unresolved on public.marketing_record_receipts(workbook) where state in ('pending','sending','uncertain');
alter table public.marketing_record_leases enable row level security;
alter table public.marketing_record_receipts enable row level security;
revoke all on public.marketing_record_leases, public.marketing_record_receipts from public, anon, authenticated;
grant select, insert, update, delete on public.marketing_record_leases, public.marketing_record_receipts to service_role;

create or replace function public.marketing_record_mutation(
  p_op text, p_workbook text, p_mutation uuid, p_payload text, p_actor text, p_token uuid, p_result jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare lease public.marketing_record_leases; receipt public.marketing_record_receipts;
begin
  if p_workbook !~ '^[a-f0-9]{64}$' or p_payload !~ '^[a-f0-9]{64}$' or p_mutation is null or p_token is null
    or p_actor is null or length(p_actor) not between 1 and 200 then raise exception 'Invalid mutation parameters'; end if;
  if p_op = 'begin' then
    insert into public.marketing_record_leases(workbook) values (p_workbook) on conflict do nothing;
  end if;
  select * into lease from public.marketing_record_leases where workbook = p_workbook for update;
  if not found then return jsonb_build_object('state','lost'); end if;
  select * into receipt from public.marketing_record_receipts where workbook = p_workbook and mutation = p_mutation;
  if found and (receipt.payload <> p_payload or receipt.actor <> p_actor) then return jsonb_build_object('state','conflict'); end if;
  if p_op = 'begin' then
    if receipt.mutation is not null then
      if receipt.state in ('committed','rejected') then return jsonb_build_object('state',receipt.state,'result',receipt.result); end if;
      return jsonb_build_object('state','uncertain');
    end if;
    -- Even an expired lease cannot unlock a dispatched or possibly dispatched write.
    if exists(select 1 from public.marketing_record_receipts where workbook = p_workbook and state in ('pending','sending','uncertain')) then
      return jsonb_build_object('state','uncertain');
    end if;
    if lease.expires_at > clock_timestamp() then return jsonb_build_object('state','busy'); end if;
    update public.marketing_record_leases set token = p_token, expires_at = clock_timestamp() + interval '120 seconds' where workbook = p_workbook;
    insert into public.marketing_record_receipts(workbook,mutation,payload,actor,token,state) values(p_workbook,p_mutation,p_payload,p_actor,p_token,'pending');
    return jsonb_build_object('state','acquired');
  end if;
  if receipt.mutation is null or receipt.token <> p_token then return jsonb_build_object('state','lost'); end if;
  if p_op = 'arm' then
    if receipt.state <> 'pending' or lease.token <> p_token or lease.expires_at < clock_timestamp() + interval '20 seconds' then
      return jsonb_build_object('state','lost');
    end if;
    update public.marketing_record_receipts set state = 'sending', updated_at = clock_timestamp() where workbook = p_workbook and mutation = p_mutation;
    -- Invalidate BEFORE Google dispatch, even if its response or the receipt is lost.
    update public.marketing_record_leases set generation = generation + 1 where workbook = p_workbook;
    return jsonb_build_object('state','sending');
  end if;
  if p_op not in ('committed','rejected','uncertain') then raise exception 'Invalid mutation operation'; end if;
  if receipt.state in ('committed','rejected','uncertain') then return jsonb_build_object('state',receipt.state,'result',receipt.result); end if;
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or octet_length(p_result::text) > 8192) then raise exception 'Invalid receipt'; end if;
  update public.marketing_record_receipts set state = p_op, result = p_result, updated_at = clock_timestamp() where workbook = p_workbook and mutation = p_mutation;
  update public.marketing_record_leases set token = null, expires_at = null, generation = generation + 1 where workbook = p_workbook and token = p_token;
  return jsonb_build_object('state',p_op,'result',p_result);
end;
$$;
revoke all on function public.marketing_record_mutation(text,text,uuid,text,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.marketing_record_mutation(text,text,uuid,text,text,uuid,jsonb) to service_role;
create or replace function public.marketing_record_freshness(p_workbook text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'generation', coalesce((select generation::text from public.marketing_record_leases where workbook = p_workbook), '0'),
    'blocked', exists(select 1 from public.marketing_record_receipts where workbook = p_workbook and state in ('sending','uncertain'))
  );
$$;
revoke all on function public.marketing_record_freshness(text) from public, anon, authenticated;
grant execute on function public.marketing_record_freshness(text) to service_role;
commit;
notify pgrst, 'reload schema';
