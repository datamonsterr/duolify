package backupadmin

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/datamonsterr/duolify/services/api/internal/backup"
)

const rustFSAdminPath = "/rustfs/admin/v3"

var rustFSHTTPClient = &http.Client{
	// Requests carry a user secret in the JSON body. Keep it on the configured endpoint.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type rustFSAdmin struct {
	endpoint    url.URL
	region      string
	credentials aws.Credentials
	signer      *v4.Signer
}

func newRustFSAdmin(root backup.S3Options) (*rustFSAdmin, error) {
	endpoint, err := url.Parse(root.Endpoint)
	if err != nil || endpoint.Hostname() == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") || endpoint.User != nil {
		return nil, errors.New("invalid local storage endpoint")
	}
	return &rustFSAdmin{
		endpoint:    url.URL{Scheme: endpoint.Scheme, Host: endpoint.Host},
		region:      root.Region,
		credentials: aws.Credentials{AccessKeyID: root.AccessKey, SecretAccessKey: root.SecretKey},
		signer:      v4.NewSigner(),
	}, nil
}

func (a *rustFSAdmin) provision(ctx context.Context, policyName, key, secret string, statements []any) error {
	// RustFS's native admin routes take JSON, including the add-user body.
	user := struct {
		SecretKey string `json:"secretKey"`
		Status    string `json:"status"`
	}{SecretKey: secret, Status: "enabled"}
	if err := a.send(ctx, http.MethodPut, "/add-user", url.Values{"accessKey": {key}}, user, nil); err != nil {
		return err
	}
	policy := map[string]any{"Version": "2012-10-17", "Statement": statements}
	if err := a.send(ctx, http.MethodPut, "/add-canned-policy", url.Values{"name": {policyName}}, policy, nil); err != nil {
		return err
	}
	// Attaching adds the policy to the user's current set of policies.
	binding := struct {
		Policies []string `json:"policies"`
		User     string   `json:"user"`
	}{Policies: []string{policyName}, User: key}
	return a.send(ctx, http.MethodPost, "/idp/builtin/policy/attach", nil, binding, &struct{}{})
}

func (a *rustFSAdmin) send(ctx context.Context, method, path string, query url.Values, payload, result any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	endpoint := a.endpoint
	endpoint.Path = rustFSAdminPath + path
	endpoint.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return err
	}
	hash := sha256.Sum256(body)
	payloadHash := hex.EncodeToString(hash[:])
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	if err := a.signer.SignHTTP(ctx, a.credentials, req, payloadHash, "s3", a.region, time.Now()); err != nil {
		return err
	}
	resp, err := rustFSHTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 100<<10))
	if err != nil {
		return fmt.Errorf("RustFS admin %s (%s): %w", path, resp.Status, err)
	}
	if resp.StatusCode == http.StatusOK {
		if result != nil {
			return json.Unmarshal(data, result)
		}
		return nil
	}
	if result != nil && (resp.StatusCode == http.StatusCreated || resp.StatusCode == http.StatusNoContent) {
		return nil
	}
	var failure struct{ Code, Message string }
	if err := json.Unmarshal(data, &failure); err != nil {
		_ = xml.Unmarshal(data, &failure)
	}
	if failure.Code != "" || failure.Message != "" {
		return fmt.Errorf("RustFS admin %s (%s): %s %s", path, resp.Status, failure.Code, failure.Message)
	}
	return fmt.Errorf("RustFS admin %s: %s", path, resp.Status)
}
