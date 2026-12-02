package s3conformance

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// fakeStore holds one locked version; every delete fails like a key without bypass rights.
type fakeStore struct{ deleteBucketCalls int }

func (fakeStore) ListObjectVersions(context.Context, *s3.ListObjectVersionsInput, ...func(*s3.Options)) (*s3.ListObjectVersionsOutput, error) {
	return &s3.ListObjectVersionsOutput{Versions: []types.ObjectVersion{{Key: aws.String("locked"), VersionId: aws.String("v1")}}}, nil
}

func (fakeStore) ListObjectsV2(context.Context, *s3.ListObjectsV2Input, ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	return &s3.ListObjectsV2Output{}, nil
}

func (fakeStore) DeleteObject(context.Context, *s3.DeleteObjectInput, ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	return nil, errors.New("AccessDenied: bypass not allowed secret-key")
}

func (f *fakeStore) DeleteBucket(context.Context, *s3.DeleteBucketInput, ...func(*s3.Options)) (*s3.DeleteBucketOutput, error) {
	f.deleteBucketCalls++
	return nil, errors.New("BucketNotEmpty")
}

func TestCleanupReportsLeftovers(t *testing.T) {
	warnings := cleanup(context.Background(), &fakeStore{}, "bkt", "", true, ProfileRustFS)
	if len(warnings) != 1 {
		t.Fatalf("want 1 warning, got %v", warnings)
	}
	for _, want := range []string{"bkt", "locked", "v1", "AccessDenied"} {
		if !strings.Contains(warnings[0], want) {
			t.Errorf("warning %q lacks %q", warnings[0], want)
		}
	}
}

func TestS3CleanupR2OnlyDeletesObjectsUnderItsPrefix(t *testing.T) {
	store := &r2Store{t: t}
	if w := cleanup(context.Background(), store, "bkt", "p/", false, ProfileR2); len(w) != 0 {
		t.Fatalf("unexpected warnings %v", w)
	}
	if store.deletes != 1 {
		t.Errorf("deleted %d objects, want 1", store.deletes)
	}
}

type r2Store struct {
	t       *testing.T
	deletes int
}

func (s *r2Store) ListObjectVersions(context.Context, *s3.ListObjectVersionsInput, ...func(*s3.Options)) (*s3.ListObjectVersionsOutput, error) {
	s.t.Error("R2 cleanup listed object versions")
	return nil, errors.New("unsupported")
}

func (s *r2Store) ListObjectsV2(_ context.Context, in *s3.ListObjectsV2Input, _ ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	if aws.ToString(in.Prefix) != "p/" {
		s.t.Errorf("cleanup list prefix = %q, want p/", aws.ToString(in.Prefix))
	}
	return &s3.ListObjectsV2Output{Contents: []types.Object{{Key: aws.String("p/test")}, {Key: aws.String("p-neighbor/test")}}}, nil
}

func (s *r2Store) DeleteObject(_ context.Context, in *s3.DeleteObjectInput, _ ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	s.deletes++
	if aws.ToString(in.Key) != "p/test" || in.VersionId != nil || in.BypassGovernanceRetention != nil {
		s.t.Errorf("unexpected R2 cleanup delete: %+v", in)
	}
	return &s3.DeleteObjectOutput{}, nil
}

func (s *r2Store) DeleteBucket(context.Context, *s3.DeleteBucketInput, ...func(*s3.Options)) (*s3.DeleteBucketOutput, error) {
	s.t.Error("R2 cleanup deleted a supplied bucket")
	return nil, errors.New("unexpected bucket delete")
}
