package courses

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// CB15 free_builder_actions_never_reserve: questions, plans, Create, previews, revisions, playback
// and retries are platform-funded. The only builder file allowed to reach the credits machinery,
// quotes or the ledger tables is builder_approval.go (Approve and its release/settlement).
func TestFreeBuilderActionsNeverReserve(t *testing.T) {
	files, err := filepath.Glob("builder_*.go")
	if err != nil || len(files) == 0 {
		t.Fatal("no builder sources", err)
	}
	forbiddenSelectors := map[string]bool{"Financial": true, "ReserveAction": true, "Settle": true, "SettleWith": true, "NewQuotes": true, "CreateBuilderApproval": true}
	forbiddenTables := []string{"credit_jobs", "credit_entries", "credit_allocations", "pricing_quotes", "credit_outbox"}
	checked := 0
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") || file == "builder_approval.go" {
			continue
		}
		checked++
		parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range parsed.Imports {
			if path, _ := strconv.Unquote(imp.Path.Value); strings.HasSuffix(path, "internal/credits") {
				t.Errorf("%s imports the credits package", file)
			}
		}
		ast.Inspect(parsed, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.SelectorExpr:
				if forbiddenSelectors[node.Sel.Name] {
					t.Errorf("%s uses .%s: only builder_approval.go may fund, quote or settle", file, node.Sel.Name)
				}
			case *ast.BasicLit:
				if node.Kind == token.STRING {
					for _, table := range forbiddenTables {
						if strings.Contains(node.Value, table) {
							t.Errorf("%s touches %s: free builder actions never write money records", file, table)
						}
					}
				}
			}
			return true
		})
	}
	if checked < 6 {
		t.Fatalf("only %d free builder sources checked", checked)
	}
}

// Approve is the single charging route and quotes exactly the existing creation action.
func TestApprovalChargesTheExistingCreationPriceOnly(t *testing.T) {
	if approvalAction != "outline" {
		t.Fatalf("approval action %q is not the existing creation reservation price", approvalAction)
	}
	for _, id := range []string{"", "-lead", "has space", strings.Repeat("a", 129), "a/b"} {
		if builderActionID.MatchString(id) {
			t.Fatalf("action id %q accepted", id)
		}
	}
	if !builderActionID.MatchString("action-approve_1") {
		t.Fatal("canonical action id refused")
	}
}
