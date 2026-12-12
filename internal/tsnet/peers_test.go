package tsnet

import (
	"net/netip"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func TestAddressablePeersSkipsPeersWithoutAddresses(t *testing.T) {
	self := key.NewNode().Public()
	reachable := key.NewNode().Public()
	unaddressed := key.NewNode().Public()

	stat := &ipnstate.Status{
		Self: &ipnstate.PeerStatus{
			PublicKey:    self,
			TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.1")},
		},
		Peer: map[key.NodePublic]*ipnstate.PeerStatus{
			reachable: {
				PublicKey:    reachable,
				TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.2")},
			},
			unaddressed: {PublicKey: unaddressed},
		},
	}

	peers := addressablePeers(stat)
	if len(peers) != 2 || peers[self] == nil || peers[reachable] == nil {
		t.Fatalf("expected self and the addressed peer, got %v", peers)
	}
}
