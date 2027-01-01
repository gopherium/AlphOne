// SPDX-License-Identifier: Elastic-2.0

package provider_test

import (
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/provider"
)

func TestThrottledErrorNamesThePauseTheProviderAsksFor(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		retryAfter time.Duration
		want       string
	}{
		"a pause":            {90 * time.Second, "provider: the provider asks for a pause of 1m30s"},
		"no length of pause": {0, "provider: the provider asks for a pause"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if got := (provider.ThrottledError{RetryAfter: tc.retryAfter}).Error(); got != tc.want {
				t.Errorf("Error() = %q, want %q", got, tc.want)
			}
		})
	}
}
