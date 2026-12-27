// SPDX-License-Identifier: Elastic-2.0

package graphroot_test

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gopherium/framework/pluginkit"

	"github.com/gopherium/alphone/internal/graphroot"
	"github.com/gopherium/alphone/sdk"
)

// lazyURL never connects, so registration succeeds without a database.
const lazyURL = "postgres://graph:graph@localhost:1/graph"

// stopGrace bounds the stop of every plugin a test registered.
const stopGrace = 10 * time.Second

// stopRegistered stops every plugin a test registered once the test ends.
func stopRegistered(t *testing.T, registered []sdk.Plugin) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), stopGrace)
		defer cancel()
		for _, plugin := range registered {
			if err := plugin.Stop(ctx); err != nil {
				t.Errorf("stopping plugin %s: %v", plugin.ID(), err)
			}
		}
	})
}

// idsOf returns the id of every plugin in order.
func idsOf(plugins []sdk.Plugin) []string {
	ids := make([]string, 0, len(plugins))
	for _, plugin := range plugins {
		ids = append(ids, plugin.ID())
	}
	return ids
}

// pluginWithID is a plugin that only reports its id.
type pluginWithID struct{ id string }

// ID returns the plugin's identifier.
func (p pluginWithID) ID() string { return p.id }

// Start starts nothing.
func (pluginWithID) Start(context.Context) error { return nil }

// Stop stops nothing.
func (pluginWithID) Stop(context.Context) error { return nil }

// registrationOf returns the registration under id of a plugin that calls itself pluginID.
func registrationOf(id, pluginID string) pluginkit.Registration[sdk.Deps, sdk.Plugin] {
	return pluginkit.Registration[sdk.Deps, sdk.Plugin]{
		ID:       id,
		Register: func(sdk.Deps) (sdk.Plugin, error) { return pluginWithID{id: pluginID}, nil },
	}
}

func TestRegisterGivesEachPluginTheDepsOfItsManifestID(t *testing.T) {
	t.Parallel()

	receivedURLs := make(map[string]string)
	var registrations []pluginkit.Registration[sdk.Deps, sdk.Plugin]
	for _, id := range []string{"left", "right"} {
		registrations = append(registrations, pluginkit.Registration[sdk.Deps, sdk.Plugin]{
			ID: id,
			Register: func(deps sdk.Deps) (sdk.Plugin, error) {
				receivedURLs[id] = deps.PublicURL
				return pluginWithID{id: id}, nil
			},
		})
	}

	plugins, err := graphroot.Register(registrations, func(id string) sdk.Deps {
		return sdk.Deps{PublicURL: "https://" + id + ".example.com"}
	})

	if err != nil {
		t.Fatalf("Register() error = %v, want nil", err)
	}
	if ids := idsOf(plugins); !slices.Equal(ids, []string{"left", "right"}) {
		t.Errorf("Register() = %v, want both plugins in registration order", ids)
	}
	wantURLs := map[string]string{"left": "https://left.example.com", "right": "https://right.example.com"}
	if !maps.Equal(receivedURLs, wantURLs) {
		t.Errorf("Register() gave the plugins %v, want %v", receivedURLs, wantURLs)
	}
}

func TestRegisterNamesEachPluginItCannotRegisterAndKeepsTheRest(t *testing.T) {
	t.Parallel()

	errSettings := errors.New("settings unreadable")
	for caseName, testCase := range map[string]struct {
		register func(sdk.Deps) (sdk.Plugin, error)
		wantErr  string
	}{
		"an error": {
			func(sdk.Deps) (sdk.Plugin, error) { return nil, errSettings },
			"plugin broken: settings unreadable",
		},
		"a panic": {
			func(sdk.Deps) (sdk.Plugin, error) { panic("no settings") },
			"plugin broken: panicked: no settings",
		},
		"an id that is not the manifest's": {
			registrationOf("broken", "other").Register,
			`plugin broken: the plugin calls itself "other"`,
		},
	} {
		t.Run(caseName, func(t *testing.T) {
			t.Parallel()

			plugins, err := graphroot.Register([]pluginkit.Registration[sdk.Deps, sdk.Plugin]{
				{ID: "broken", Register: testCase.register}, registrationOf("working", "working"),
			}, func(string) sdk.Deps { return sdk.Deps{} })

			if err == nil || err.Error() != testCase.wantErr {
				t.Errorf("Register() error = %v, want %q", err, testCase.wantErr)
			}
			if ids := idsOf(plugins); !slices.Equal(ids, []string{"working"}) {
				t.Errorf("Register() = %v, want the working plugin alone", ids)
			}
		})
	}
}

func TestRegisterKeepsTheErrorOfThePluginInItsChain(t *testing.T) {
	t.Parallel()

	errSettings := errors.New("settings unreadable")

	_, err := graphroot.Register([]pluginkit.Registration[sdk.Deps, sdk.Plugin]{{
		ID: "broken", Register: func(sdk.Deps) (sdk.Plugin, error) { return nil, errSettings },
	}}, func(string) sdk.Deps { return sdk.Deps{} })

	if !errors.Is(err, errSettings) {
		t.Errorf("Register() error = %v, want %v in its chain", err, errSettings)
	}
}

func TestAllRegistersEveryPlugin(t *testing.T) {
	t.Parallel()

	plugins, err := graphroot.All(sdk.Deps{DatabaseURL: lazyURL})

	if err != nil {
		t.Fatalf("All() error = %v, want nil", err)
	}
	if len(plugins) == 0 {
		t.Fatal("All() returned no plugins, want every registered plugin")
	}
	for _, plugin := range plugins {
		t.Cleanup(func() { _ = plugin.Stop(t.Context()) })
		if plugin.ID() == "" {
			t.Error("a registered plugin reports no id")
		}
	}
}

func TestAllNamesEachPluginThatCannotReadTheDatabaseURL(t *testing.T) {
	t.Parallel()

	plugins, err := graphroot.All(sdk.Deps{DatabaseURL: "://not a database url"})
	stopRegistered(t, plugins)

	ids := idsOf(plugins)
	for _, id := range []string{"email", "fields", "importer", "whatsapp"} {
		if err == nil || !strings.Contains(err.Error(), "plugin "+id+": ") {
			t.Errorf("All() error = %v, want the %s plugin named", err, id)
		}
		if slices.Contains(ids, id) {
			t.Errorf("All() = %v, want the %s plugin absent beside its failure", ids, id)
		}
	}
}

func TestAllReturnsThePluginsThatRegisteredBesideALaterFailure(t *testing.T) {
	t.Parallel()

	plugins, err := graphroot.All(sdk.Deps{
		DatabaseURL: lazyURL,
		Env: sdk.Env{Prefix: "ALPHONE_", Getenv: func(name string) string {
			if name == "ALPHONE_WHATSAPP_MEDIA_MAX_BYTES" {
				return "not a byte count"
			}
			return ""
		}},
	})
	stopRegistered(t, plugins)

	if err == nil || !strings.Contains(err.Error(), "plugin whatsapp: ") {
		t.Fatalf("All() error = %v, want the whatsapp plugin named", err)
	}
	if ids := idsOf(plugins); len(ids) == 0 || slices.Contains(ids, "whatsapp") {
		t.Errorf("All() = %v, want the plugins that registered and the whatsapp plugin absent", ids)
	}
}
