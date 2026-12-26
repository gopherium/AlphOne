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

// publisherWithListener returns relay's publisher over a hub with one default tenant listener, logging to logBuffer.
func publisherWithListener(logBuffer *strings.Builder) (pluginPublisher, chan event.Name) {
	logger := slog.New(slog.NewTextHandler(logBuffer, nil))
	hub := event.NewHub()
	listener := hub.Subscribe(uuid.Must(uuid.NewV7()), sdk.DefaultTenantID)
	return pluginPublisher{pluginID: "relay", publisher: nudgingPublisher{
		dispatcher: webhook.NewDispatcher(emptyQueue{}, logger),
		worker:     webhook.NewWorker(emptyQueue{}, logger, webhook.AddressGuard{}, webhook.DefaultPayloadAge),
		hub:        hub,
	}, logger: logger}, listener
}

func TestAPluginPublishingANameItNeverDeclaredIsDropped(t *testing.T) {
	t.Parallel()

	if err := event.Declare("neighbor", "neighbor.message.sent"); err != nil {
		t.Fatalf("Declare() error = %v, want nil", err)
	}

	for kind, name := range map[string]string{
		"a name nobody declared":         "never.declared.event",
		"a core name":                    string(event.TaskCreated),
		"a name another plugin declared": "neighbor.message.sent",
	} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()

			var logBuffer strings.Builder
			publisher, listener := publisherWithListener(&logBuffer)

			publisher.Publish(t.Context(), name, map[string]any{"id": "abc"})

			if len(listener) != 0 {
				t.Errorf("the hub carried %d frames for %s, want none", len(listener), kind)
			}
			if want := "plugin=relay event=" + name; !strings.Contains(logBuffer.String(), want) {
				t.Errorf("logged %q, want %q in it", logBuffer.String(), want)
			}
		})
	}
}

func TestADeclaredPluginEventReachesTheHub(t *testing.T) {
	t.Parallel()

	if err := event.Declare("relay", "relay.message.passed"); err != nil {
		t.Fatalf("Declare() error = %v, want nil", err)
	}
	var logBuffer strings.Builder
	publisher, listener := publisherWithListener(&logBuffer)

	publisher.Publish(t.Context(), "relay.message.passed", map[string]any{"id": "abc"})

	if len(listener) != 1 {
		t.Errorf("the hub carried %d frames for a declared plugin event, want one", len(listener))
	}
}

// publishingRegistration returns the registration of a plugin declaring eventName, storing its publisher by id.
func publishingRegistration(
	id, eventName string, publishers map[string]sdk.Publisher,
) pluginkit.Registration[sdk.Deps, sdk.Plugin] {
	return pluginkit.Registration[sdk.Deps, sdk.Plugin]{
		ID: id,
		Register: func(deps sdk.Deps) (sdk.Plugin, error) {
			publishers[id] = deps.Events
			return eventDeclaringPlugin{inertPlugin{id: id}, []string{eventName}}, nil
		},
	}
}

func TestEachRegisteredPluginPublishesOnlyItsOwnEvents(t *testing.T) {
	t.Parallel()

	var logBuffer strings.Builder
	publisher, listener := publisherWithListener(&logBuffer)
	publishers := make(map[string]sdk.Publisher)
	registeredPlugins, err := registerWithOwnPublishers([]pluginkit.Registration[sdk.Deps, sdk.Plugin]{
		publishingRegistration("east", "east.message.sent", publishers),
		publishingRegistration("west", "west.message.sent", publishers),
	}, sdk.Deps{Events: publisher})
	if err != nil {
		t.Fatalf("registerWithOwnPublishers() error = %v, want nil", err)
	}
	if err := declareEvents(registeredPlugins); err != nil {
		t.Fatalf("declareEvents() error = %v, want nil", err)
	}

	for id, otherEvent := range map[string]string{"east": "west.message.sent", "west": "east.message.sent"} {
		publishers[id].Publish(t.Context(), otherEvent, nil)
		if len(listener) != 0 {
			t.Fatalf("the hub carried %s for the %s plugin, want it dropped", <-listener, id)
		}

		ownEvent := id + ".message.sent"
		publishers[id].Publish(t.Context(), ownEvent, nil)
		if len(listener) != 1 {
			t.Fatalf("the hub carried %d frames for %s, want one", len(listener), ownEvent)
		}
		if eventName := <-listener; eventName != event.Name(ownEvent) {
			t.Errorf("the hub carried %s, want %s", eventName, ownEvent)
		}
	}
}
