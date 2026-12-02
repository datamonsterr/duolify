package courses

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	backend "github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/santhosh-tekuri/jsonschema/v6"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

// MaxBuilderTurnBytes bounds UTF-8 transcript and revision-feedback bytes.
const MaxBuilderTurnBytes = 64 * 1024

// BuilderTurn preserves API-assigned IDs and original versions on every round trip.
// Lifecycle callers supply IDs from their accepted transition; adapters never mint IDs.
type BuilderTurn struct {
	SchemaVersion   uint32         `json:"schema_version"`
	SessionID       string         `json:"session_id"`
	SessionRevision uint32         `json:"session_revision"`
	TurnID          string         `json:"turn_id"`
	Blocks          []BuilderBlock `json:"blocks"`
}

// BuilderBlock carries one discriminated payload and server-authorized actions.
type BuilderBlock struct {
	BlockID        string `json:"block_id"`
	Type           string `json:"type"`
	PayloadVersion uint32 `json:"payload_version"`
	// The discriminant selects a closed schema, and gRPC uses the typed payload oneof.
	Payload map[string]any  `json:"payload"`
	Actions []BuilderAction `json:"actions"`
}

// BuilderAction binds an opaque action ID to a revision and explicit targets.
type BuilderAction struct {
	ActionID                string   `json:"action_id"`
	Kind                    string   `json:"kind"`
	ExpectedSessionRevision uint32   `json:"expected_session_revision"`
	TargetIDs               []string `json:"target_ids"`
}

var errBuilderResponse = errors.New("unsupported or invalid builder response")

//go:embed builder_turn.schema.json
var builderTurnSchema []byte
var compiledBuilderSchema = sync.OnceValues(func() (*jsonschema.Schema, error) {
	schema, err := jsonschema.UnmarshalJSON(bytes.NewReader(builderTurnSchema))
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	if err = compiler.AddResource("urn:duolify:builder-turn", schema); err != nil {
		return nil, err
	}
	return compiler.Compile("urn:duolify:builder-turn")
})

var builderActionKinds = map[string][]string{
	"text.rich": {}, "ask.single": {"answer"}, "ask.multi": {"answer"}, "ask.scale": {"answer"},
	"ask.character": {"select_character", "create_character"}, "ask.receipt": {"edit_checkpoint"},
	"plan": {"confirm_brief", "create_course", "change_details", "retry_plan"}, "progress.live": {"stop_job"},
	"confirm.credits": {"approve_version"}, "preview.lesson": {"open_preview", "select_version", "request_revision", "change_details"},
	"preview.diff": {"open_preview", "select_version", "request_revision"}, "status.error": {"retry_job", "retry_plan", "change_details"},
	"checkpoint": {"edit_checkpoint"},
}

// DecodeBuilderTurn validates bytes before returning anything executable. Unknown versions,
// types or actions fail closed; callers map this fixed error to refresh/update recovery.
func DecodeBuilderTurn(raw []byte) (*BuilderTurn, error) {
	if len(raw) > MaxBuilderTurnBytes || !utf8.Valid(raw) {
		return nil, errBuilderResponse
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, errBuilderResponse
	}
	schema, err := compiledBuilderSchema()
	if err != nil {
		return nil, errBuilderResponse
	}
	if schema.Validate(value) != nil {
		return nil, errBuilderResponse
	}
	var turn BuilderTurn
	if json.Unmarshal(raw, &turn) != nil || !validBuilderRelationships(&turn) {
		return nil, errBuilderResponse
	}
	return &turn, nil
}

// ValidateBuilderTurn checks the complete envelope, payload bounds and relationships.
func ValidateBuilderTurn(turn *BuilderTurn) error {
	raw, err := json.Marshal(turn)
	if err != nil {
		return errBuilderResponse
	}
	_, err = DecodeBuilderTurn(raw)
	return err
}

var unsafeBuilderMarkdown = regexp.MustCompile("[<>]|\\[[^\\]]*\\]\\s*(?:\\(|\\[)|(?m)^\\s*\\[[^\\]]+\\]:|```|[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]")
var builderListItem = regexp.MustCompile(`(?m)^\s*(?:[-+*]|\d+[.)])\s`)

func uniqueBuilderItems(items []any, key string) bool {
	seen := map[string]bool{}
	for _, v := range items {
		var id string
		if key == "" {
			id = v.(string)
		} else {
			id = v.(map[string]any)[key].(string)
		}
		if seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}
func validBuilderPayload(b BuilderBlock) bool {
	p := b.Payload
	switch b.Type {
	case "text.rich":
		text := p["markdown"].(string)
		return !unsafeBuilderMarkdown.MatchString(text) && len(builderListItem.FindAllStringIndex(text, -1)) <= 5
	case "ask.single":
		return uniqueBuilderItems(p["options"].([]any), "id")
	case "ask.multi":
		options := p["options"].([]any)
		selected := p["selected_ids"].([]any)
		if !uniqueBuilderItems(options, "id") || p["min"].(float64) > p["max"].(float64) || p["max"].(float64) > float64(len(options)) || float64(len(selected)) > p["max"].(float64) {
			return false
		}
		for _, id := range selected {
			found := false
			for _, o := range options {
				if o.(map[string]any)["id"] == id {
					found = true
				}
			}
			if !found {
				return false
			}
		}
	case "ask.scale":
		if p["field"] == "days_per_week" {
			v, ok := p["value"].(float64)
			return ok && v >= 1 && v <= 7 && p["min"] == float64(1) && p["max"] == float64(7) && p["step"] == float64(1) && p["choices"] == nil
		}
		allowed := []string{"3", "5", "10"}
		if p["field"] == "duration" {
			allowed = []string{"2w", "1m", "3m", "ongoing"}
		}
		value, ok := p["value"].(string)
		choices, has := p["choices"].([]any)
		if !ok || !has || !uniqueBuilderItems(choices, "") || p["min"] != nil || p["max"] != nil || p["step"] != nil {
			return false
		}
		found := false
		for _, c := range choices {
			if !slices.Contains(allowed, c.(string)) {
				return false
			}
			if c == value {
				found = true
			}
		}
		return found
	case "ask.character":
		refs := p["character_refs"].([]any)
		if !uniqueBuilderItems(refs, "id") {
			return false
		}
		for _, r := range refs {
			if r.(map[string]any)["version"].(float64) == 0 {
				return false
			}
		}
	case "plan":
		return uniqueBuilderItems(p["steps"].([]any), "id") && p["unit_count"].(float64) > 0 && p["lesson_count"].(float64) > 0
	case "progress.live":
		return (p["total_count"] == nil || p["completed_count"].(float64) <= p["total_count"].(float64)) && (p["can_stop"] == true || len(b.Actions) == 0)
	case "confirm.credits":
		_, err := time.Parse(time.RFC3339, p["expires_at"].(string))
		return err == nil && len(b.Actions) == 1 && b.Actions[0].Kind == "approve_version" && b.Actions[0].ActionID == p["approval_action_id"] && slices.Contains(b.Actions[0].TargetIDs, p["quote_id"].(string)) && slices.Contains(b.Actions[0].TargetIDs, p["preview_version_id"].(string))
	case "status.error":
		found := false
		for _, a := range b.Actions {
			if a.Kind == "retry_job" || a.Kind == "retry_plan" {
				if p["retry_action_id"] == nil || a.ActionID != p["retry_action_id"] {
					return false
				}
				found = true
			}
		}
		return found == (p["retry_action_id"] != nil)
	case "checkpoint":
		return p["completed_count"].(float64) <= p["total_count"].(float64)
	}
	return true
}
func validBuilderRelationships(t *BuilderTurn) bool {
	seen := map[string]bool{t.SessionID: true}
	if seen[t.TurnID] {
		return false
	}
	seen[t.TurnID] = true
	interactive := 0
	for _, b := range t.Blocks {
		if seen[b.BlockID] || !validBuilderPayload(b) {
			return false
		}
		seen[b.BlockID] = true
		input := slices.Contains([]string{"ask.single", "ask.multi", "ask.scale", "ask.character", "confirm.credits"}, b.Type)
		for _, a := range b.Actions {
			if seen[a.ActionID] || a.ExpectedSessionRevision != t.SessionRevision || !slices.Contains(builderActionKinds[b.Type], a.Kind) {
				return false
			}
			targetKey := ""
			switch a.Kind {
			case "answer", "edit_checkpoint", "select_character", "create_character":
				targetKey = "checkpoint_id"
			case "stop_job", "retry_job":
				targetKey = "job_id"
			case "open_preview", "select_version", "request_revision":
				targetKey = "version_id"
			}
			if id, ok := b.Payload[targetKey].(string); ok && !slices.Contains(a.TargetIDs, id) {
				return false
			}
			seen[a.ActionID] = true
			input = input || slices.Contains([]string{"answer", "confirm_brief", "create_course", "approve_version", "request_revision"}, a.Kind)
		}
		if input {
			interactive++
			if interactive > 1 {
				return false
			}
		}
	}
	return true
}

// BuilderOwns resolves references against the authenticated session's persisted state.
// A nil resolver refuses authorization. No ownership is inferred from an opaque ID.
type BuilderOwns func(kind, id string) bool

// AuthorizeBuilderTurn additionally verifies every session and artifact reference.
func AuthorizeBuilderTurn(turn *BuilderTurn, owns BuilderOwns) error {
	if owns == nil {
		return errBuilderResponse
	}
	raw, err := json.Marshal(turn)
	if err != nil {
		return errBuilderResponse
	}
	turn, err = DecodeBuilderTurn(raw)
	if err != nil {
		return errBuilderResponse
	}
	if !owns("session_id", turn.SessionID) {
		return errBuilderResponse
	}
	for _, b := range turn.Blocks {
		for _, key := range []string{"checkpoint_id", "outline_ref", "job_id", "quote_id", "preview_version_id", "course_id", "version_id", "base_version_id", "manifest_ref", "group_id", "selected_id"} {
			if id, ok := b.Payload[key].(string); ok && !owns(key, id) {
				return errBuilderResponse
			}
		}
		for _, key := range []string{"checkpoint_ids", "safe_checkpoint_ids"} {
			if ids, ok := b.Payload[key].([]any); ok {
				for _, id := range ids {
					if !owns("checkpoint_id", id.(string)) {
						return errBuilderResponse
					}
				}
			}
		}
		if refs, ok := b.Payload["character_refs"].([]any); ok {
			for _, r := range refs {
				if !owns("character_id", r.(map[string]any)["id"].(string)) {
					return errBuilderResponse
				}
			}
		}
		if changes, ok := b.Payload["changes"].([]any); ok {
			for _, change := range changes {
				for _, id := range change.(map[string]any)["slide_ids"].([]any) {
					if !owns("slide_id", id.(string)) {
						return errBuilderResponse
					}
				}
			}
		}
		for _, a := range b.Actions {
			for _, id := range a.TargetIDs {
				if !owns("action_target", id) {
					return errBuilderResponse
				}
			}
		}
	}
	return nil
}

// BuilderSuggestions accepts content suggestions only, stripping every Engine action.
// API lifecycle code constructs receipts, checkpoints, progress, previews and credit consent.
func BuilderSuggestions(wire *pb.BuilderTurn, owns BuilderOwns) (*BuilderTurn, error) {
	turn, err := BuilderTurnFromProto(wire)
	if err != nil {
		return nil, err
	}
	for i, b := range turn.Blocks {
		if !slices.Contains([]string{"text.rich", "ask.single", "ask.multi", "ask.scale", "ask.character"}, b.Type) {
			return nil, errBuilderResponse
		}
		turn.Blocks[i].Actions = []BuilderAction{}
	}
	if err = AuthorizeBuilderTurn(turn, owns); err != nil {
		return nil, err
	}
	return turn, nil
}

// ValidateBuilderActionRequest binds execution to an exact offered action, including its
// targets and optimistic revision. Input is validated by the owning action handler's schema.
func ValidateBuilderActionRequest(turn *BuilderTurn, request BuilderAction, owns BuilderOwns) error {
	if AuthorizeBuilderTurn(turn, owns) != nil || request.ExpectedSessionRevision != turn.SessionRevision {
		return errBuilderResponse
	}
	for _, b := range turn.Blocks {
		for _, a := range b.Actions {
			if a.ActionID == request.ActionID && a.Kind == request.Kind && a.ExpectedSessionRevision == request.ExpectedSessionRevision && slices.Equal(a.TargetIDs, request.TargetIDs) {
				return nil
			}
		}
	}
	return errBuilderResponse
}

// ValidateBuilderFeedback applies both the transcript-byte and existing input-guard bounds.
func ValidateBuilderFeedback(raw []byte, guardMaxCharacters int) error {
	if guardMaxCharacters < 0 || len(raw) > MaxBuilderTurnBytes || !utf8.Valid(raw) || utf8.RuneCount(raw) > guardMaxCharacters || bytes.ContainsRune(raw, 0) {
		return errBuilderResponse
	}
	return nil
}

// BuilderTurnFromProto flattens the typed gRPC oneof into the public envelope.
func BuilderTurnFromProto(wire *pb.BuilderTurn) (*BuilderTurn, error) {
	if wire == nil || proto.Size(wire) > MaxBuilderTurnBytes || backend.ValidateBuilderTransport(wire) != nil {
		return nil, errBuilderResponse
	}
	raw, err := (protojson.MarshalOptions{UseProtoNames: true, EmitUnpopulated: true}).Marshal(wire)
	if err != nil {
		return nil, errBuilderResponse
	}
	var value map[string]any
	if json.Unmarshal(raw, &value) != nil {
		return nil, errBuilderResponse
	}
	blocks, ok := value["blocks"].([]any)
	if !ok {
		return nil, errBuilderResponse
	}
	for _, item := range blocks {
		b := item.(map[string]any)
		kind, ok := b["type"].(string)
		if !ok {
			return nil, errBuilderResponse
		}
		key := strings.ReplaceAll(kind, ".", "_")
		p, ok := b[key].(map[string]any)
		if !ok {
			return nil, errBuilderResponse
		}
		delete(b, key)
		b["payload"] = p
		switch kind {
		case "ask.scale":
			if v, ok := p["enum_value"]; ok {
				p["value"] = v
				delete(p, "enum_value")
			}
			if v, ok := p["integer_value"]; ok {
				p["value"] = v
				delete(p, "integer_value")
			}
			if a, ok := p["choices"].([]any); ok && len(a) == 0 {
				delete(p, "choices")
			}
			for _, k := range []string{"min", "max", "step"} {
				if p[k] == nil {
					delete(p, k)
				}
			}
		case "ask.character":
			if _, ok := p["selected_id"]; !ok {
				p["selected_id"] = nil
			}
		case "progress.live":
			if _, ok := p["total_count"]; !ok {
				p["total_count"] = nil
			}
		case "status.error":
			for _, k := range []string{"job_id", "retry_action_id", "retry_after_seconds"} {
				if _, ok := p[k]; !ok {
					p[k] = nil
				}
			}
		}
	}
	raw, err = json.Marshal(value)
	if err != nil {
		return nil, errBuilderResponse
	}
	return DecodeBuilderTurn(raw)
}

// BuilderTurnToProto converts only a fully validated canonical envelope.
func BuilderTurnToProto(turn *BuilderTurn) (*pb.BuilderTurn, error) {
	if ValidateBuilderTurn(turn) != nil {
		return nil, errBuilderResponse
	}
	raw, _ := json.Marshal(turn)
	var value map[string]any
	_ = json.Unmarshal(raw, &value)
	for _, item := range value["blocks"].([]any) {
		b := item.(map[string]any)
		p := b["payload"].(map[string]any)
		kind := b["type"].(string)
		if kind == "ask.scale" {
			if _, ok := p["value"].(string); ok {
				p["enum_value"] = p["value"]
			} else {
				p["integer_value"] = p["value"]
			}
			delete(p, "value")
		}
		delete(b, "payload")
		b[strings.ReplaceAll(kind, ".", "_")] = p
	}
	raw, _ = json.Marshal(value)
	wire := new(pb.BuilderTurn)
	if protojson.Unmarshal(raw, wire) != nil {
		return nil, errBuilderResponse
	}
	return wire, nil
}

// NewBuilderTurn constructs an API-owned turn from a persisted transition's IDs/revision.
// The ownership resolver must bind references to the authenticated session.
func NewBuilderTurn(sessionID string, revision uint32, turnID string, blocks []BuilderBlock, owns BuilderOwns) (*BuilderTurn, error) {
	turn := &BuilderTurn{SchemaVersion: 1, SessionID: sessionID, SessionRevision: revision, TurnID: turnID, Blocks: blocks}
	if AuthorizeBuilderTurn(turn, owns) != nil {
		return nil, errBuilderResponse
	}
	// Return a detached canonical snapshot so later caller mutations cannot alter accepted data.
	raw, _ := json.Marshal(turn)
	return DecodeBuilderTurn(raw)
}
