package s3conformance

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"
)

var (
	clientCall = regexp.MustCompile(`\.Client\.([A-Z]\w+)\(`)
	paginator  = regexp.MustCompile(`s3\.New(\w+)Paginator\(`)
)

// observedS3Calls scans non-test product code that talks to S3.
func observedS3Calls(t *testing.T) map[string][]string {
	t.Helper()
	found := map[string][]string{}
	for _, dir := range []string{"backup", "backupadmin", "player", "characters", "telemetry"} {
		files, err := filepath.Glob(filepath.Join("..", dir, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			raw, err := os.ReadFile(file) //nolint:gosec // fixed in-repo glob
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range clientCall.FindAllStringSubmatch(string(raw), -1) {
				found[m[1]] = append(found[m[1]], file)
			}
			for _, m := range paginator.FindAllStringSubmatch(string(raw), -1) {
				found[m[1]] = append(found[m[1]], file)
			}
		}
	}
	return found
}

// A newly used S3 call without conformance coverage (or a written exemption) fails here.
func TestEveryProductS3CallHasConformanceCoverage(t *testing.T) {
	covered := map[string]bool{}
	for _, op := range Operations(ProfileRustFS) {
		for _, call := range op.Calls {
			covered[call] = true
		}
	}
	observed := observedS3Calls(t)
	if len(observed) < 5 {
		t.Fatalf("scan found too few S3 calls (%v); the scanner is broken", observed)
	}
	var missing []string
	for call, files := range observed {
		if _, exempt := ExemptCalls[call]; !covered[call] && !exempt {
			missing = append(missing, call+" in "+strings.Join(files, ","))
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Fatalf("S3 calls without conformance coverage: %v", missing)
	}
	for call, reason := range ExemptCalls {
		if reason == "" || covered[call] {
			t.Errorf("exemption %s needs a reason and must not also be covered", call)
		}
	}
}

func TestS3OperationsByProfile(t *testing.T) {
	for profile, want := range map[Profile][]string{
		ProfileR2:     {"put", "list", "get", "conditional create (If-None-Match: *)", "plain delete"},
		ProfileRustFS: {"put", "list", "get", "conditional create (If-None-Match: *)", "plain delete", "bucket versioning", "versioned put", "list versions", "get by version", "delete-marker restore", "retention lock"},
	} {
		t.Run(string(profile), func(t *testing.T) {
			var names []string
			for _, op := range Operations(profile) {
				names = append(names, op.Name)
				if op.Run == nil || len(op.Calls) == 0 {
					t.Errorf("operation %q has no run function or calls", op.Name)
				}
			}
			if !slices.Equal(names, want) {
				t.Errorf("operations %q, want %q", names, want)
			}
		})
	}
}

func TestRedactorHidesCredentialsEverywhere(t *testing.T) {
	cfg := Config{AccessKey: "AKIAEXAMPLEKEY", SecretKey: "s3cr3t/value+x"}
	out := cfg.Redact("denied for AKIAEXAMPLEKEY with s3cr3t/value+x; again s3cr3t/value+x")
	if strings.Contains(out, cfg.AccessKey) || strings.Contains(out, cfg.SecretKey) || !strings.Contains(out, "[redacted]") {
		t.Fatalf("credentials leaked: %q", out)
	}
	if (Config{}).Redact("plain") != "plain" {
		t.Fatal("empty credentials must not rewrite output")
	}
}

func TestS3R2TemporaryBucketOmitsObjectLock(t *testing.T) {
	cfg := Config{Profile: ProfileR2, Region: "auto", PathStyle: true, AccessKey: "test-key", SecretKey: "test-secret"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || !strings.HasPrefix(r.URL.Path, "/s3conf-") ||
			r.Header.Get("X-Amz-Bucket-Object-Lock-Enabled") != "" || r.URL.RawQuery != "" {
			t.Errorf("unexpected bucket request: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte("<Error><Code>AccessDenied</Code><Message>test-key test-secret</Message></Error>"))
	}))
	defer server.Close()
	cfg.Endpoint = server.URL

	results, _ := Run(t.Context(), cfg)
	if len(results) != 5 || results[0].Operation != "put" || results[0].Status != StatusFail {
		t.Fatalf("unexpected R2 results: %v", results)
	}
	for _, r := range results {
		if !strings.Contains(r.Detail, "AccessDenied") || !strings.Contains(r.Detail, "[redacted]") ||
			strings.Contains(r.Detail, cfg.AccessKey) || strings.Contains(r.Detail, cfg.SecretKey) {
			t.Errorf("expected a redacted setup error, got %q", r.Detail)
		}
	}
}

func TestConfigFromEnvRequiresEndpointAndCredentials(t *testing.T) {
	env := map[string]string{"S3_CONFORMANCE_ACCESS_KEY_ID": "test-key", "S3_CONFORMANCE_SECRET_ACCESS_KEY": "test-secret"}
	getenv := func(k string) string { return env[k] }
	if _, err := ConfigFromEnv(getenv); err == nil {
		t.Fatal("expected an error without an endpoint")
	}
	env["S3_CONFORMANCE_ENDPOINT"] = "https://account.r2.cloudflarestorage.com"
	delete(env, "S3_CONFORMANCE_SECRET_ACCESS_KEY")
	if _, err := ConfigFromEnv(getenv); err == nil {
		t.Fatal("expected an error without credentials")
	}
}

func TestConfigFromEnvSelectsProfile(t *testing.T) {
	for _, tc := range []struct {
		name, profile, region, pathStyle string
		wantProfile                      Profile
		wantRegion                       string
		wantPathStyle                    bool
	}{
		{name: "hosted endpoint defaults to R2", wantProfile: ProfileR2, wantRegion: "auto", wantPathStyle: true},
		{name: "explicit R2", profile: "r2", wantProfile: ProfileR2, wantRegion: "auto", wantPathStyle: true},
		{name: "explicit RustFS", profile: "rustfs", wantProfile: ProfileRustFS, wantRegion: "us-east-1", wantPathStyle: true},
		{name: "overrides", profile: "rustfs", region: "custom", pathStyle: "false", wantProfile: ProfileRustFS, wantRegion: "custom"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := map[string]string{
				"S3_CONFORMANCE_ENDPOINT":          "https://storage.example.com",
				"S3_CONFORMANCE_ACCESS_KEY_ID":     "test-key",
				"S3_CONFORMANCE_SECRET_ACCESS_KEY": "test-secret",
				"S3_CONFORMANCE_PROFILE":           tc.profile,
				"S3_CONFORMANCE_REGION":            tc.region,
				"S3_CONFORMANCE_PATH_STYLE":        tc.pathStyle,
			}
			cfg, err := ConfigFromEnv(func(k string) string { return env[k] })
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Profile != tc.wantProfile || cfg.Region != tc.wantRegion || cfg.PathStyle != tc.wantPathStyle {
				t.Errorf("profile %q, region %q, path style %t; want %q, %q, %t", cfg.Profile, cfg.Region, cfg.PathStyle, tc.wantProfile, tc.wantRegion, tc.wantPathStyle)
			}
		})
	}
}

func TestConfigFromEnvRejectsUnknownProfile(t *testing.T) {
	env := map[string]string{
		"S3_CONFORMANCE_ENDPOINT":          "https://storage.example.com",
		"S3_CONFORMANCE_ACCESS_KEY_ID":     "test-key",
		"S3_CONFORMANCE_SECRET_ACCESS_KEY": "test-secret",
		"S3_CONFORMANCE_PROFILE":           "typo",
	}
	if _, err := ConfigFromEnv(func(k string) string { return env[k] }); err == nil || !strings.Contains(err.Error(), "S3_CONFORMANCE_PROFILE") {
		t.Fatalf("expected profile configuration error, got %v", err)
	}
}
