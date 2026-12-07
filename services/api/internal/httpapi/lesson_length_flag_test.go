package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type lengthCreation struct{ http.Handler }

func (lengthCreation) ServeCreationHTTP(http.ResponseWriter, *http.Request)     {}
func (lengthCreation) ServeCourseHTTP(http.ResponseWriter, *http.Request)       {}
func (lengthCreation) ServeCourseDeleteHTTP(http.ResponseWriter, *http.Request) {}
func (lengthCreation) ServeCoursesListHTTP(http.ResponseWriter, *http.Request)  {}
func (lengthCreation) ServeCourseSelectHTTP(http.ResponseWriter, *http.Request) {}
func (lengthCreation) ServeCourseLevelHTTP(http.ResponseWriter, *http.Request)  {}
func (lengthCreation) ServeCourseLessonLengthHTTP(w http.ResponseWriter, _ *http.Request) {
	_, _ = io.WriteString(w, `{"lesson_length":"long"}`)
}

func TestLessonLengthRolloutFlag(t *testing.T) {
	for _, disabled := range []bool{false, true} {
		h := New(Dependencies{Accounts: bearerAuth{}, CourseBrief: lengthCreation{}, LessonLengthDisabled: disabled}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		put := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/v1/courses/c1/lesson-length", strings.NewReader(`{"lesson_length":"long"}`))
		put.Header.Set("Authorization", "Bearer t")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, put)
		if want := map[bool]int{false: 200, true: 404}[disabled]; w.Code != want {
			t.Fatalf("disabled=%v: PUT status %d, want %d", disabled, w.Code, want)
		}
		var features map[string]any
		if err := json.Unmarshal(get(t, h, "/v1/features", "", "").Body.Bytes(), &features); err != nil || features["lesson_length_enabled"] != !disabled {
			t.Fatalf("disabled=%v: features %v %v", disabled, features, err)
		}
	}
}
