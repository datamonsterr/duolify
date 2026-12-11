package lessontest

import (
	"crypto/sha256"
	"fmt"
	"io"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// validSlideRoot checks the body fragment the player receives. The engine puts its
// region stylesheet before the slide root (older slides carry it after).
func validSlideRoot(document string) bool {
	context := &html.Node{Type: html.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := html.ParseFragment(strings.NewReader(document), context)
	if err != nil {
		return false
	}
	foundRoot, foundStyle := false, false
	for _, node := range nodes {
		switch node.Type {
		case html.CommentNode:
			continue
		case html.TextNode:
			if strings.TrimSpace(node.Data) != "" {
				return false
			}
		case html.ElementNode:
			if !foundRoot && node.Data == "div" {
				for _, attr := range node.Attr {
					if attr.Key == "id" && attr.Val == "root" {
						foundRoot = true
						break
					}
				}
				if !foundRoot {
					return false
				}
			} else if !foundStyle && node.Data == "style" {
				marked := false
				for _, attr := range node.Attr {
					if attr.Key == "data-duolify-regions" {
						marked = true
					}
				}
				if !marked {
					return false
				}
				foundStyle = true
			} else {
				return false
			}
		default:
			return false
		}
	}
	return foundRoot
}

// Studio emits a complete document with the stage followed by the optional practice runtime.
// validateGeneratedLesson checks the runtime's digest separately.
func validCompiledSlideRoot(document string) bool {
	root, err := html.Parse(strings.NewReader(document))
	if err != nil || root.FirstChild == nil || root.FirstChild.Type != html.DoctypeNode || root.FirstChild.Data != "html" {
		return false
	}
	for node := range root.Descendants() {
		if node.DataAtom != atom.Body {
			continue
		}
		var stage *html.Node
		for child := range node.ChildNodes() {
			if child.Type == html.TextNode && strings.TrimSpace(child.Data) == "" {
				continue
			}
			if stage != nil && child.Type == html.ElementNode && child.DataAtom == atom.Script {
				continue
			}
			if stage != nil || child.Type != html.ElementNode || child.DataAtom != atom.Main {
				return false
			}
			stage = child
		}
		if stage == nil {
			return false
		}
		var hasRootID, hasBackground bool
		for _, attr := range stage.Attr {
			hasRootID = hasRootID || attr.Key == "id" && attr.Val == "root"
			hasBackground = hasBackground || attr.Key == "data-background" && attr.Val != ""
		}
		return hasRootID && hasBackground
	}
	return false
}

// Only the compiled Studio practice runtime is executable in a generated Slide.
// TestGeneratedStudioSlidePublishesOnlyThePinnedPracticeRuntime ties this digest
// to engine-studio/src/practice.js. Update both sides in one release when it changes.
const studioPracticeSHA256 = "756821fcfa1014be37914a8ee2d3245fb0562bc068f65e14cdd19e55b94c9ba8"

func validStudioPracticeRuntime(document string) bool {
	tokens := html.NewTokenizer(strings.NewReader(document))
	found := false
	for {
		switch tokens.Next() {
		case html.ErrorToken:
			return found && tokens.Err() == io.EOF
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, _ := tokens.TagName()
			if string(tag) != "script" {
				continue
			}
			if found || string(tokens.Raw()) != "<script>" || tokens.Next() != html.TextToken {
				return false
			}
			digest := sha256.Sum256(tokens.Raw())
			if fmt.Sprintf("%x", digest) != studioPracticeSHA256 ||
				tokens.Next() != html.EndTagToken || string(tokens.Raw()) != "</script>" {
				return false
			}
			found = true
		}
	}
}
