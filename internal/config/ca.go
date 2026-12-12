package config

import (
	"crypto/x509"
	"fmt"
	"os"
	"path/filepath"
)

// Adds Headplane's extra CAs to the system roots rather than replacing them,
// so public DERP servers stay trusted. Go only lets SSL_CERT_FILE replace the
// system roots, so the combined pool is installed as the fallback roots and
// forced into use. macOS verifies against the keychain instead.
func trustExtraCAs(paths string) error {
	if paths == "" {
		return nil
	}

	pool, err := x509.SystemCertPool()
	if err != nil {
		pool = x509.NewCertPool()
	}

	for _, path := range filepath.SplitList(paths) {
		pem, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("Failed to read CA certificates: %w", err)
		}

		if !pool.AppendCertsFromPEM(pem) {
			return fmt.Errorf("No PEM certificates found in %s", path)
		}
	}

	godebug := "x509usefallbackroots=1"
	if current := os.Getenv("GODEBUG"); current != "" {
		godebug = current + "," + godebug
	}

	if err := os.Setenv("GODEBUG", godebug); err != nil {
		return fmt.Errorf("Failed to set GODEBUG: %w", err)
	}

	x509.SetFallbackRoots(pool)
	return nil
}
