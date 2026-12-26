// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/internal/event"
	"github.com/gopherium/alphone/internal/webhook"
	"github.com/gopherium/alphone/sdk"
)

// probeEvent names the plugin event the publisher tests announce.
const probeEvent = "probe.message.received"

// declareProbeEvent declares probeEvent for a probe plugin.
func declareProbeEvent(t *testing.T) {
	t.Helper()
	if err := event.Declare("probe", probeEvent); err != nil {
		t.Fatalf("Declare() error = %v, want nil", err)
	}
}

type emptyQueue struct{}

// ListSubscriptionsForEvent returns no subscriptions.
func (emptyQueue) ListSubscriptionsForEvent(context.Context, event.Name) ([]webhook.Subscription, error) {
	return nil, nil
}

// EnqueueDelivery stores nothing.
func (emptyQueue) EnqueueDelivery(context.Context, webhook.Delivery) error {
	return nil
}

// ClaimDueDeliveries hands out nothing.
func (emptyQueue) ClaimDueDeliveries(context.Context, time.Time, time.Time, int) ([]webhook.ClaimedDelivery, error) {
	return nil, nil
}

// SettleDelivery records nothing.
func (emptyQueue) SettleDelivery(context.Context, uuid.UUID, string, time.Time, string) error {
	return nil
}

// OwnerDisabled reports every owner enabled.
func (emptyQueue) OwnerDisabled(context.Context, uuid.UUID) (bool, error) {
	return false, nil
}

// ClearSettledPayloads clears nothing.
func (emptyQueue) ClearSettledPayloads(context.Context, time.Time, int) (int, error) {
	return 0, nil
}

func TestPublishBroadcastsToTheLiveHub(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.DiscardHandler)
	hub := event.NewHub()
	assignee := uuid.Must(uuid.NewV7())
	addressed := hub.Subscribe(assignee, uuid.Nil)
	unaddressed := hub.Subscribe(uuid.Must(uuid.NewV7()), uuid.Nil)
	publisher := nudgingPublisher{
		dispatcher: webhook.NewDispatcher(emptyQueue{}, logger),
		worker:     webhook.NewWorker(emptyQueue{}, logger, webhook.AddressGuard{}, webhook.DefaultPayloadAge),
		hub:        hub,
	}

	publisher.Publish(
		t.Context(),
		event.Frame{Name: event.TaskCreated, Audience: assignee},
		map[string]any{"id": "abc"},
	)

	select {
	case got := <-addressed:
		if got != event.TaskCreated {
			t.Errorf("hub delivered %q, want %q", got, event.TaskCreated)
		}
	default:
		t.Error("hub delivered nothing, want the published name")
	}
	if len(unaddressed) != 0 {
		t.Errorf("a subscriber outside the audience buffered %d frames, want none", len(unaddressed))
	}
}

func TestAPluginEventStaysInsideTheCallersTenant(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.DiscardHandler)
	hub := event.NewHub()
	tenantID := uuid.Must(uuid.NewV7())
	tenantListener := hub.Subscribe(uuid.Must(uuid.NewV7()), tenantID)
	otherTenantListener := hub.Subscribe(uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()))
	publisher := pluginPublisher{pluginID: "probe", publisher: nudgingPublisher{
		dispatcher: webhook.NewDispatcher(emptyQueue{}, logger),
		worker:     webhook.NewWorker(emptyQueue{}, logger, webhook.AddressGuard{}, webhook.DefaultPayloadAge),
		hub:        hub,
	}}

	declareProbeEvent(t)
	publisher.Publish(sdk.WithTenant(t.Context(), tenantID), probeEvent, map[string]any{"id": "abc"})

	select {
	case got := <-tenantListener:
		if got != event.Name(probeEvent) {
			t.Errorf("hub delivered %q, want %q", got, probeEvent)
		}
	default:
		t.Error("hub delivered nothing to the caller's tenant, want the published name")
	}
	if len(otherTenantListener) != 0 {
		t.Errorf("another tenant's subscriber buffered %d frames, want none", len(otherTenantListener))
	}
}

func TestAHeadlessPluginPublishLandsInTheDefaultTenant(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.DiscardHandler)
	hub := event.NewHub()
	defaultTenantListener := hub.Subscribe(uuid.Must(uuid.NewV7()), sdk.DefaultTenantID)
	publisher := pluginPublisher{pluginID: "probe", publisher: nudgingPublisher{
		dispatcher: webhook.NewDispatcher(emptyQueue{}, logger),
		worker:     webhook.NewWorker(emptyQueue{}, logger, webhook.AddressGuard{}, webhook.DefaultPayloadAge),
		hub:        hub,
	}}

	declareProbeEvent(t)
	publisher.Publish(t.Context(), probeEvent, map[string]any{"id": "abc"})

	select {
	case got := <-defaultTenantListener:
		if got != event.Name(probeEvent) {
			t.Errorf("hub delivered %q, want the plugin event", got)
		}
	default:
		t.Error("hub delivered nothing to an unrelated subscriber, want a plugin event everyone sees")
	}
}
