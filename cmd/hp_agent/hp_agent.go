package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/tale/headplane/internal/config"
	"github.com/tale/headplane/internal/tsnet"
	"github.com/tale/headplane/internal/util"
	"tailscale.com/net/netns"
)

type output struct {
	Self      string                     `json:"self"`
	Connected bool                       `json:"connected"`
	Hosts     map[string]json.RawMessage `json:"hosts"`
}

type errorOutput struct {
	Error string `json:"error"`
}

func main() {
	log := util.GetLogger()
	cfg, err := config.Load()
	if err != nil {
		log.Fatal("Failed to load config: %s", err)
	}

	log.SetDebug(cfg.Debug)

	if cfg.TSAuthKey == "" {
		log.Info("No TS_AUTHKEY provided; tsnet will use existing state or prompt for interactive login")
	} else {
		prefix := cfg.TSAuthKey
		if len(prefix) > 16 {
			prefix = prefix[:16]
		}
		log.Info("TS_AUTHKEY provided (prefix: %s); connecting with pre-auth key", prefix)
	}

	if !cfg.TSNetNS {
		log.Info("Tailscale network namespace handling disabled")
		netns.SetEnabled(false)
	}

	agent := tsnet.NewAgent(cfg)
	defer agent.Shutdown()

	agent.Connect()

	enc := json.NewEncoder(os.Stdout)
	scanner := bufio.NewScanner(os.Stdin)

	// Shut down cleanly on signal or stdin close
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)

	go func() {
		<-sigCh
		agent.Shutdown()
		os.Exit(0)
	}()

	// Tailscale can get stuck retrying on port 443 until the process restarts.
	go func() {
		agent.WaitStuck(func() error { return config.CheckControl(cfg) })
		log.Fatal("Lost the connection to Headscale and can't reconnect, exiting to restart")
	}()

	// Each line on stdin triggers a sync. The line content is ignored.
	for scanner.Scan() {
		connected := agent.WaitConnected(5 * time.Second)
		hosts, err := agent.FetchAllHostInfo(context.Background())
		if err != nil {
			enc.Encode(errorOutput{Error: err.Error()})
			continue
		}

		enc.Encode(output{
			Self:      agent.ID,
			Connected: connected,
			Hosts:     hosts,
		})
	}
}
