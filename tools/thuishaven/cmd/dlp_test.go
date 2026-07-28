package cmd

import "testing"

// The app parses LANGWATCH_DISABLE_GOOGLE_DLP with the repo's boolean rule — a
// case-insensitive "true", everything else false (env-create.mjs). haven has to
// agree on what a *set* value means, or the same variable resolves differently
// either side of the overlay.
func TestShouldDisableGoogleDLPMatchesTheAppsBooleanRule(t *testing.T) {
	t.Run("given the variable is unset", func(t *testing.T) {
		if !shouldDisableGoogleDLP("", false) {
			t.Error("local stacks must disable Google DLP by default")
		}
	})

	t.Run("when the value is one the app reads as true", func(t *testing.T) {
		for _, value := range []string{"true", "TRUE", "True"} {
			if !shouldDisableGoogleDLP(value, true) {
				t.Errorf("%q should disable Google DLP", value)
			}
		}
	})

	t.Run("when the value is one the app reads as false", func(t *testing.T) {
		// "FALSE" and "0" are the cases an exact `!= "false"` comparison got
		// wrong: haven forced the override off while the app read them as false.
		for _, value := range []string{"false", "FALSE", "False", "0", "no", ""} {
			if shouldDisableGoogleDLP(value, true) {
				t.Errorf("%q should leave LANGWATCH_DISABLE_GOOGLE_DLP to .env", value)
			}
		}
	})
}
