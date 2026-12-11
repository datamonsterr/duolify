package engine

import (
	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"testing"
)

func TestBuilderTransportRejectsUnknownPayload(t *testing.T) {
	turn := &pb.BuilderTurn{SchemaVersion: 1, Blocks: []*pb.BuilderBlock{{Type: "text.rich", PayloadVersion: 1, Payload: &pb.BuilderBlock_TextRich{TextRich: &pb.BuilderTextRich{Markdown: "Hello"}}}}}
	if err := ValidateBuilderTransport(turn); err != nil {
		t.Fatal(err)
	}
	turn.Blocks[0].Type = "alignment.example"
	if ValidateBuilderTransport(turn) == nil {
		t.Fatal("unknown discriminant accepted")
	}
	turn.Blocks[0].Type = "text.rich"
	turn.Blocks[0].GetTextRich().ProtoReflect().SetUnknown([]byte{0x98, 0x06, 1})
	if ValidateBuilderTransport(turn) == nil {
		t.Fatal("unknown wire fields accepted")
	}
	turn.Blocks[0].GetTextRich().ProtoReflect().SetUnknown(nil)
	turn.Blocks[0].Actions = []*pb.BuilderAction{{Kind: "spend"}}
	if ValidateBuilderTransport(turn) == nil {
		t.Fatal("unknown action accepted")
	}
}
