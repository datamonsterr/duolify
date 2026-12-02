// Package s3conformance verifies that an S3-compatible store supports every
// operation the product relies on (backup store and player objects) before
// data moves to it. It creates and deletes only its own bucket or prefix.
package s3conformance

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

// Profile selects the checks and bucket setup for a storage backend.
type Profile string

// Supported conformance profiles.
const (
	ProfileR2     Profile = "r2"
	ProfileRustFS Profile = "rustfs"
)

// Config is the target store. An empty Bucket gives the suite its own temporary
// bucket. In a supplied bucket the suite writes under a unique prefix.
type Config struct {
	Endpoint, Region, Bucket, AccessKey, SecretKey string
	PathStyle                                      bool
	Profile                                        Profile
}

// ConfigFromEnv reads S3_CONFORMANCE_* variables.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	cfg := Config{
		Endpoint: getenv("S3_CONFORMANCE_ENDPOINT"), Region: getenv("S3_CONFORMANCE_REGION"), Bucket: getenv("S3_CONFORMANCE_BUCKET"),
		AccessKey: getenv("S3_CONFORMANCE_ACCESS_KEY_ID"), SecretKey: getenv("S3_CONFORMANCE_SECRET_ACCESS_KEY"),
		PathStyle: getenv("S3_CONFORMANCE_PATH_STYLE") != "false",
		Profile:   Profile(getenv("S3_CONFORMANCE_PROFILE")),
	}
	switch cfg.Profile {
	case "":
		cfg.Profile = ProfileR2
	case ProfileR2, ProfileRustFS:
	default:
		return Config{}, errors.New("S3_CONFORMANCE_PROFILE must be r2 or rustfs")
	}
	if cfg.Region == "" {
		cfg.Region = "auto"
		if cfg.Profile == ProfileRustFS {
			cfg.Region = "us-east-1"
		}
	}
	u, err := url.Parse(cfg.Endpoint)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return Config{}, errors.New("S3_CONFORMANCE_ENDPOINT must be an http(s) URL without user info")
	}
	if cfg.AccessKey == "" || cfg.SecretKey == "" {
		return Config{}, errors.New("S3_CONFORMANCE_ACCESS_KEY_ID and S3_CONFORMANCE_SECRET_ACCESS_KEY are required")
	}
	return cfg, nil
}

// Redact removes both credentials from any text before it is printed.
func (c Config) Redact(s string) string {
	for _, secret := range []string{c.SecretKey, c.AccessKey} {
		if secret != "" {
			s = strings.ReplaceAll(s, secret, "[redacted]")
		}
	}
	return s
}

// Client builds an explicit-credential client with the same options as the product.
func (c Config) Client() *s3.Client {
	return s3.New(s3.Options{
		Region: c.Region, BaseEndpoint: aws.String(c.Endpoint), UsePathStyle: c.PathStyle,
		Credentials:                credentials.NewStaticCredentialsProvider(c.AccessKey, c.SecretKey, ""),
		RetryMaxAttempts:           1,
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
	})
}

// Status is the outcome of one operation.
type Status string

const (
	// StatusPass and StatusFail are the only outcomes.
	StatusPass Status = "PASS"
	// StatusFail marks an unsupported or broken operation.
	StatusFail Status = "FAIL"
)

// Result is one operation outcome; Detail names the cause of a failure.
type Result struct {
	Operation string
	Status    Status
	Detail    string
}

func (r Result) String() string {
	if r.Detail == "" {
		return fmt.Sprintf("%s  %s", r.Status, r.Operation)
	}
	return fmt.Sprintf("%s  %s: %s", r.Status, r.Operation, r.Detail)
}

// Env is what an operation runs against.
type Env struct {
	Client *s3.Client
	Bucket string
	Prefix string
}

// Operation is one conformance check. Calls lists the SDK methods it exercises
// so a test can prove every S3 call used by the product is covered.
type Operation struct {
	Name  string
	Calls []string
	Run   func(context.Context, Env) error
}

// ExemptCalls are product S3 calls deliberately outside the suite, with the reason.
var ExemptCalls = map[string]string{
	"CopyObject":      "one-off asset metadata repair via cmd/rewrite-asset-metadata",
	"PutBucketPolicy": "local RustFS IAM provisioning only; hosted stores use their own access-key scoping",
}

// Operations returns the ordered checks for a profile.
func Operations(profile Profile) []Operation {
	common := []Operation{
		{"put", []string{"PutObject"}, checkPut},
		{"list", []string{"PutObject", "ListObjectsV2"}, checkList},
		{"get", []string{"PutObject", "GetObject"}, checkGet},
		{"conditional create (If-None-Match: *)", []string{"PutObject"}, checkConditionalCreate},
		{"plain delete", []string{"PutObject", "DeleteObject", "GetObject"}, checkPlainDelete},
	}
	if profile != ProfileRustFS {
		return common
	}
	return append(common,
		Operation{"bucket versioning", []string{"CreateBucket", "HeadBucket", "PutBucketVersioning", "GetBucketVersioning"}, checkVersioning},
		Operation{"versioned put", []string{"PutObject", "HeadObject"}, checkVersionedPut},
		Operation{"list versions", []string{"ListObjectVersions", "ListObjectsV2", "ListObjectVersionsPaginator"}, checkListVersions},
		Operation{"get by version", []string{"GetObject"}, checkGetByVersion},
		Operation{"delete-marker restore", []string{"DeleteObject"}, checkDeleteMarkerRestore},
		Operation{"retention lock", []string{"PutObject", "GetObjectRetention", "DeleteObject"}, checkRetentionLock},
	)
}

// Run executes every operation and always cleans up what it created. The second
// result lists redacted warnings for anything cleanup could not remove; they
// are not conformance failures.
func Run(ctx context.Context, cfg Config) (results []Result, warnings []string) {
	client := cfg.Client()
	ops := Operations(cfg.Profile)
	env := Env{Client: client, Bucket: cfg.Bucket, Prefix: "s3-conformance/" + randomID() + "/"}
	ownBucket := cfg.Bucket == ""
	if ownBucket {
		env.Bucket = "s3conf-" + randomID()
		env.Prefix = ""
		if err := createOwnBucket(ctx, client, env.Bucket, cfg.Profile); err != nil {
			return failAll(cfg, ops, "create test bucket: "+err.Error()), nil
		}
	} else if _, err := client.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String(env.Bucket)}); err != nil {
		return failAll(cfg, ops, "bucket not reachable: "+err.Error()), nil
	}
	defer func() {
		for _, w := range cleanup(context.Background(), client, env.Bucket, env.Prefix, ownBucket, cfg.Profile) {
			warnings = append(warnings, cfg.Redact(w))
		}
	}()

	for _, op := range ops {
		r := Result{Operation: op.Name, Status: StatusPass}
		if err := op.Run(ctx, env); err != nil {
			r.Status, r.Detail = StatusFail, cfg.Redact(err.Error())
		}
		results = append(results, r)
	}
	return results, nil
}

func failAll(cfg Config, ops []Operation, detail string) []Result {
	var out []Result
	for _, op := range ops {
		out = append(out, Result{op.Name, StatusFail, cfg.Redact(detail)})
	}
	return out
}

// createOwnBucket requests object lock on RustFS so it can exercise retention.
func createOwnBucket(ctx context.Context, c *s3.Client, bucket string, profile Profile) error {
	in := &s3.CreateBucketInput{Bucket: aws.String(bucket)}
	if profile != ProfileRustFS {
		_, err := c.CreateBucket(ctx, in)
		return err
	}
	in.ObjectLockEnabledForBucket = aws.Bool(true)
	if _, err := c.CreateBucket(ctx, in); err != nil {
		// A plain bucket still lets the retention check report its own failure.
		in.ObjectLockEnabledForBucket = nil
		if _, err := c.CreateBucket(ctx, in); err != nil {
			return err
		}
	}
	// Failure here surfaces as the "bucket versioning" check failing.
	_, _ = c.PutBucketVersioning(ctx, &s3.PutBucketVersioningInput{Bucket: aws.String(bucket), VersioningConfiguration: &types.VersioningConfiguration{Status: types.BucketVersioningStatusEnabled}})
	return nil
}

// cleanupAPI is the part of the S3 client cleanup uses; tests inject a failing one.
type cleanupAPI interface {
	s3.ListObjectVersionsAPIClient
	s3.ListObjectsV2APIClient
	DeleteObject(context.Context, *s3.DeleteObjectInput, ...func(*s3.Options)) (*s3.DeleteObjectOutput, error)
	DeleteBucket(context.Context, *s3.DeleteBucketInput, ...func(*s3.Options)) (*s3.DeleteBucketOutput, error)
}

// cleanup removes objects under the test prefix and any bucket the suite created.
// On RustFS it also removes versions and delete markers.
func cleanup(ctx context.Context, api cleanupAPI, bucket, prefix string, ownBucket bool, profile Profile) []string {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	var left []string
	var firstErr error
	fail := func(what string, err error) {
		left = append(left, what)
		if firstErr == nil {
			firstErr = err
		}
	}
	del := func(key, version *string, bypass bool) {
		if !strings.HasPrefix(aws.ToString(key), prefix) {
			return
		}
		in := &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: key, VersionId: version}
		if bypass {
			in.BypassGovernanceRetention = aws.Bool(true)
		}
		if _, err := api.DeleteObject(ctx, in); err != nil {
			what := "key " + aws.ToString(key)
			if version != nil {
				what += " (version " + aws.ToString(version) + ")"
			}
			fail(what, err)
		}
	}
	if profile == ProfileRustFS {
		pages := s3.NewListObjectVersionsPaginator(api, &s3.ListObjectVersionsInput{Bucket: aws.String(bucket), Prefix: aws.String(prefix)})
		for pages.HasMorePages() {
			page, err := pages.NextPage(ctx)
			if err != nil {
				fail("unlisted versions under prefix "+prefix, err)
				break
			}
			for _, v := range page.Versions {
				del(v.Key, v.VersionId, true)
			}
			for _, m := range page.DeleteMarkers {
				del(m.Key, m.VersionId, true)
			}
		}
	}
	if out, err := api.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String(prefix)}); err != nil {
		fail("unlisted objects under prefix "+prefix, err)
	} else {
		for _, o := range out.Contents {
			del(o.Key, nil, false)
		}
	}
	if ownBucket {
		if _, err := api.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(bucket)}); err != nil {
			fail("bucket "+bucket, err)
		}
	}
	if len(left) == 0 {
		return nil
	}
	return []string{fmt.Sprintf("cleanup left behind %s; first error: %v", strings.Join(left, ", "), firstErr)}
}

func randomID() string {
	return strings.ToLower(rand.Text())
}

func put(ctx context.Context, e Env, key, body string) (*s3.PutObjectOutput, error) {
	return e.Client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), Body: strings.NewReader(body), ContentLength: aws.Int64(int64(len(body)))})
}

func read(ctx context.Context, e Env, key string, version *string) (string, error) {
	out, err := e.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), VersionId: version})
	if err != nil {
		return "", err
	}
	defer func() { _ = out.Body.Close() }()
	raw, err := io.ReadAll(out.Body)
	return string(bytes.TrimSpace(raw)), err
}

func checkPut(ctx context.Context, e Env) error {
	_, err := put(ctx, e, e.Prefix+"put", "written")
	return err
}

func checkList(ctx context.Context, e Env) error {
	key := e.Prefix + "list"
	if _, err := put(ctx, e, key, "listed"); err != nil {
		return fmt.Errorf("put object to list: %w", err)
	}
	out, err := e.Client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(e.Bucket), Prefix: aws.String(key)})
	if err != nil {
		return err
	}
	for _, obj := range out.Contents {
		if aws.ToString(obj.Key) == key {
			return nil
		}
	}
	return errors.New("list did not return the test object")
}

func checkGet(ctx context.Context, e Env) error {
	key := e.Prefix + "get"
	const body = "read back"
	if _, err := put(ctx, e, key, body); err != nil {
		return fmt.Errorf("put object to read: %w", err)
	}
	got, err := read(ctx, e, key, nil)
	if err != nil {
		return err
	}
	if got != body {
		return fmt.Errorf("get returned %q, want %q", got, body)
	}
	return nil
}

func checkPlainDelete(ctx context.Context, e Env) error {
	key := e.Prefix + "delete"
	if _, err := put(ctx, e, key, "deleted"); err != nil {
		return fmt.Errorf("put object to delete: %w", err)
	}
	if _, err := e.Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key)}); err != nil {
		return err
	}
	if _, err := read(ctx, e, key, nil); apiCode(err) != "NoSuchKey" {
		return fmt.Errorf("read after delete should be NoSuchKey, got %v", err)
	}
	return nil
}

func checkVersioning(ctx context.Context, e Env) error {
	out, err := e.Client.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(e.Bucket)})
	if err != nil {
		return fmt.Errorf("get bucket versioning: %w", err)
	}
	if out.Status != types.BucketVersioningStatusEnabled {
		return fmt.Errorf("bucket versioning is %q, want Enabled", out.Status)
	}
	return nil
}

// twoVersions writes two versions of a fresh key and returns both IDs.
func twoVersions(ctx context.Context, e Env, name string) (key string, v1, v2 string, err error) {
	key = e.Prefix + name
	first, err := put(ctx, e, key, "one")
	if err != nil {
		return key, "", "", err
	}
	second, err := put(ctx, e, key, "two")
	if err != nil {
		return key, "", "", err
	}
	v1, v2 = aws.ToString(first.VersionId), aws.ToString(second.VersionId)
	if v1 == "" || v2 == "" {
		return key, v1, v2, errors.New("put returned no version ID (store ignores versioning)")
	}
	if v1 == v2 {
		return key, v1, v2, errors.New("two puts returned the same version ID")
	}
	return key, v1, v2, nil
}

func checkVersionedPut(ctx context.Context, e Env) error {
	key, v1, _, err := twoVersions(ctx, e, "versioned-put")
	if err != nil {
		return err
	}
	head, err := e.Client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), VersionId: aws.String(v1)})
	if err != nil {
		return fmt.Errorf("head by version: %w", err)
	}
	if aws.ToString(head.VersionId) != v1 {
		return errors.New("head by version returned a different version")
	}
	return nil
}

func checkListVersions(ctx context.Context, e Env) error {
	key, v1, v2, err := twoVersions(ctx, e, "list-versions")
	if err != nil {
		return err
	}
	out, err := e.Client.ListObjectVersions(ctx, &s3.ListObjectVersionsInput{Bucket: aws.String(e.Bucket), Prefix: aws.String(key)})
	if err != nil {
		return fmt.Errorf("list versions: %w", err)
	}
	seen := map[string]bool{}
	latest := ""
	for _, v := range out.Versions {
		if aws.ToString(v.Key) == key {
			seen[aws.ToString(v.VersionId)] = true
			if aws.ToBool(v.IsLatest) {
				latest = aws.ToString(v.VersionId)
			}
		}
	}
	if !seen[v1] || !seen[v2] || latest != v2 {
		return fmt.Errorf("list versions did not return both versions with the newest flagged latest (seen %d)", len(seen))
	}
	cur, err := e.Client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(e.Bucket), Prefix: aws.String(key)})
	if err != nil || len(cur.Contents) != 1 {
		return fmt.Errorf("list current objects: %v", err)
	}
	return nil
}

func checkGetByVersion(ctx context.Context, e Env) error {
	key, v1, _, err := twoVersions(ctx, e, "get-by-version")
	if err != nil {
		return err
	}
	if got, err := read(ctx, e, key, aws.String(v1)); err != nil || got != "one" {
		return fmt.Errorf("get by version returned %q (%v), want the first body", got, err)
	}
	if got, err := read(ctx, e, key, nil); err != nil || got != "two" {
		return fmt.Errorf("get current returned %q (%v), want the second body", got, err)
	}
	return nil
}

func apiCode(err error) string {
	var api smithy.APIError
	if errors.As(err, &api) {
		return api.ErrorCode()
	}
	return ""
}

func checkDeleteMarkerRestore(ctx context.Context, e Env) error {
	key, _, _, err := twoVersions(ctx, e, "delete-marker")
	if err != nil {
		return err
	}
	del, err := e.Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key)})
	if err != nil {
		return fmt.Errorf("delete: %w", err)
	}
	marker := aws.ToString(del.VersionId)
	if !aws.ToBool(del.DeleteMarker) || marker == "" {
		return errors.New("delete did not create a delete marker")
	}
	if _, err := read(ctx, e, key, nil); apiCode(err) != "NoSuchKey" {
		return fmt.Errorf("read after delete should be NoSuchKey, got %v", err)
	}
	if _, err := e.Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), VersionId: aws.String(marker)}); err != nil {
		return fmt.Errorf("delete the marker by version: %w", err)
	}
	if got, err := read(ctx, e, key, nil); err != nil || got != "two" {
		return fmt.Errorf("read after marker removal returned %q (%v), want the restored body", got, err)
	}
	return nil
}

func checkConditionalCreate(ctx context.Context, e Env) error {
	key := e.Prefix + "if-none-match"
	in := func() *s3.PutObjectInput {
		return &s3.PutObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), Body: strings.NewReader("x"), ContentLength: aws.Int64(1), IfNoneMatch: aws.String("*")}
	}
	if _, err := e.Client.PutObject(ctx, in()); err != nil {
		return fmt.Errorf("conditional create of a new key: %w", err)
	}
	_, err := e.Client.PutObject(ctx, in())
	var status interface{ HTTPStatusCode() int }
	if err == nil {
		return errors.New("second conditional create overwrote the key; want HTTP 412")
	}
	if !errors.As(err, &status) || status.HTTPStatusCode() != http.StatusPreconditionFailed {
		return fmt.Errorf("second conditional create returned %v, want HTTP 412", err)
	}
	return nil
}

// checkRetentionLock writes a governance-locked object on the deletion-ledger
// prefix and requires that deleting that version is refused.
func checkRetentionLock(ctx context.Context, e Env) error {
	key := e.Prefix + "account-deletions/v1/retention"
	out, err := e.Client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(e.Bucket), Key: aws.String(key), Body: strings.NewReader("ledger"), ContentLength: aws.Int64(6),
		ObjectLockMode: types.ObjectLockModeGovernance, ObjectLockRetainUntilDate: aws.Time(time.Now().Add(time.Hour)),
	})
	if err != nil {
		return fmt.Errorf("put with object lock (bucket must be created with object lock enabled): %w", err)
	}
	ret, err := e.Client.GetObjectRetention(ctx, &s3.GetObjectRetentionInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), VersionId: out.VersionId})
	if err != nil || ret.Retention == nil || ret.Retention.Mode != types.ObjectLockRetentionModeGovernance {
		return fmt.Errorf("object retention not stored: %v", err)
	}
	if _, err := e.Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.Bucket), Key: aws.String(key), VersionId: out.VersionId}); err == nil {
		return errors.New("deleting a locked version succeeded; retention is not enforced")
	}
	return nil
}
