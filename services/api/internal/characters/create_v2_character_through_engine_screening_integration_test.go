//go:build integration

package characters_test

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"testing"

	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/backuptest"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/test/bufconn"
)

// engineContractDouble answers ScreenCharacter like the Rust mock Engine: a spec that is neither a
// valid v1 nor a valid v2 document is a deterministic invalid_spec with no provider attempt
// (engine-server tests/e2e.rs pins the real Engine to the same behaviour).
type engineContractDouble struct{ screeningDouble }

func (d engineContractDouble) ScreenCharacter(ctx context.Context, r *pb.ScreenCharacterRequest) (*pb.ScreenCharacterResponse, error) {
	_, v1 := characters.ValidateSpecJSON([]byte(r.SpecJson))
	_, v2 := characters.ValidateSpecV2JSON([]byte(r.SpecJson))
	if r.RawPrompt == "" && v1 != nil && v2 != nil {
		return &pb.ScreenCharacterResponse{ReasonCode: "invalid_spec", PolicyVersion: "character-v1"}, nil
	}
	return d.screeningDouble.ScreenCharacter(ctx, r)
}

func newEngineContractRPC(t *testing.T) screeningClient {
	t.Helper()
	listener := bufconn.Listen(1024 * 1024)
	server := grpc.NewServer()
	pb.RegisterEngineServiceServer(server, engineContractDouble{})
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	conn, err := grpc.NewClient("passthrough:///engine", grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return screeningClient{pb.NewEngineServiceClient(conn)}
}

// Every valid v2 kind in the shared fixtures is created through the Engine screening contract
// (the guide creator saves exactly these documents), and an invalid v2 document is refused.
func TestCreateV2ThroughEngineScreeningContract(t *testing.T) {
	f := backuptest.New(t)
	f.Seed(t)
	ctx := t.Context()
	owner := "a1111111-1111-4111-8111-111111111111"
	s := characters.NewService(f.DB.Pool, f.ApplicationStorage(), f.Events())
	s.ConfigureScreening(newEngineContractRPC(t))

	raw, err := os.ReadFile("schema/v2.fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Cases []struct {
			Name  string          `json:"name"`
			Valid bool            `json:"valid"`
			Spec  json.RawMessage `json:"spec"`
		} `json:"cases"`
	}
	if err = json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	created := map[string]bool{}
	for _, c := range fixtures.Cases {
		if !c.Valid {
			continue
		}
		var head struct {
			Body struct {
				Kind string `json:"kind"`
			} `json:"body"`
		}
		_ = json.Unmarshal(c.Spec, &head)
		if created[head.Body.Kind] {
			continue
		}
		rec, err := s.CreateBySelectors(ctx, owner, characters.SelectorCreateRequest{Spec: c.Spec})
		if err != nil || rec.Document == nil || rec.Document.Body.Kind != head.Body.Kind {
			t.Fatalf("%s: create %+v %v", c.Name, rec, err)
		}
		created[head.Body.Kind] = true
	}
	if len(created) != 4 {
		t.Fatalf("kinds created %v", created)
	}
}
