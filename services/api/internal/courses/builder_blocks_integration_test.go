//go:build integration

package courses_test

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"

	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	backend "github.com/datamonsterr/duolify/services/api/internal/engine"
	"google.golang.org/grpc"
)

type builderTransportEngine struct {
	pb.UnimplementedEngineServiceServer
	turn *pb.BuilderTurn
}

func (s builderTransportEngine) CourseBriefChat(_ context.Context, _ *pb.CourseBriefChatRequest) (*pb.CourseBriefChatResponse, error) {
	return &pb.CourseBriefChatResponse{BuilderTurn: s.turn}, nil
}

// No persistence in CB03: this exercises the real gRPC client and both wire adapters.
func TestBuilderBlockTransport(t *testing.T) {
	raw, err := os.ReadFile("testdata/builder_turns.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []json.RawMessage
	if err = json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range fixtures {
		turn, err := courses.DecodeBuilderTurn(fixture)
		if err != nil {
			t.Fatal(err)
		}
		wire, err := courses.BuilderTurnToProto(turn)
		if err != nil {
			t.Fatal(err)
		}
		listener, err := new(net.ListenConfig).Listen(t.Context(), "tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		server := grpc.NewServer()
		pb.RegisterEngineServiceServer(server, builderTransportEngine{turn: wire})
		go func() { _ = server.Serve(listener) }()
		client, err := backend.New("http://"+listener.Addr().String(), time.Second)
		if err != nil {
			server.Stop()
			t.Fatal(err)
		}
		response, err := client.CourseBriefChat(t.Context(), &pb.CourseBriefChatRequest{Skipped: true, BuilderContext: &pb.BuilderContext{SessionId: wire.SessionId, SessionRevision: wire.SessionRevision, TurnId: wire.TurnId, CheckpointId: "cp-purpose"}})
		if err != nil {
			server.Stop()
			_ = client.Close()
			t.Fatal(err)
		}
		got, err := courses.BuilderTurnFromProto(response.BuilderTurn)
		server.Stop()
		_ = client.Close()
		if err != nil {
			t.Fatal(err)
		}
		encoded, err := json.Marshal(got)
		if err != nil {
			t.Fatal(err)
		}
		var before, after any
		_ = json.Unmarshal(fixture, &before)
		_ = json.Unmarshal(encoded, &after)
		if !jsonEqual(before, after) {
			t.Fatalf("transport changed payload: %s", encoded)
		}
	}
}
func jsonEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}
