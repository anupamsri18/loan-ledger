begin;
-- Dedicated single-organization beta. Public signup never creates access.
create schema if not exists ll_private;
revoke all on schema ll_private from public, anon, authenticated;
create type public.ll_role as enum ('admin','manager','borrower','lender');
create table public.ll_persons (
 id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,180}$'),
 name text not null check (length(trim(name)) between 1 and 200),
 mobile text not null default '' check (mobile ~ '^([0-9]{10})?$'),
 created_by uuid references auth.users(id) on delete set null
);
create table public.ll_profiles (
 user_id uuid primary key references auth.users(id) on delete cascade,
 email text not null, active boolean not null default false,
 person_id text unique references public.ll_persons(id) on delete restrict,
 created_at timestamptz not null default now()
);
create table public.ll_user_roles (
 user_id uuid not null references public.ll_profiles(user_id) on delete cascade,
 role public.ll_role not null, primary key(user_id,role)
);
create table public.ll_loans (
 id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,180}$'),
 loan_number text unique not null check (loan_number ~ '^LN-[0-9]{1,15}$'),
 lender_id text not null references public.ll_persons(id),
 borrower_id text not null references public.ll_persons(id),
 amount numeric(16,2) not null check (amount > 0 and amount <= 1000000000000),
 rate numeric(10,4) not null check (rate between 0 and 1000),
 rate_type text not null check (rate_type in ('month','year')),
 start_date date not null, created_at bigint not null check(created_at >= 0),
 check(lender_id <> borrower_id)
);
create index ll_loans_lender on public.ll_loans(lender_id,borrower_id);
create index ll_loans_borrower on public.ll_loans(borrower_id);
create table public.ll_payments (
 id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,180}$'),
 loan_id text not null references public.ll_loans(id) on delete restrict,
 date date not null,
 principal_paid numeric(16,2) not null check(principal_paid >= 0 and principal_paid <= 1000000000000),
 interest_paid numeric(16,2) not null check(interest_paid >= 0 and interest_paid <= 1000000000000),
 note text not null default '' check(length(note)<=1000),
 check(principal_paid+interest_paid > 0)
);
create index ll_payments_loan on public.ll_payments(loan_id,date);
create table public.ll_revision (singleton boolean primary key default true check(singleton), revision bigint not null default 0, counter bigint not null default 1000);
insert into public.ll_revision default values;
create table public.ll_audit (
 id bigint generated always as identity primary key, actor uuid,
 action text not null, object_id text, at timestamptz not null default now()
);
-- All tables deny direct API access (defense in depth: RLS and grants).
alter table public.ll_persons enable row level security;
alter table public.ll_profiles enable row level security;
alter table public.ll_user_roles enable row level security;
alter table public.ll_loans enable row level security;
alter table public.ll_payments enable row level security;
alter table public.ll_revision enable row level security;
alter table public.ll_audit enable row level security;
revoke all on public.ll_persons,public.ll_profiles,public.ll_user_roles,public.ll_loans,public.ll_payments,public.ll_revision,public.ll_audit from public,anon,authenticated;
-- Operator-only one-time bootstrap; never expose this table to the Data API.
create table ll_private.bootstrap_admin(email text primary key, consumed_at timestamptz);
alter table ll_private.bootstrap_admin enable row level security;
create function ll_private.activate_bootstrap() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.email_confirmed_at is not null and exists(select 1 from public.ll_profiles where user_id=new.id) then
   update ll_private.bootstrap_admin set consumed_at=now()
   where lower(email)=lower(new.email) and consumed_at is null;
   if found then
     update public.ll_profiles set active=true where user_id=new.id;
     insert into public.ll_user_roles(user_id,role) values(new.id,'admin') on conflict do nothing;
     insert into public.ll_audit(actor,action,object_id) values(new.id,'admin.bootstrap',new.id::text);
   end if;
 end if;
 return new;
end; $$;
create function ll_private.on_signup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.ll_profiles(user_id,email) values(new.id,coalesce(new.email,'')) on conflict do nothing;
 return new;
end; $$;
revoke all on function ll_private.on_signup() from public,anon,authenticated;
create trigger ll_signup after insert on auth.users for each row execute function ll_private.on_signup();
-- Alphabetical trigger order ensures ll_signup first on inserts.
create trigger ll_zbootstrap after insert or update of email_confirmed_at on auth.users for each row execute function ll_private.activate_bootstrap();
insert into public.ll_profiles(user_id,email) select id,coalesce(email,'') from auth.users on conflict do nothing;
create function ll_private.has_role(wanted public.ll_role) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.ll_profiles p join public.ll_user_roles r using(user_id)
 where p.user_id=auth.uid() and p.active and r.role=wanted);
$$;
create function ll_private.staff() returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.has_role('admin') or ll_private.has_role('manager');
$$;
create function ll_private.my_person() returns text language sql stable security definer set search_path='' as $$
 select person_id from public.ll_profiles where user_id=auth.uid() and active;
$$;
create function ll_private.can_read(l public.ll_loans) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff() or (ll_private.has_role('lender') and l.lender_id=ll_private.my_person())
 or (ll_private.has_role('borrower') and l.borrower_id=ll_private.my_person());
$$;
create function ll_private.can_lend(lender text) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff() or (ll_private.has_role('lender') and lender=ll_private.my_person());
$$;
create function ll_private.can_person(pid text) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff() or (ll_private.has_role('lender') and exists(select 1 from public.ll_persons p where p.id=pid and p.created_by=auth.uid()))
 or pid=ll_private.my_person() or exists(select 1 from public.ll_loans l where (l.lender_id=pid or l.borrower_id=pid) and ll_private.can_read(l));
$$;
create function public.ll_context() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('userId',p.user_id,'email',p.email,'active',p.active,'personId',p.person_id,
 'roles',coalesce((select jsonb_agg(r.role) from public.ll_user_roles r where r.user_id=p.user_id),'[]'::jsonb))
 from public.ll_profiles p where p.user_id=auth.uid();
$$;
create function public.ll_snapshot() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not exists(select 1 from public.ll_profiles where user_id=auth.uid() and active) then raise exception 'Access pending administrator approval' using errcode='42501'; end if;
 select jsonb_build_object('revision',r.revision,
 'meta',jsonb_build_array(jsonb_build_object('key','counter','value',r.counter)),
 'persons',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'mobile',p.mobile)) from public.ll_persons p where ll_private.can_person(p.id)),'[]'::jsonb),
 'loans',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'loanNumber',l.loan_number,'lenderId',l.lender_id,'borrowerId',l.borrower_id,'amount',l.amount,'rate',l.rate,'rateType',l.rate_type,'startDate',l.start_date,'createdAt',l.created_at)) from public.ll_loans l where ll_private.can_read(l)),'[]'::jsonb),
 'payments',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'loanId',p.loan_id,'date',p.date,'principalPaid',p.principal_paid,'interestPaid',p.interest_paid,'note',p.note)) from public.ll_payments p join public.ll_loans l on l.id=p.loan_id where ll_private.can_read(l)),'[]'::jsonb))
 into result from public.ll_revision r where singleton;
 return result;
end; $$;
-- Typed atomic patch, not arbitrary SQL or full-state replacement. One global revision
-- serializes edits and role changes. Conflicts require refresh; no blind retries.
create function public.ll_apply(expected_revision bigint, changes jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare rev public.ll_revision; x jsonb; oldl public.ll_loans; newl public.ll_loans; lp public.ll_payments; oid text;
begin
 select * into rev from public.ll_revision where singleton for update;
 if not (ll_private.staff() or ll_private.has_role('lender')) then raise exception 'Write access denied' using errcode='42501'; end if;
 if expected_revision is distinct from rev.revision then raise exception 'Ledger changed. Refresh and try again.' using errcode='40001'; end if;
 if jsonb_typeof(changes) is distinct from 'object' or octet_length(changes::text)>15000000 then raise exception 'Invalid change set'; end if;
 for x in select value from jsonb_array_elements(coalesce(changes->'persons','[]'::jsonb)) loop
   oid:=x->>'id';
   if exists(select 1 from public.ll_persons where id=oid) then
     if not ll_private.staff() then raise exception 'Only staff can edit people' using errcode='42501'; end if;
     update public.ll_persons set name=x->>'name',mobile=x->>'mobile' where id=oid;
   else
     insert into public.ll_persons(id,name,mobile,created_by) values(oid,x->>'name',x->>'mobile',auth.uid());
   end if;
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'person.write',oid);
 end loop;
 for x in select value from jsonb_array_elements(coalesce(changes->'loans','[]'::jsonb)) loop
   oid:=x->>'id';
   select * into oldl from public.ll_loans where id=oid;
   if not coalesce(ll_private.can_lend(x->>'lenderId'),false) or not coalesce(ll_private.can_person(x->>'borrowerId'),false) or not coalesce(ll_private.can_person(x->>'lenderId'),false) then raise exception 'Loan party access denied' using errcode='42501'; end if;
   if oldl.id is not null then
     if not coalesce(ll_private.can_lend(oldl.lender_id),false) then raise exception 'Loan write denied' using errcode='42501'; end if;
     if exists(select 1 from public.ll_payments where loan_id=oid) then raise exception 'Posted loan terms are locked'; end if;
     update public.ll_loans set lender_id=x->>'lenderId',borrower_id=x->>'borrowerId',amount=(x->>'amount')::numeric,
       rate=(x->>'rate')::numeric,rate_type=x->>'rateType',start_date=(x->>'startDate')::date where id=oid;
   else
     rev.counter:=rev.counter+1;
     insert into public.ll_loans(id,loan_number,lender_id,borrower_id,amount,rate,rate_type,start_date,created_at)
     values(oid,'LN-'||rev.counter,x->>'lenderId',x->>'borrowerId',(x->>'amount')::numeric,(x->>'rate')::numeric,x->>'rateType',(x->>'startDate')::date,(x->>'createdAt')::bigint);
   end if;
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'loan.write',oid);
 end loop;
 for x in select value from jsonb_array_elements(coalesce(changes->'payments','[]'::jsonb)) loop
   oid:=x->>'id';
   select * into newl from public.ll_loans where id=x->>'loanId';
   if newl.id is null or not coalesce(ll_private.can_lend(newl.lender_id),false) then raise exception 'Payment access denied' using errcode='42501'; end if;
   if (x->>'date')::date<newl.start_date or (x->>'date')::date>(now() at time zone 'Asia/Kolkata')::date then raise exception 'Invalid payment date'; end if;
   if (select coalesce(sum(principal_paid),0) from public.ll_payments where loan_id=newl.id)+(x->>'principalPaid')::numeric>newl.amount then raise exception 'Principal overpayment'; end if;
   insert into public.ll_payments(id,loan_id,date,principal_paid,interest_paid,note) values(oid,newl.id,(x->>'date')::date,(x->>'principalPaid')::numeric,(x->>'interestPaid')::numeric,x->>'note');
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'payment.add',oid);
 end loop;
 for oid in select jsonb_array_elements_text(coalesce(changes->'deleteLoans','[]'::jsonb)) loop
   if not ll_private.staff() then raise exception 'Only staff can delete unposted loans' using errcode='42501'; end if;
   delete from public.ll_loans where id=oid; -- FK prevents posted loan deletion
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'loan.delete',oid);
 end loop;
 update public.ll_revision set revision=rev.revision+1,counter=rev.counter where singleton;
 return public.ll_snapshot();
end; $$;
create function public.ll_admin_users() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not ll_private.has_role('admin') then raise exception 'Admin only' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('userId',p.user_id,'email',p.email,'active',p.active,'personId',p.person_id,
 'roles',coalesce((select jsonb_agg(r.role) from public.ll_user_roles r where r.user_id=p.user_id),'[]'::jsonb))) from public.ll_profiles p),'[]'::jsonb);
end; $$;
create function public.ll_admin_assign(target uuid, enabled boolean, person text, roles public.ll_role[]) returns void language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.ll_revision where singleton for update;
 if not ll_private.has_role('admin') or target=auth.uid() then raise exception 'Admin only; cannot edit own privileges' using errcode='42501'; end if;
 if enabled and (coalesce(cardinality(roles),0)=0 or (('borrower'=any(roles) or 'lender'=any(roles)) and person is null)) then raise exception 'Select roles and link a person for borrower/lender'; end if;
 update public.ll_profiles set active=enabled,person_id=person where user_id=target;
 if not found then raise exception 'Account not found'; end if;
 delete from public.ll_user_roles where user_id=target;
 insert into public.ll_user_roles select target,role from unnest(roles) role;
 update public.ll_revision set revision=revision+1 where singleton;
 insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'account.roles',target::text);
end; $$;
revoke all on all functions in schema ll_private from public,anon,authenticated;
revoke all on function public.ll_context(),public.ll_snapshot(),public.ll_apply(bigint,jsonb),public.ll_admin_users(),public.ll_admin_assign(uuid,boolean,text,public.ll_role[]) from public,anon,authenticated;
grant execute on function public.ll_context(),public.ll_snapshot(),public.ll_apply(bigint,jsonb),public.ll_admin_users(),public.ll_admin_assign(uuid,boolean,text,public.ll_role[]) to authenticated;
commit;
