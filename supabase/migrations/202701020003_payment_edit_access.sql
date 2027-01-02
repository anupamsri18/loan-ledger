begin;

-- Borrowers and lenders can maintain repayments on their own loans. Keep a
-- private before/after journal so edits and deletions remain reviewable.
create table ll_private.payment_revisions (
 id bigint generated always as identity primary key,
 payment_id text not null,
 loan_id text not null,
 actor uuid,
 action text not null check (action in ('insert','update','delete')),
 before_data jsonb,
 after_data jsonb,
 at timestamptz not null default now()
);
alter table ll_private.payment_revisions enable row level security;
revoke all on ll_private.payment_revisions from public,anon,authenticated;

create or replace function ll_private.can_repay(l public.ll_loans) returns boolean language sql stable security definer set search_path='' as $$
 select ll_private.can_manage_borrower(l.borrower_id)
 or ll_private.can_lend(l.lender_id)
 or (ll_private.has_role('borrower') and l.borrower_id=ll_private.my_person());
$$;
revoke all on function ll_private.can_repay(public.ll_loans) from public,anon,authenticated;

create or replace function public.ll_apply(expected_revision bigint, changes jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 rev public.ll_revision;
 x jsonb;
 oldl public.ll_loans;
 newl public.ll_loans;
 oldp public.ll_payments;
 newp public.ll_payments;
 oid text;
 before_data jsonb;
begin
 select * into rev from public.ll_revision where singleton for update;
 if expected_revision is distinct from rev.revision then raise exception 'Ledger changed. Refresh and try again.' using errcode='40001'; end if;
 if jsonb_typeof(changes) is distinct from 'object' or octet_length(changes::text)>15000000 then raise exception 'Invalid change set'; end if;
 if jsonb_typeof(coalesce(changes->'persons','[]'::jsonb))<>'array'
    or jsonb_typeof(coalesce(changes->'loans','[]'::jsonb))<>'array'
    or jsonb_typeof(coalesce(changes->'payments','[]'::jsonb))<>'array'
    or jsonb_typeof(coalesce(changes->'deleteLoans','[]'::jsonb))<>'array'
    or jsonb_typeof(coalesce(changes->'deletePayments','[]'::jsonb))<>'array' then raise exception 'Invalid change set'; end if;
 if not (ll_private.staff() or ll_private.has_role('manager') or ll_private.has_role('lender')) then
   if not ll_private.has_role('borrower')
      or jsonb_array_length(coalesce(changes->'persons','[]'::jsonb))>0
      or jsonb_array_length(coalesce(changes->'loans','[]'::jsonb))>0
      or jsonb_array_length(coalesce(changes->'deleteLoans','[]'::jsonb))>0
      or (jsonb_array_length(coalesce(changes->'payments','[]'::jsonb))=0 and jsonb_array_length(coalesce(changes->'deletePayments','[]'::jsonb))=0) then
     raise exception 'Borrowers may only maintain repayments' using errcode='42501';
   end if;
 end if;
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
   select * into oldp from public.ll_payments where id=oid;
   select * into newl from public.ll_loans where id=x->>'loanId';
   if newl.id is null or not coalesce(ll_private.can_repay(newl),false) then raise exception 'Payment access denied' using errcode='42501'; end if;
   if oldp.id is not null then
     select * into oldl from public.ll_loans where id=oldp.loan_id;
     if oldl.id is null or not coalesce(ll_private.can_repay(oldl),false) then raise exception 'Payment access denied' using errcode='42501'; end if;
     if oldp.loan_id<>newl.id then raise exception 'A repayment cannot be moved to another loan'; end if;
     before_data:=to_jsonb(oldp);
   else
     before_data:=null;
   end if;
   if (x->>'date')::date<newl.start_date or (x->>'date')::date>(now() at time zone 'Asia/Kolkata')::date then raise exception 'Invalid payment date'; end if;
   if (select coalesce(sum(principal_paid),0) from public.ll_payments where loan_id=newl.id and id<>oid)+(x->>'principalPaid')::numeric>newl.amount then raise exception 'Principal overpayment'; end if;
   if oldp.id is null then
     insert into public.ll_payments(id,loan_id,date,principal_paid,interest_paid,note)
     values(oid,newl.id,(x->>'date')::date,(x->>'principalPaid')::numeric,(x->>'interestPaid')::numeric,coalesce(x->>'note','')) returning * into newp;
     insert into ll_private.payment_revisions(payment_id,loan_id,actor,action,before_data,after_data)
       values(oid,newl.id,auth.uid(),'insert',null,to_jsonb(newp));
     insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'payment.add',oid);
   else
     update public.ll_payments set date=(x->>'date')::date,principal_paid=(x->>'principalPaid')::numeric,
       interest_paid=(x->>'interestPaid')::numeric,note=coalesce(x->>'note','') where id=oid returning * into newp;
     insert into ll_private.payment_revisions(payment_id,loan_id,actor,action,before_data,after_data)
       values(oid,newl.id,auth.uid(),'update',before_data,to_jsonb(newp));
     insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'payment.update',oid);
   end if;
 end loop;
 -- Process payment removals first so the existing loan FK still blocks any
 -- loan deletion whose posted repayment was not explicitly removed.
 for oid in select jsonb_array_elements_text(coalesce(changes->'deletePayments','[]'::jsonb)) loop
   select * into oldp from public.ll_payments where id=oid;
   if oldp.id is not null then
     select * into oldl from public.ll_loans where id=oldp.loan_id;
     if oldl.id is null or not coalesce(ll_private.can_repay(oldl),false) then raise exception 'Payment access denied' using errcode='42501'; end if;
     delete from public.ll_payments where id=oid;
     insert into ll_private.payment_revisions(payment_id,loan_id,actor,action,before_data,after_data)
       values(oid,oldp.loan_id,auth.uid(),'delete',to_jsonb(oldp),null);
     insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'payment.delete',oid);
   end if;
 end loop;
 for oid in select jsonb_array_elements_text(coalesce(changes->'deleteLoans','[]'::jsonb)) loop
   if not ll_private.staff() and not coalesce(ll_private.can_manage_borrower((select l.borrower_id from public.ll_loans l where l.id=oid)),false) then raise exception 'Only admins or assigned managers can delete unposted loans' using errcode='42501'; end if;
   delete from public.ll_loans where id=oid;
   insert into public.ll_audit(actor,action,object_id) values(auth.uid(),'loan.delete',oid);
 end loop;
 update public.ll_revision set revision=rev.revision+1,counter=rev.counter where singleton;
 return public.ll_snapshot();
end; $$;

revoke all on function public.ll_apply(bigint,jsonb) from public,anon,authenticated;
grant execute on function public.ll_apply(bigint,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
