package tsnet

import "time"

// Tailscale waits up to 45 seconds between its own reconnect attempts.
const (
	stuckCheckInterval = 10 * time.Second
	stuckCheckLimit    = 5
)

func (s *TSAgent) isConnected() bool {
	return s.Sys().HealthTracker.Get().GetInPollNetMap()
}

func (s *TSAgent) WaitConnected(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for !s.isConnected() {
		if time.Now().After(deadline) {
			return false
		}

		time.Sleep(100 * time.Millisecond)
	}

	return true
}

func (s *TSAgent) WaitStuck(checkControl func() error) {
	for stuck := 0; stuck < stuckCheckLimit; {
		time.Sleep(stuckCheckInterval)

		if s.isConnected() || checkControl() != nil {
			stuck = 0
			continue
		}

		stuck++
	}
}
