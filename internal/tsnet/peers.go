package tsnet

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/tale/headplane/internal/util"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

// FetchAllHostInfo fetches hostinfo for all peers and returns them as a map
// keyed by node public key (e.g., "nodekey:abc123...").
func (s *TSAgent) FetchAllHostInfo(ctx context.Context) (map[string]json.RawMessage, error) {
	log := util.GetLogger()

	stat, err := s.Lc.Status(ctx)
	if err != nil {
		log.Debug("Failed to get status: %s", err)
		return nil, fmt.Errorf("failed to get status: %w", err)
	}

	const maxParallel = 8
	sema := make(chan struct{}, maxParallel)
	var wg sync.WaitGroup
	var mu sync.Mutex

	nodeMap := addressablePeers(stat)

	result := make(map[string]json.RawMessage)

	for nodeKey, peer := range nodeMap {
		idBytes, err := nodeKey.MarshalText()
		if err != nil {
			log.Debug("Failed to marshal node key: %s", err)
			continue
		}

		nodeID := string(idBytes)
		wg.Add(1)
		sema <- struct{}{}

		go func() {
			defer wg.Done()
			defer func() { <-sema }()

			wctx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()

			ip := peer.TailscaleIPs[0].String()
			whois, err := s.Lc.WhoIs(wctx, ip)
			if err != nil {
				log.Debug("WhoIs failed for %s (%s): %s", nodeID, ip, err)
				return
			}

			if whois == nil || whois.Node == nil {
				log.Debug("WhoIs returned nil node for %s (%s)", nodeID, ip)
				return
			}

			// Merge hostinfo with connection status from PeerStatus
			var merged map[string]any
			raw, err := json.Marshal(whois.Node.Hostinfo)
			if err != nil {
				log.Debug("Failed to marshal hostinfo for %s (%s): %s", nodeID, ip, err)
				return
			}
			if err := json.Unmarshal(raw, &merged); err != nil {
				log.Debug("Failed to unmarshal hostinfo for %s (%s): %s", nodeID, ip, err)
				return
			}

			endpoints := make([]string, len(whois.Node.Endpoints))
			for i, ep := range whois.Node.Endpoints {
				endpoints[i] = ep.String()
			}
			merged["Endpoints"] = endpoints
			merged["HomeDERP"] = whois.Node.HomeDERP

			data, err := json.Marshal(merged)
			if err != nil {
				log.Debug("Failed to marshal merged info for %s (%s): %s", nodeID, ip, err)
				return
			}

			mu.Lock()
			result[nodeID] = json.RawMessage(data)
			mu.Unlock()
		}()
	}

	wg.Wait()
	return result, nil
}

// WhoIs needs an address, and Headscale can send a peer without one, such as
// a node whose stored address is outside its current prefixes.
func addressablePeers(stat *ipnstate.Status) map[key.NodePublic]*ipnstate.PeerStatus {
	peers := make(map[key.NodePublic]*ipnstate.PeerStatus)
	if stat.Self != nil && len(stat.Self.TailscaleIPs) > 0 {
		peers[stat.Self.PublicKey] = stat.Self
	}

	for nodeKey, peer := range stat.Peer {
		if peer == nil || len(peer.TailscaleIPs) == 0 {
			continue
		}

		peers[nodeKey] = peer
	}

	return peers
}
