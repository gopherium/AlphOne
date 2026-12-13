// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/gopherium/framework/pluginkit"

	"github.com/gopherium/alphone/internal/event"
	"github.com/gopherium/alphone/internal/webhook"
	"github.com/gopherium/alphone/sdk"
)

// eventDeclaringPlugin declares the event names it publishes.
type eventDeclaringPlugin struct {
	inertPlugin
	names []string
}

// Events reports the declared event names.
func (p eventDeclaringPlugin) Events() []string { return p.names }

func TestComposeDeclaresThePluginEvents(t *testing.T) {
	t.Parallel()

	deck := eventDeclaringPlugin{inertPlugin{id: "deck"}, []string{"deck.card.drawn"}}

	built, err := compose(t.Context(), composeConfigOf(t, filledSettings()), func(sdk.Deps) ([]sdk.Plugin, error) {
		return []sdk.Plugin{deck}, nil
	})

	if err != nil {
		t.Fatalf("compose() error = %v, want nil", err)
	}
	abandonAtEnd(t, built)
	if !event.Name("deck.card.drawn").Valid() {
		t.Error("deck.card.drawn reported invalid after compose, want the plugin's event declared")
	}
}

func TestComposeRefusesAPluginEventItCannotClaim(t *testing.T) {
	t.Parallel()

	for claim, tc := range map[string]struct {
		plugins []sdk.Plugin
		named   string
	}{
		"a core event": {
			plugins: []sdk.Plugin{eventDeclaringPlugin{inertPlugin{id: "rogue"}, []string{string(event.TaskCreated)}}},
			named:   "rogue",
		},
		"an event another plugin claimed": {
			plugins: []sdk.Plugin{
				eventDeclaringPlugin{inertPlugin{id: "left"}, []string{"shared.event.fired"}},
				eventDeclaringPlugin{inertPlugin{id: "right"}, []string{"shared.event.fired"}},
			},
			named: "right",
		},
	} {
		t.Run(claim, func(t *testing.T) {
			t.Parallel()

			built, err := compose(t.Context(), composeConfigOf(t, filledSettings()), func(sdk.Deps) ([]sdk.Plugin, error) {
				return tc.plugins, nil
			})
			abandonAtEnd(t, built)

			if !errors.Is(err, event.ErrNameTaken) || !strings.Contains(err.Error(), tc.named) {
				t.Errorf("compose() error = %v, want %s refused naming the plugin %s", err, claim, tc.named)
			}
		})
	}
}

// listenedPublisher returns a plugin publisher over a hub with one default tenant listener, logging into the builder.
func listenedPublisher(logged *strings.Builder) (pluginPublisher, chan event.Name) {
	logger := slog.New(slog.NewTextHandler(logged, nil))
	hub := event.NewHub()
	listener := hub.Subscribe(uuid.Must(uuid.NewV7()), sdk.DefaultTenantID)
	return pluginPublisher{plugin: "relay", publisher: nudgingPublisher{
		dispatcher: webhook.NewDispatcher(emptyQueue{}, logger),
		worker:     webhook.NewWorker(emptyQueue{}, logger, webhook.AddressGuard{}, webhook.DefaultPayloadAge),
		hub:        hub,
	}, logger: logger}, listener
}

func TestAPluginPublishingANameNoPluginDeclaredIsDropped(t *testing.T) {
	t.Parallel()

	if err := event.Declare("other", "other.message.sent"); err != nil {
		t.Fatalf("Declare() error = %v, want nil", err)
	}

	for kind, name := range map[string]string{
		"a name nobody declared": "never.declared.event",
		"a core name":            string(event.TaskCreated),
		"another plugin's name":  "other.message.sent",
	} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()

			var logged strings.Builder
			publisher, listener := listenedPublisher(&logged)

			publisher.Publish(t.Context(), name, map[string]any{"id": "abc"})

			if len(listener) != 0 {
				t.Errorf("the hub carried %d frames for %s, want none", len(listener), kind)
			}
			if !strings.Contains(logged.String(), name) {
				t.Errorf("logged %q, want %s named", logged.String(), name)
			}
			if !strings.Contains(logged.String(), "plugin=relay") {
				t.Errorf("logged %q, want plugin=relay", logged.String())
			}
		})
	}
}

func TestADeclaredPluginEventReachesTheHub(t *testing.T) {
	t.Parallel()

	if err := event.Declare("relay", "relay.message.passed"); err != nil {
		t.Fatalf("Declare() error = %v, want nil", err)
	}
	var logged strings.Builder
	publisher, listener := listenedPublisher(&logged)

	publisher.Publish(t.Context(), "relay.message.passed", map[string]any{"id": "abc"})

	if len(listener) != 1 {
		t.Errorf("the hub carried %d frames for a declared plugin event, want one", len(listener))
	}
}

// TestRegisterPluginsBindsEachPublisher verifies registered publishers retain their own event permissions.
func TestRegisterPluginsBindsEachPublisher(t *testing.T) {
	originalRegistrations := pluginRegistrations
	t.Cleanup(func() { pluginRegistrations = originalRegistrations })

	plugins := []struct{ id, name string }{
		{"eventwiring_left", "eventwiring_left.message.sent"},
		{"eventwiring_right", "eventwiring_right.message.sent"},
	}
	publishers := make(map[string]sdk.Publisher)
	pluginRegistrations = make([]pluginkit.Registration[sdk.Deps, sdk.Plugin], 0, len(plugins))
	for _, plugin := range plugins {
		if err := event.Declare(plugin.id, plugin.name); err != nil {
			t.Fatalf("Declare() error = %v, want nil", err)
		}
		pluginRegistrations = append(pluginRegistrations, pluginkit.Registration[sdk.Deps, sdk.Plugin]{
			ID: plugin.id,
			Register: func(deps sdk.Deps) (sdk.Plugin, error) {
				publishers[plugin.id] = deps.Events
				return inertPlugin{id: plugin.id}, nil
			},
		})
	}
	var logBuffer strings.Builder
	publisher, listener := listenedPublisher(&logBuffer)
	deps := sdk.Deps{Events: publisher}

	if _, err := registerPlugins(deps); err != nil {
		t.Fatalf("registerPlugins() error = %v, want nil", err)
	}
	if deps.Events != sdk.Publisher(publisher) {
		t.Error("registerPlugins() changed the original publisher")
	}
	for i, plugin := range plugins {
		t.Run(plugin.id, func(t *testing.T) {
			assertPluginPublisherPermissions(
				t, publishers[plugin.id], listener, plugin.name, plugins[1-i].name,
			)
		})
	}
}

// assertPluginPublisherPermissions verifies a publisher delivers its own event and rejects another plugin's event.
func assertPluginPublisherPermissions(
	t *testing.T, pluginPublisher sdk.Publisher, listener <-chan event.Name, ownName, otherName string,
) {
	t.Helper()

	if pluginPublisher == nil {
		t.Fatal("Register() received no publisher")
	}
	pluginPublisher.Publish(t.Context(), ownName, nil)
	select {
	case eventName := <-listener:
		if eventName != event.Name(ownName) {
			t.Errorf("hub delivered %q, want %q", eventName, ownName)
		}
	default:
		t.Error("hub delivered nothing, want the plugin's own event")
	}
	pluginPublisher.Publish(t.Context(), otherName, nil)
	if len(listener) != 0 {
		t.Errorf("hub carried %d frames for another plugin's event, want none", len(listener))
	}
}
