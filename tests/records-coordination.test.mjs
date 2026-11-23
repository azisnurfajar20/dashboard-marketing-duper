import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordsFixture } from './helpers/records-fixture.mjs';

test('Supabase fixture installs auth setup ONLY, keeps anon/account protections, and refuses every marketing RPC/store', async t => {
  const f = await createRecordsFixture(); t.after(() => f.close());
  const { query, exec } = f.controls;
  assert.equal((await query("select count(*)::int n from pg_tables where tablename like 'marketing_record_%'")).rows[0].n,0);
  await exec('reset role; set role anon');
  await assert.rejects(query('select * from marketing_users'),/permission denied/);
  await exec('reset role; set role authenticated');
  await assert.rejects(query('select * from marketing_users'),/permission denied/);
  await exec('reset role; set role service_role');
  for (const name of ['marketing_record_mutation','marketing_record_freshness','marketing_record_receipts']) {
    await assert.rejects(f.appOptions.supabaseFetch('https://fixture.supabase.invalid/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:'sb_secret_records-fixture-only'},body:'{}'}),/Forbidden non-auth Supabase call/);
  }
  assert.equal(f.controls.forbiddenSupabaseCalls.length,3);
});
