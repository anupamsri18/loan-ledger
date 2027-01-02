-- Synthetic policy test in a single transaction, rolled back even on success.
begin;
insert into ll_private.bootstrap_admin(email) values('ll-test-admin@example.invalid');
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000000001','ll-test-admin@example.invalid',now()),
 ('00000000-0000-4000-8000-000000000002','ll-test-a@example.invalid',now()),
 ('00000000-0000-4000-8000-000000000003','ll-test-b@example.invalid',now()),
 ('00000000-0000-4000-8000-000000000004','ll-test-pending@example.invalid',null);
do $$ begin
 if has_table_privilege('authenticated','public.ll_loans','select') or has_table_privilege('anon','public.ll_persons','select') or has_function_privilege('anon','public.ll_snapshot()','execute') then raise exception 'Direct table or anonymous function grant leaked'; end if;
end $$;
set local role authenticated;
do $$
declare r jsonb; rev bigint;
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
 if (public.ll_context()->>'active')::boolean then raise exception 'Pending signup gained access'; end if;
 begin perform public.ll_snapshot(); raise exception 'Pending snapshot permitted'; exception when insufficient_privilege then null; end;
 begin perform public.ll_admin_users(); raise exception 'Pending user management permitted'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 if not (public.ll_context()->'roles' ? 'admin') then raise exception 'Verified bootstrap failed'; end if;
 rev:=(public.ll_snapshot()->>'revision')::bigint;
 r:=public.ll_apply(rev,'{"persons":[{"id":"LLTEST_A","name":"Synthetic A","mobile":""},{"id":"LLTEST_B","name":"Synthetic B","mobile":""},{"id":"LLTEST_C","name":"Synthetic C","mobile":""}],"loans":[{"id":"LLTEST_AB","lenderId":"LLTEST_A","borrowerId":"LLTEST_B","amount":10000,"rate":2,"rateType":"month","startDate":"2025-01-01","createdAt":1},{"id":"LLTEST_BA","lenderId":"LLTEST_B","borrowerId":"LLTEST_A","amount":5000,"rate":1,"rateType":"month","startDate":"2025-01-01","createdAt":2},{"id":"LLTEST_CA","lenderId":"LLTEST_C","borrowerId":"LLTEST_A","amount":3000,"rate":1,"rateType":"year","startDate":"2025-01-01","createdAt":3}],"payments":[]}'::jsonb);
 if not exists(select 1 from jsonb_array_elements(r->'loans') x where x->>'id'='LLTEST_AB') then raise exception 'Loan mutation not visible'; end if;
 perform public.ll_admin_assign('00000000-0000-4000-8000-000000000002',true,'LLTEST_A',array['lender','borrower']::public.ll_role[]);
 perform public.ll_admin_assign('00000000-0000-4000-8000-000000000003',true,'LLTEST_B',array['borrower']::public.ll_role[]);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 r:=public.ll_snapshot();
 if jsonb_array_length(r->'loans')<>1 or r->'loans'->0->>'id'<>'LLTEST_AB' then raise exception 'Borrower isolation failed'; end if;
 begin perform public.ll_apply((r->>'revision')::bigint,'{}'); raise exception 'Borrower write permitted'; exception when insufficient_privilege then null; end;
 begin perform public.ll_apply((r->>'revision')::bigint,'{"payments":[{"id":"LLTEST_FORBIDDEN","loanId":"LLTEST_BA","date":"2025-01-02","principalPaid":1,"interestPaid":0,"note":""}]}'); raise exception 'Unrelated borrower repayment permitted'; exception when insufficient_privilege then null; end;
 begin perform public.ll_admin_assign('00000000-0000-4000-8000-000000000003',true,'LLTEST_B',array['admin']::public.ll_role[]); raise exception 'Self-promotion permitted'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 r:=public.ll_snapshot();
 if jsonb_array_length(r->'loans')<>3 then raise exception 'Dual roles failed'; end if;
 r:=public.ll_apply((r->>'revision')::bigint,'{"payments":[{"id":"LLTEST_BORROWER_P","loanId":"LLTEST_BA","date":"2025-01-02","principalPaid":50,"interestPaid":0,"note":"Borrower repayment"}]}');
 r:=public.ll_apply((r->>'revision')::bigint,'{"payments":[{"id":"LLTEST_P","loanId":"LLTEST_AB","date":"2025-01-02","principalPaid":100,"interestPaid":0,"note":""}]}');
 if jsonb_array_length(r->'payments')<>2 then raise exception 'Borrower/lender repayments failed'; end if;
 begin perform public.ll_apply((r->>'revision')::bigint-1,'{}'); raise exception 'Stale mutation permitted'; exception when serialization_failure then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 perform public.ll_admin_assign('00000000-0000-4000-8000-000000000003',false,'LLTEST_B',array[]::public.ll_role[]);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 begin perform public.ll_snapshot(); raise exception 'Revoked account gained access'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'RBAC checks passed; synthetic changes rolled back' as result;
rollback;
