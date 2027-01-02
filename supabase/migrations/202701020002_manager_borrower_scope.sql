begin;

-- Managers receive access only to borrower records explicitly assigned by an admin.
create table public.ll_manager_borrowers (
 manager_user_id uuid not null references public.ll_profiles(user_id) on delete cascade,
 borrower_id text not null references public.ll_persons(id) on delete restrict,
 primary key(manager_user_id,borrower_id)
);
create index ll_manager_borrowers_borrower on public.ll_manager_borrowers(borrower_id);
alter table public.ll_manager_borrowers enable row level security;
revoke all on public.ll_manager_borrowers from public,anon,authenticated;
-- Do not infer manager scopes from the old single person_id link; admins must review them.

-- Admin remains organization-wide. A manager must match a mapped borrower.
create or replace function ll_private.staff() returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.has_role('admin');
$$;
create function ll_private.can_manage_borrower(borrower text) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff() or (ll_private.has_role('manager') and exists(
   select 1 from public.ll_manager_borrowers m where m.manager_user_id=auth.uid() and m.borrower_id=borrower));
$$;
create or replace function ll_private.can_read(l public.ll_loans) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.can_manage_borrower(l.borrower_id)
 or (ll_private.has_role('lender') and l.lender_id=ll_private.my_person())
 or (ll_private.has_role('borrower') and l.borrower_id=ll_private.my_person());
$$;
create or replace function ll_private.can_lend(lender text) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff() or (ll_private.has_role('lender') and lender=ll_private.my_person());
$$;
create or replace function ll_private.can_person(pid text) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.staff()
 or (ll_private.has_role('manager') and (
   exists(select 1 from public.ll_manager_borrowers m where m.manager_user_id=auth.uid() and m.borrower_id=pid)
   or exists(select 1 from public.ll_loans l join public.ll_manager_borrowers m on m.borrower_id=l.borrower_id
     where m.manager_user_id=auth.uid() and (l.borrower_id=pid or l.lender_id=pid))))
 or (ll_private.has_role('lender') and exists(select 1 from public.ll_persons p where p.id=pid and p.created_by=auth.uid()))
 or pid=ll_private.my_person()
 or exists(select 1 from public.ll_loans l where (l.lender_id=pid or l.borrower_id=pid) and ll_private.can_read(l));
$$;

create or replace function public.ll_context() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('userId',p.user_id,'email',p.email,'active',p.active,'personId',p.person_id,
 'roles',coalesce((select jsonb_agg(r.role) from public.ll_user_roles r where r.user_id=p.user_id),'[]'::jsonb),
 'managedBorrowers',coalesce((select jsonb_agg(m.borrower_id order by m.borrower_id) from public.ll_manager_borrowers m where m.manager_user_id=p.user_id),'[]'::jsonb))
 from public.ll_profiles p where p.user_id=auth.uid();
$$;

create or replace function public.ll_apply(expected_revision bigint, changes jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare rev public.ll_revision; x jsonb; oldl public.ll_loans; newl public.ll_loans; oid text;
begin
 select * into rev from public.ll_revision where singleton for update;
 if not (ll_private.staff() or ll_private.has_role('manager') or ll_private.has_role('lender')) then raise exception 'Write access denied' using errcode='42501'; end if;
 if expected_revision is distinct from rev.revision then raise exception 'Ledger changed. Refresh and try again.' using errcode='40001'; end if;
 if jsonb_typeof(changes) is distinct from 'object' or octet_length(changes::text)>15000000 then raise exception 'Invalid change set'; end if;
 for x in select value from jsonb_array_elements(coalesce(changes->'persons','[]'::jsonb)) loop
   oid:=x->>'id';
   if exists(select 1 from public.ll_persons where id=oid) then
     if not ll_private.can_manage_borrower(oid) then raise exception 'Only admins or managers assigned to this borrower can edit people' using errcode='42501'; end if;
     update public.ll_persons set name=x->>'name',mobile=x->>'mobile' where id=oid;
   else
     if not (ll_private.staff() or ll_private.has_role('lender')) then raise exception 'Only admins or lenders can add people' using errcode='42501'; end if;
     insert into public.ll_persons(id,name,mobile,created_by) values(oid,x->>'name',x->>'mobile',auth.uid());
   end if;
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'person.write',oid);
 end loop;
 for x in select value from jsonb_array_elements(coalesce(changes->'loans','[]'::jsonb)) loop
   oid:=x->>'id';
   select * into oldl from public.ll_loans where id=oid;
   if not coalesce(ll_private.can_manage_borrower(x->>'borrowerId') or ll_private.can_lend(x->>'lenderId'),false)
      or not coalesce(ll_private.can_person(x->>'borrowerId'),false)
      or not coalesce(ll_private.can_person(x->>'lenderId'),false) then raise exception 'Loan party access denied' using errcode='42501'; end if;
   if oldl.id is not null then
     if not coalesce(ll_private.can_manage_borrower(oldl.borrower_id) or ll_private.can_lend(oldl.lender_id),false) then raise exception 'Loan write denied' using errcode='42501'; end if;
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
   if newl.id is null or not coalesce(ll_private.can_manage_borrower(newl.borrower_id) or ll_private.can_lend(newl.lender_id),false) then raise exception 'Payment access denied' using errcode='42501'; end if;
   if (x->>'date')::date<newl.start_date or (x->>'date')::date>(now() at time zone 'Asia/Kolkata')::date then raise exception 'Invalid payment date'; end if;
   if (select coalesce(sum(principal_paid),0) from public.ll_payments where loan_id=newl.id)+(x->>'principalPaid')::numeric>newl.amount then raise exception 'Principal overpayment'; end if;
   insert into public.ll_payments(id,loan_id,date,principal_paid,interest_paid,note) values(oid,newl.id,(x->>'date')::date,(x->>'principalPaid')::numeric,(x->>'interestPaid')::numeric,x->>'note');
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'payment.add',oid);
 end loop;
 for oid in select jsonb_array_elements_text(coalesce(changes->'deleteLoans','[]'::jsonb)) loop
   if not ll_private.staff() and not coalesce(ll_private.can_manage_borrower((select l.borrower_id from public.ll_loans l where l.id=oid)),false) then raise exception 'Only admins or assigned managers can delete unposted loans' using errcode='42501'; end if;
   delete from public.ll_loans where id=oid; -- FK prevents posted loan deletion
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'loan.delete',oid);
 end loop;
 update public.ll_revision set revision=rev.revision+1,counter=rev.counter where singleton;
 return public.ll_snapshot();
end; $$;

create or replace function public.ll_admin_users() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not ll_private.has_role('admin') then raise exception 'Admin only' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('userId',p.user_id,'email',p.email,'active',p.active,'personId',p.person_id,
 'roles',coalesce((select jsonb_agg(r.role) from public.ll_user_roles r where r.user_id=p.user_id),'[]'::jsonb),
 'managedBorrowers',coalesce((select jsonb_agg(m.borrower_id order by m.borrower_id) from public.ll_manager_borrowers m where m.manager_user_id=p.user_id),'[]'::jsonb))) from public.ll_profiles p),'[]'::jsonb);
end; $$;
create or replace function public.ll_admin_assign(target uuid, enabled boolean, person text, roles public.ll_role[], managed_borrowers text[]) returns void language plpgsql security definer set search_path='' as $$
declare selected_borrowers text[]:=coalesce(managed_borrowers,array[]::text[]); is_manager boolean;
begin
 perform 1 from public.ll_revision where singleton for update;
 if not ll_private.has_role('admin') or target=auth.uid() then raise exception 'Admin only; cannot edit own privileges' using errcode='42501'; end if;
 is_manager := 'manager'::public.ll_role = any(coalesce(roles,array[]::public.ll_role[]));
 if enabled and (coalesce(cardinality(roles),0)=0 or (('borrower'=any(roles) or 'lender'=any(roles)) and person is null)) then raise exception 'Select roles and link a person for borrower/lender'; end if;
 if is_manager and cardinality(selected_borrowers)=0 then raise exception 'Select at least one borrower for manager access'; end if;
 if not is_manager and cardinality(selected_borrowers)>0 then raise exception 'Borrower scopes require the manager role'; end if;
 if exists(select 1 from unnest(selected_borrowers) as selected(id) left join public.ll_persons p on p.id=selected.id where p.id is null) then raise exception 'A selected borrower record no longer exists'; end if;
 if exists(select 1 from unnest(selected_borrowers) as selected(id)
   where not exists(select 1 from public.ll_loans l where l.borrower_id=selected.id)
   and not exists(select 1 from public.ll_profiles p join public.ll_user_roles r on r.user_id=p.user_id where p.person_id=selected.id and r.role='borrower')) then
   raise exception 'Manager scope can include borrower records only';
 end if;
 update public.ll_profiles set active=enabled,person_id=person where user_id=target;
 if not found then raise exception 'Account not found'; end if;
 delete from public.ll_user_roles where user_id=target;
 insert into public.ll_user_roles select target,role from unnest(coalesce(roles,array[]::public.ll_role[])) role;
 delete from public.ll_manager_borrowers where manager_user_id=target;
 if is_manager then
   insert into public.ll_manager_borrowers(manager_user_id,borrower_id)
   select target,selected.id from (select distinct unnest(selected_borrowers) as id) selected;
 end if;
 update public.ll_revision set revision=revision+1 where singleton;
 insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'account.roles',target::text);
end; $$;

-- Keep the old RPC shape working for non-manager accounts while old tabs are open.
create or replace function public.ll_admin_assign(target uuid, enabled boolean, person text, roles public.ll_role[]) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.ll_admin_assign(target,enabled,person,roles,array[]::text[]);
end; $$;

revoke all on function ll_private.can_manage_borrower(text) from public,anon,authenticated;
revoke all on function public.ll_context(),public.ll_apply(bigint,jsonb),public.ll_admin_users(),public.ll_admin_assign(uuid,boolean,text,public.ll_role[]),public.ll_admin_assign(uuid,boolean,text,public.ll_role[],text[]) from public,anon,authenticated;
grant execute on function public.ll_context(),public.ll_apply(bigint,jsonb),public.ll_admin_users(),public.ll_admin_assign(uuid,boolean,text,public.ll_role[]),public.ll_admin_assign(uuid,boolean,text,public.ll_role[],text[]) to authenticated;
notify pgrst,'reload schema';
commit;
