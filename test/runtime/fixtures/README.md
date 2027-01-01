# Original 0.0.2 compatibility fixture

`previous-0.0.2-search.gzip-fixture` is a gzip-compressed **synthetic** SQLite database generated through the public runtime of the former offline 0.0.2 npm package, commit `a74d85a` (tarball SHA-256 `e7ed8afdecf2c06dac69c9dfa89d7b20fb44e85af8a86a8fd46d8e82cea57e9d`). It contains only the invented 146 events from `legacy-v4-session.mjs`, a synthetic ledger record and a threshold setting. It contains no actual user session, credentials or attachments. It is not shipped in the installed npm package.

To recreate an equivalent fixture with Node 24.22.3+ and a private temporary directory, unpack that original tarball, import its `createRuntime(dir)`, and call:

```js
const session = syntheticV4Session()
await runtime.sync(session)
runtime.setSettings({thresholdRatio: .6125})
await runtime.ledgerAppend(session, {
  task_id: 'existing', title: 'Legacy synthetic task', status: 'in_progress',
  text: 'Do not rewrite preexisting evidence', next_step: 'Reopen original source'
})
runtime.close()
```

Gzip `dir/state.sqlite` after closing it. Generated ledger timestamps may differ. The test verifies that the archive really has schema v4 with the original columns and 128-byte signatures **before** exercising the migration, and compares its source rows before and after.
