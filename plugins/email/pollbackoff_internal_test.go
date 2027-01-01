// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"math"
	"testing"
	"time"
)

// backoffSamples is how many waits a test takes to see how far chance moves one.
const backoffSamples = 2000

// backoffSettings returns settings that read a mailbox every minute and wait half an hour at most, a pause a day.
func backoffSettings() settings {
	return settings{
		poll:  pollSettings{interval: time.Minute},
		retry: retrySettings{backoffMax: 30 * time.Minute, pauseMax: 24 * time.Hour},
	}
}

func TestPollBackoffDoublesUpToTheMaximumAndTakesAtMostHalfOff(t *testing.T) {
	t.Parallel()

	cfg := backoffSettings()
	for failures, maxWait := range map[int]time.Duration{
		0: time.Minute, 1: 2 * time.Minute, 2: 4 * time.Minute, 3: 8 * time.Minute, 4: 16 * time.Minute,
		5: 30 * time.Minute, 6: 30 * time.Minute, math.MaxInt: 30 * time.Minute,
	} {
		minWait := max(maxWait/2, time.Minute)
		shortestWait, longestWait := maxWait, minWait
		for range backoffSamples {
			wait := cfg.pollBackoff(failures, 0)
			shortestWait, longestWait = min(shortestWait, wait), max(longestWait, wait)
		}

		if shortestWait < minWait || longestWait > maxWait {
			t.Errorf("pollBackoff() after %d failures = %v to %v, want %v to %v",
				failures, shortestWait, longestWait, minWait, maxWait)
		}
		if margin := (maxWait - minWait) / 10; shortestWait > minWait+margin || longestWait < maxWait-margin {
			t.Errorf("pollBackoff() after %d failures = %v to %v, want chance to use all of %v to %v",
				failures, shortestWait, longestWait, minWait, maxWait)
		}
	}
}

func TestPollBackoffKeepsTheProvidersPauseBetweenTheIntervalAndTheLongestPause(t *testing.T) {
	t.Parallel()

	cfg := backoffSettings()
	for name, test := range map[string]struct {
		failures int
		pause    time.Duration
		want     time.Duration
	}{
		"a pause shorter than the interval":    {0, time.Second, time.Minute},
		"a pause longer than the own wait":     {1, time.Hour, time.Hour},
		"a pause longer than the longest wait": {5, 2 * time.Hour, 2 * time.Hour},
		"a pause longer than the longest one":  {1, 48 * time.Hour, 24 * time.Hour},
		"a pause with no end":                  {1, math.MaxInt64, 24 * time.Hour},
	} {
		if wait := cfg.pollBackoff(test.failures, test.pause); wait != test.want {
			t.Errorf("pollBackoff() of %s = %v, want %v", name, wait, test.want)
		}
	}
	if wait := cfg.pollBackoff(4, time.Minute); wait < 8*time.Minute {
		t.Errorf("pollBackoff() of a pause shorter than the own wait = %v, want the own wait of 8 minutes or more", wait)
	}
}

func TestPollBackoffTakesTheLongestTimesASettingHolds(t *testing.T) {
	t.Parallel()

	cfg := backoffSettings()
	cfg.retry = retrySettings{backoffMax: math.MaxInt64, pauseMax: math.MaxInt64}

	if wait := cfg.pollBackoff(100, 0); wait < math.MaxInt64/2 {
		t.Errorf("pollBackoff() up to the longest time = %v, want at least half of it", wait)
	}
}

func TestReachesBackoffMaxOnceTheWaitDoublesNoMore(t *testing.T) {
	t.Parallel()

	cfg := backoffSettings()
	for failures, want := range map[int]bool{0: false, 1: false, 4: false, 5: true, 6: true} {
		if got := cfg.reachesBackoffMax(failures); got != want {
			t.Errorf("reachesBackoffMax() after %d failures = %t, want %t", failures, got, want)
		}
	}
}
