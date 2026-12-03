# S3 conformance

`mise run infra:s3-conformance` checks the S3 operations for the selected
storage profile. Cloudflare R2 stores app assets and backups (ADR 0015).

## Cloudflare R2

Use the account's S3 API endpoint, region `auto`, and credentials with read
and write access to the test bucket. Load the credentials from the owner's
secret store into `S3_CONFORMANCE_ACCESS_KEY_ID` and
`S3_CONFORMANCE_SECRET_ACCESS_KEY` before running:

```sh
S3_CONFORMANCE_ENDPOINT='https://<account>.r2.cloudflarestorage.com' \
S3_CONFORMANCE_PROFILE=r2 \
S3_CONFORMANCE_REGION=auto \
S3_CONFORMANCE_BUCKET=my-test-bucket \
mise run infra:s3-conformance
```

Configured endpoints default to the `r2` profile and region `auto`. The R2
profile puts, lists, and reads objects. It verifies that `If-None-Match: *`
returns HTTP 412 for an existing key and that a plain delete makes the object
unreadable. See [Cloudflare's S3 API compatibility table](https://developers.cloudflare.com/r2/api/s3/api/).

The suite writes under a unique `s3-conformance/<random>/` prefix in a supplied
bucket and only removes objects from that prefix. Omit `S3_CONFORMANCE_BUCKET`
to create and remove a temporary plain bucket with credentials that allow bucket
creation and deletion.

## Local fallback (RustFS)

Leave `S3_CONFORMANCE_ENDPOINT` unset to start the Compose `objectstore` and use
its local root credentials.

```sh
mise run infra:s3-conformance
```

For a running RustFS endpoint, set `S3_CONFORMANCE_PROFILE=rustfs` and supply the
endpoint and credentials. The default RustFS region is `us-east-1`. In addition
to the R2 checks, RustFS checks bucket versioning, versioned puts, listing
versions, reading by version, restoring an object by removing its delete marker,
and governance retention. The suite enables versioning and object lock on its
temporary bucket. A supplied RustFS bucket needs both enabled in advance.

Both profiles use path-style requests by default. Set
`S3_CONFORMANCE_PATH_STYLE=false` for virtual-hosted style. The suite prints
one `PASS` or `FAIL` line per operation, redacts credentials and exits non-zero
if any operation fails. Cleanup failures produce a `WARN` line naming what
remains. RustFS cleanup requires permission to bypass governance retention. The
test lock expires after one hour.
