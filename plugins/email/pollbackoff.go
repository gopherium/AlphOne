// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"math/rand/v2"
	"time"
)

// pollBackoff returns the wait after failures in a row, up to half of it taken off by chance, at least pause.
func (s settings) pollBackoff(failures int, pause time.Duration) time.Duration {
	wait := s.doubledInterval(failures)
	wait -= rand.N(wait/2 + 1)
	return min(max(wait, pause, s.poll.interval), s.retry.pauseMax)
}

// reachesBackoffMax reports whether the wait after failures in a row is the longest one.
func (s settings) reachesBackoffMax(failures int) bool {
	return s.doubledInterval(failures) == s.retry.backoffMax
}

// doubledInterval returns the interval between two polls doubled for each of failures, at most the longest wait.
func (s settings) doubledInterval(failures int) time.Duration {
	wait := s.poll.interval
	for range failures {
		if wait > s.retry.backoffMax/2 {
			return s.retry.backoffMax
		}
		wait *= 2
	}
	return wait
}
