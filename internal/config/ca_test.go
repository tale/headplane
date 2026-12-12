package config

import (
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestTrustExtraCAsTrustsAPrivateCA(t *testing.T) {
	// macOS verifies against the keychain and ignores added roots
	if runtime.GOOS == "darwin" {
		t.Skip("the agent runs on Linux")
	}

	before, err := x509.SystemCertPool()
	if err != nil {
		t.Fatal(err)
	}

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(server.Close)

	path := filepath.Join(t.TempDir(), "ca.pem")
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err := os.WriteFile(path, cert, 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := http.Get(server.URL); err == nil {
		t.Fatal("expected the private CA to be untrusted before trustExtraCAs")
	}

	if err := trustExtraCAs(path); err != nil {
		t.Fatal(err)
	}

	client := &http.Client{Transport: &http.Transport{}}
	resp, err := client.Get(server.URL)
	if err != nil {
		t.Fatalf("expected the private CA to be trusted: %s", err)
	}
	resp.Body.Close()

	after, err := x509.SystemCertPool()
	if err != nil {
		t.Fatal(err)
	}

	if len(after.Subjects()) != len(before.Subjects())+1 {
		t.Fatal("expected the system roots to stay trusted alongside the private CA")
	}
}

func TestTrustExtraCAsRejectsAFileWithoutCertificates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(path, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := trustExtraCAs(path); err == nil {
		t.Fatal("expected an error for a file without certificates")
	}
}
