package backupadmin_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/backup"
	"github.com/datamonsterr/duolify/services/api/internal/backupadmin"
)

func TestProvisionRustFSWriter(t *testing.T) {
	type request struct {
		method, path, query string
		header              http.Header
		body                []byte
	}
	var mu sync.Mutex
	var requests []request
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead && r.URL.Path == "/backups" {
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		requests = append(requests, request{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Clone(), body})
		mu.Unlock()
		if r.Method == http.MethodPost {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"updatedAt":"2026-01-01T00:00:00Z"}`)
		}
	}))
	t.Cleanup(server.Close)

	root := backup.S3Options{Endpoint: server.URL, Region: "us-east-1", Bucket: "backups", ApplicationBucket: "assets", AccessKey: "test-admin", SecretKey: t.Name()}
	const writer = "writer+local"
	const secret = `test-writer-"secret"`
	for range 2 {
		if err := backupadmin.Provision(t.Context(), root, writer, secret); err != nil {
			t.Fatal(err)
		}
	}
	server.Close() // Wait for all handlers before inspecting captured requests.

	want := []struct{ method, path, query, body string }{
		{http.MethodPut, "/rustfs/admin/v3/add-user", "accessKey=writer%2Blocal", `{"secretKey":"test-writer-\"secret\"","status":"enabled"}`},
		{http.MethodPut, "/rustfs/admin/v3/add-canned-policy", "name=duolify-backup-writer", `{
			"Version":"2012-10-17",
			"Statement":[
				{"Effect":"Allow","Action":["s3:ListBucket"],"Resource":["arn:aws:s3:::backups"]},
				{"Effect":"Allow","Action":["s3:PutObject","s3:GetObject"],"Resource":["arn:aws:s3:::backups/*"]},
				{"Effect":"Deny","Action":["s3:DeleteObject","s3:DeleteObjectVersion","s3:DeleteBucket","s3:PutBucketPolicy"],"Resource":["arn:aws:s3:::backups","arn:aws:s3:::backups/*"]},
				{"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::assets/lessons/*"]}
			]
		}`},
		{http.MethodPost, "/rustfs/admin/v3/idp/builtin/policy/attach", "", `{"policies":["duolify-backup-writer"],"user":"writer+local"}`},
	}
	if len(requests) != 2*len(want) {
		t.Fatalf("got %d admin requests, want %d", len(requests), 2*len(want))
	}
	signingHeader := regexp.MustCompile(`^AWS4-HMAC-SHA256 Credential=test-admin/[0-9]{8}/us-east-1/s3/aws4_request, SignedHeaders=[^,]*host[^,]*x-amz-content-sha256[^,]*x-amz-date[^,]*, Signature=[0-9a-f]{64}$`)
	for i, got := range requests {
		expected := want[i%len(want)]
		if got.method != expected.method || got.path != expected.path || got.query != expected.query {
			t.Errorf("request %d: got %s %s?%s, want %s %s?%s", i, got.method, got.path, got.query, expected.method, expected.path, expected.query)
		}
		assertJSON(t, expected.body, got.body)
		if got.header.Get("Content-Type") != "application/json" || got.header.Get("X-Amz-Content-Sha256") != fmt.Sprintf("%x", sha256.Sum256(got.body)) {
			t.Errorf("request %d has unexpected content headers: %v", i, got.header)
		}
		date, err := time.Parse("20060102T150405Z", got.header.Get("X-Amz-Date"))
		auth := got.header.Get("Authorization")
		if err != nil || !signingHeader.MatchString(auth) || !strings.Contains(auth, "/"+date.Format("20060102")+"/") {
			t.Errorf("request %d has unexpected signing headers: %v", i, got.header)
		}
	}
}

func assertJSON(t *testing.T, want string, got []byte) {
	t.Helper()
	var expected, actual any
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(got, &actual); err != nil || !reflect.DeepEqual(expected, actual) {
		t.Errorf("got JSON %s, want %s", got, want)
	}
}

func TestProvisionRustFSStopsOnPolicyError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rustfs/admin/v3/add-user":
			w.WriteHeader(http.StatusOK)
		case "/rustfs/admin/v3/add-canned-policy":
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, "<Error><Code>AccessDenied</Code><Message>cannot create policy</Message></Error>")
		default:
			t.Errorf("unexpected request after policy error: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(server.Close)

	root := backup.S3Options{Endpoint: server.URL, Region: "us-east-1", Bucket: "backups", AccessKey: "test-admin", SecretKey: t.Name()}
	err := backupadmin.ProvisionRestorer(t.Context(), root, "test-restorer", "test-restorer-secret")
	if err == nil || !strings.Contains(err.Error(), "AccessDenied") || !strings.Contains(err.Error(), "cannot create policy") {
		t.Fatalf("got %v, want the store's AccessDenied error and message", err)
	}
}
