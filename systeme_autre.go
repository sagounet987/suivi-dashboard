//go:build !windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"
)

// Hors Windows (mise au point) : pas d'icône, le programme tourne jusqu'à Ctrl+C ou « Quitter ».

const demarragePossible = false

var (
	quitterUneFois sync.Once
	finDemandee    = make(chan struct{})
)

func quitter() { quitterUneFois.Do(func() { close(finDemandee) }) }

func interfaceSysteme(ouvrir func()) {
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	select {
	case <-sig:
	case <-finDemandee:
	}
}

func demander(string) bool { return os.Getenv("SUIVI_REMPLACER") == "1" }

func messageErreur(msg string) { fmt.Fprintln(os.Stderr, "✗", msg) }

func demarrageActif() bool { return false }

func reglerDemarrage(bool) error {
	return errors.New("disponible uniquement sous Windows")
}
